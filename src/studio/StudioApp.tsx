import { useEffect, useMemo, useRef, useState } from 'react'
import { isPart } from '../../sidecar/src/fileKinds'
import type { Setup } from '../../sidecar/src/protocol'
import { sidecar } from './api'
import { Composer, NewDesignSheet } from './Composer'
import { useDrafts } from './drafts'
import { EngineHint, EngineSwitch, useStartEngine } from './EngineSwitch'
import ModelPicker from './ModelPicker'
import ProjectScreen from './ProjectView'
import { resolveProjectScreen } from './projectScreen'
import { useRolePicks } from './rolePicks'
import SetupFlow, { SetupStep } from './Setup'
import Settings, { type Section } from './Settings'
import Start from './Start'
import Designs from './Designs'
import { panelFiles } from './files'
import { printerAndNozzle, filamentName } from './presetNames'
import TopBar from './TopBar'
import {
  afterSetup,
  answerSignIn,
  checkReady,
  importAgain,
  openFile,
  refreshFiles,
  refreshStatus,
  setError,
  setPanelView,
  useStudio,
  useStudioEvents,
} from './store'
import { ADD_SIZES_PROMPT, sizeFilesFingerprint, useSizeSession } from './sizeSession'
import type { JigControl } from './SizePanels'
import { useVersionsSession } from './versionsSession'
import { buildChat } from './transcript'
import { buildActivity } from './buildActivity'
import { useWindowTheme } from './theme'
import { local } from '../storage'
import { sendGate } from './sendGate'
import { analytics, PART_BUILT } from './usage'
import type { Screen as UsageScreen } from '../analytics/analytics'
import { ASK_TEXT, AskButtons, PrivacyLink, useConsent } from '../analytics/UsageViews'
import { ImportBlockedBanner, SetupBanner, SignInAsk } from './Waiting'
import { UpdateBanner } from '../update/UpdateBanner'
import { beforeInstall, checkOnTimer, checkForUpdatesAtLaunch, useUpdateEvents, useUpdateStore } from '../update/store'
import './studio.css'
import './topBar.css'
import './sheet.css'
import './start.css'
import './designs.css'
import './project.css'
import './sizes.css'
import './buildStage.css'
import './versions.css'

const PRINT_REQUEST = 'Make the print file.'

export default function StudioApp() {
  const { projects, current, view, versions: pushedVersions, files, filesLoaded, filesAfter, selected, panelView, status, error, engine, engineDown, engineReady, setup, settings: savedSettings, importBlocked, needs, models, signIn, slicer, wentOnInSetup } = useStudio()
  /** The setup step opened again, and which opening it is, so a step left earlier cannot close a later one. */
  const [fixing, setFixing] = useState<{ step: Setup['step']; opening: number } | null>(null)
  const openings = useRef(0)
  const openFix = (step: Setup['step']) => {
    openings.current += 1
    setFixing({ step, opening: openings.current })
  }
  /** The Settings section on screen. Closing it shows the screen it was opened from. */
  const [settings, setSettings] = useState<Section | null>(null)

  const [home, setHome] = useState<'start' | 'designs' | 'search'>('start')
  const library = home === 'designs' || home === 'search'
  const navigate = (target: 'start' | 'designs' | 'search') => {
    if (current) drafts.show(null)
    setHome(target)
  }
  const [composing, setComposing] = useState(false)
  if (current && composing) setComposing(false)
  const newProject = () => {
    setSettings(null)
    if (current) navigate('start')
    setComposing(true)
  }
  const closeSheet = () => setComposing(false)

  const items = useMemo(
    () => buildChat(view?.entries ?? [], view?.running ?? true, view?.handoffs ?? []),
    [view?.entries, view?.running, view?.handoffs],
  )
  const running = view?.running ?? false

  useStudioEvents()
  useUpdateEvents()
  const restarting = useUpdateStore((s) => s.phase === 'installing' && s.saveReply !== null)
  useWindowTheme()
  useEffect(() => {
    void checkForUpdatesAtLaunch()
    const timer = window.setInterval(() => void checkOnTimer(), 4 * 60 * 60 * 1000)
    return () => window.clearInterval(timer)
  }, [])

  const { rolePicks, lead: chosenModel, helper: chosenHelper } = useRolePicks()
  const settleSizes = useRef<() => Promise<boolean> | undefined>(() => undefined)
  // Before the update's gate closes, as a rebuild cannot start behind it.
  useEffect(
    () =>
      beforeInstall(() =>
        settleSizes.current()?.then((built) => (built ? undefined : 'Your last size change could not be built. Look at the design, then update.')),
      ),
    [],
  )
  const { drafts, shown, attachments, sending, sendErrors } = useDrafts(
    // The drafts save beside the rebuild, so a long one never holds back what the person typed.
    (save) => rolePicks.quit(async () => {
      const [, built] = await Promise.all([save(), settleSizes.current()])
      // An update can be called off, so a change it would drop stops it. A quit goes on.
      if (built === false && useUpdateStore.getState().phase === 'installing') throw new Error('a size change could not be built')
    }),
    setComposing,
  )
  useEffect(() => {
    if (fixing || (setup && !setup.done) || restarting || composing) return
    const shortcut = (event: KeyboardEvent) => {
      if (!event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'n') return
      event.preventDefault()
      newProject()
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  })

  const consent = useConsent(analytics)
  useEffect(() => analytics.track({ name: 'app_opened' }), [])
  const usageScreen: UsageScreen = (setup !== null && !setup.done) || fixing !== null ? 'setup' : settings !== null ? 'settings' : current ? 'chat' : 'start'
  useEffect(() => analytics.track({ name: 'screen_viewed', screen: usageScreen }), [usageScreen])
  // A part is built once any project's folder holds a model the agent wrote, as the sidecar's status read finds it at
  // launch and after each turn, whatever chat is on screen. From then on the bar asks, in any chat, until it is answered.
  const builtNow = Object.values(status).some((project) => project.parts > 0)
  const [partBuilt, setPartBuilt] = useState(() => local.get(PART_BUILT) === '1')
  useEffect(() => {
    if (!builtNow || partBuilt) return
    // Storage that refuses the save does not throw, so it cannot blank the window. The bar still asks for the rest of
    // this launch.
    local.set(PART_BUILT, '1')
    setPartBuilt(true)
  }, [builtNow, partBuilt])

  const retryImport = () => {
    void importAgain().catch((err: unknown) => setError(String(err)))
  }

  const shownError = error ?? (current ? sendErrors[current.id] : undefined)
  const dismissError = () => {
    setError(null)
    if (current) drafts.dismissSendError(current.id)
  }

  const waiting = view?.waiting ?? null
  // A chat builds with the engine it started with. The start screen's next chat builds with the one picked there.
  const start = useStartEngine(current === null, engine, setError)
  const engineNeeds = current !== null || start.engine === 'manifold' ? [] : start.needs
  const slicerFound = slicer === undefined || slicer === 'failed' ? null : slicer.found === 'ready'
  const gate = sendGate({ setup, needs, engineNeeds, waiting, lead: chosenModel, slicerFound, wentOnInSetup, modelsListed: models.length > 0 })

  const shownFiles = panelFiles(files)
  const activeTab = panelView ?? 'model'
  const activity = running ? buildActivity(items) : null
  const projectScreen = current
    ? resolveProjectScreen({
        tab: activeTab,
        running,
        files,
        selected,
        printed: status[current.id]?.printed === true,
        activity,
      })
    : null
  const model = projectScreen && 'model' in projectScreen ? projectScreen.model : shownFiles.model
  const currentProject = current ? (projects.find((p) => p.id === current.id) ?? current) : null
  const filesFingerprint = useMemo(() => sizeFilesFingerprint(files), [files])
  const jigSession = useSizeSession(
    {
      project: current?.id ?? null,
      hasModel: shownFiles.model !== undefined,
      running,
      engineDown: engineDown !== null,
      engineReadyTick: engineReady,
      tab: activeTab,
      filesFingerprint,
    },
    {
      onRefreshFiles: refreshFiles,
      onBackgroundRebuilt: refreshStatus,
      onResized: () => analytics.track({ name: 'feature_used', feature: 'size_changed' }),
    },
  )
  settleSizes.current = jigSession.actions.settle
  const versionsSession = useVersionsSession(
    {
      project: current?.id ?? null,
      hasModel: shownFiles.model !== undefined,
      running,
      engineDown: engineDown !== null,
      engineReadyTick: engineReady,
      filesFingerprint,
      pushed: pushedVersions,
    },
    { onRefreshFiles: refreshFiles, onRefreshStatus: refreshStatus, settleSizes: jigSession.actions.settle },
  )
  // A size change that waits for its pause is as good as under way, so nothing is sent on top of it.
  const resizing = jigSession.state.rebuilding || jigSession.state.pendingDebounce || jigSession.state.dragging
  const [sentAt, setSentAt] = useState<{ project: string; seq: number }>()
  const [pickers, setPickers] = useState(0)
  const [pastes, setPastes] = useState<Record<string, { before: string[]; failures: number }>>({})
  const paste = current && pastes[current.id]
  // Sending restores the original empty attachments array. Retire the paste as soon as it lands or fails.
  if (current && paste && (paste.before !== shown.attachments || paste.failures !== drafts.failedPastes)) {
    const { [current.id]: _, ...pending } = pastes
    setPastes(pending)
  }
  const last = view?.entries[view.entries.length - 1]
  const emptyDraft = !pickers && !paste && !shown.text && !attachments.length
  const needsPrint = current && model && isPart(model.rel) && !shownFiles.prints.length &&
    !status[current.id]?.running && !status[current.id]?.printFiles
  const readyForRequest = view && !running && !waiting && filesAfter === view.seq &&
    !(sentAt?.project === view.project && sentAt.seq === view.seq) &&
    !(last?.kind === 'user' && last.text === PRINT_REQUEST)
  const canRequest = Boolean(needsPrint && readyForRequest && emptyDraft && gate.ready && chosenModel && slicerFound && !sending && !resizing && !versionsSession.saving && !versionsSession.restoring)
  const canRequestNewPrint = Boolean(
    current && model && isPart(model.rel) && readyForRequest && emptyDraft && gate.ready && chosenModel && slicerFound && !sending && !resizing && !versionsSession.saving && !versionsSession.restoring,
  )
  const send = () => {
    if (running || resizing || versionsSession.saving || versionsSession.restoring || !gate.ready || chosenModel === null) return
    if (versionsSession.compareOpen) versionsSession.closeCompare()
    rolePicks.send((pair) =>
      drafts.send(pair, current === null ? start.engine : undefined).then((project) => {
        // A message counts once the sidecar took it.
        if (project !== undefined) {
          if (view) setSentAt({ project: view.project, seq: view.seq })
          analytics.track({ name: 'feature_used', feature: 'message_sent' })
        }
        return project
      }),
    )
  }
  const requestPrint = () => {
    if (!canRequest) return
    drafts.type(PRINT_REQUEST)
    send()
  }
  const requestNewPrint = () => {
    if (!canRequestNewPrint) return
    jigSession.actions.close()
    drafts.type(PRINT_REQUEST)
    send()
  }
  const draftAddSizes = () => {
    const existing = shown.text.trim()
    const next = existing ? (existing.includes(ADD_SIZES_PROMPT) ? existing : `${existing}\n${ADD_SIZES_PROMPT}`) : ADD_SIZES_PROMPT
    drafts.type(next)
    window.setTimeout(() => {
      document.querySelector<HTMLTextAreaElement>('.project-prompt textarea')?.focus()
    }, 0)
  }
  const saveSizeVersion = () => {
    void versionsSession.save({ source: 'sizes' }).then((res) => {
      if (res?.ok) jigSession.actions.markSaved()
    })
  }
  const jig: JigControl | undefined = currentProject
    ? {
        state: jigSession.state,
        actions: jigSession.actions,
        engine: currentProject.engine,
        engineDown: engineDown !== null,
        canRequestNewPrint,
        slicerFound,
        onRequestNewPrint: requestNewPrint,
        onDraftAddSizes: draftAddSizes,
        onSaveVersion: saveSizeVersion,
        savingVersion: versionsSession.saving,
        hasUnsavedChanges: versionsSession.view?.unsaved === true,
        versionError: versionsSession.error,
      }
    : undefined
  const printer = savedSettings?.printer
  const projectPlaceholder =
    versionsSession.compareOpen
      ? 'Ask for another change…'
      : jigSession.state.panel.kind === 'single'
      ? 'Or say it: a little wider…'
      : jigSession.state.panel.kind === 'all'
        ? 'For anything else, just ask…'
        : projectScreen?.kind === 'first-response'
          ? 'Reply, or change something above…'
          : projectScreen?.kind === 'guide'
            ? 'Ask about this step…'
            : projectScreen?.kind === 'building'
              ? 'Add a note while it builds…'
              : 'Ask for a change…'
  const stopBuild = current ? () => void sidecar('chat.stop', { project: current.id }).catch((err: unknown) => setError(String(err))) : undefined
  const composer = (
    <Composer
      {...current ? { place: 'change' as const, placeholder: projectPlaceholder } : {
        place: 'start' as const,
        sheet: {
          close: closeSheet,
          printer: printer && `${printerAndNozzle(printer.machine)?.[0] ?? printer.machine}, ${filamentName(printer.filament)}`,
          hint: <EngineHint engine={start.engine} need={start.engine === 'blender' ? start.shown?.[0] : undefined} failed={start.engine === 'blender' && start.failed} onCheck={start.recheck} />,
        },
      }}
      text={shown.text}
      onText={drafts.type}
      attachments={attachments}
      onAttach={(selection) => {
        setPickers(count => count + 1)
        drafts.pick(selection)
        void selection.finally(() => setPickers(count => count - 1))
      }}
      onPaste={(pictures) => {
        if (current) {
          const pending = { before: shown.attachments, failures: drafts.failedPastes }
          setPastes(previous => ({ ...previous, [current.id]: pending }))
        }
        drafts.paste(pictures)
      }}
      onRemove={(index) => drafts.remove(attachments[index], index)}
      onSend={send}
      onError={setError}
      onStop={projectScreen?.kind === 'building' ? undefined : stopBuild}
      busy={sending || running || resizing || versionsSession.saving || versionsSession.restoring || !gate.ready}
      running={running}
      locked={gate.locked}
      picker={
        // No helper needs no model list, so the Helper picker can always clear a retired helper.
        <span className="model-roles">
          {current !== null ? (
            // The list holds the newest a send or an event brought, as a start screen retry that went out on another engine.
            <EngineSwitch engine={(projects.find((p) => p.id === current.id) ?? current).engine} fixed />
          ) : (
            <EngineSwitch engine={start.engine} fixed={false} missing={(start.shown?.length ?? 0) > 0} onPick={start.pick} />
          )}
          {gate.offerLead && <ModelPicker sheet={!current} role="Lead" models={models} chosen={chosenModel} onPick={rolePicks.pickLead} />}
          <ModelPicker sheet={!current} role="Helper" models={models} chosen={chosenHelper} onPick={rolePicks.pickHelper} />
        </span>
      }
    />
  )
  const errorBar = shownError && (
    <div className="error-bar" role="alert">
      <span>{shownError}</span>
      <button type="button" onClick={dismissError} aria-label="Dismiss">×</button>
    </div>
  )
  const signInAsk = signIn && (
    <SignInAsk
      key={signIn.step === 'ask' ? signIn.message : signIn.url}
      ask={signIn}
      onAnswer={(answer) => answerSignIn(signIn.provider, answer)}
    />
  )

  // It waits for a running build to end, so it never pushes the part aside while the person watches.
  const usageAsk = analytics.enabled && consent === 'pending' && (builtNow || partBuilt) && !running && (
    <section className="usage-ask" aria-labelledby="usage-ask-title">
      <h2 id="usage-ask-title">Your first part is built. Help improve Materialize 3D?</h2>
      <p>{ASK_TEXT}</p>
      <div className="usage-ask-act">
        <AskButtons analytics={analytics} className="usage-ask-button" />
        <PrivacyLink className="usage-link" />
      </div>
    </section>
  )

  if (setup !== null && !setup.done) {
    return (
      <SetupFlow setup={setup} onError={setError} error={errorBar} signIn={signInAsk} />
    )
  }

  if (fixing !== null) {
    const { step, opening } = fixing
    return (
      <SetupStep
        key={opening}
        step={step}
        refused={gate.refused}
        onDone={(wentOn) => {
          // A save that ends after its step was left still counts, but closes only the opening it came from.
          if (openings.current === opening) setFixing(null)
          afterSetup(wentOn && step === 'check')
        }}
        onError={setError}
        error={errorBar}
        signIn={signInAsk}
      />
    )
  }

  if (settings !== null) {
    return (
      <Settings
        section={settings}
        onSection={setSettings}
        onFix={openFix}
        onClose={() => setSettings(null)}
        onDesigns={() => {
          drafts.show(null)
          setHome('designs')
          setSettings(null)
        }}
        onError={setError}
        error={errorBar}
        signIn={signInAsk}
        refused={gate.refused}
      />
    )
  }

  const handledInProject =
    current !== null &&
    gate.banner !== undefined &&
    (gate.banner.kind === 'login' || gate.banner.kind === 'turn-login' || gate.banner.kind === 'slicer') &&
    (projectScreen?.kind === 'first-response' || projectScreen?.kind === 'result' || projectScreen?.kind === 'print-ready')
  const notices = (
    <>
      <UpdateBanner />
      {engineDown !== null && <div className="error-bar" role="alert" data-testid="engine-down"><span>{engineDown}</span></div>}
      {errorBar}
      {importBlocked !== null && <ImportBlockedBanner folder={importBlocked} onRetry={retryImport} onError={setError} />}
      {usageAsk}
      {signInAsk}
      {gate.banner !== undefined && !handledInProject && <SetupBanner cause={gate.banner} onFix={() => openFix('check')} onCheck={checkReady} />}
    </>
  )
  const actions = { onNew: newProject, onSettings: () => setSettings('agents') }
  const hideProjectTabs =
    projectScreen?.kind === 'building' ||
    (projectScreen?.kind === 'first-response' && filesLoaded && files.length === 0)
  return (
    <div inert={restarting} className={`studio ${current ? 'studio-project' : 'studio-start'}`}>
      {current ? (
        <TopBar
          mode="project"
          title={current.title}
          tab={hideProjectTabs ? null : activeTab}
          hasGuide={shownFiles.guide !== undefined}
          versions={{
            count: versionsSession.view?.versions.length ?? 0,
            open: versionsSession.compareOpen,
            onToggle: versionsSession.toggleCompare,
          }}
          onTab={(tab) => {
            if (versionsSession.compareOpen) versionsSession.closeCompare()
            setPanelView(tab)
          }}
          onHome={() => {
            if (versionsSession.compareOpen) versionsSession.closeCompare()
            navigate('start')
          }}
          onSettings={actions.onSettings}
        />
      ) : library ? (
        <TopBar mode="library" {...actions} onHome={() => navigate('start')} />
      ) : (
        <TopBar mode="home" {...actions} onDesigns={() => navigate('designs')} onSearch={() => navigate('search')} />
      )}

      {current && projectScreen ? (
        <ProjectScreen
          project={current}
          screen={projectScreen}
          items={items}
          entries={view?.entries ?? []}
          running={running}
          turn={view?.turn ?? null}
          waiting={waiting}
          setupCause={gate.banner}
          files={files}
          canRequestPrint={canRequest}
          jig={jig}
          versions={versionsSession.view}
          compare={{
            open: versionsSession.compareOpen,
            restoring: versionsSession.restoring,
            error: versionsSession.error,
            engineDown: engineDown !== null,
            onClose: versionsSession.closeCompare,
            onRestore: (num) => {
              void versionsSession.restore(num)
            },
          }}
          notices={notices}
          composer={composer}
          onTab={(tab) => {
            if (versionsSession.compareOpen) versionsSession.closeCompare()
            setPanelView(tab)
          }}
          onSelectFile={openFile}
          onRequestPrint={requestPrint}
          onStop={stopBuild}
          onFixSetup={() => openFix('check')}
          onError={setError}
        />
      ) : (
        <main className="chat" aria-label="Chat">
          {!composing && notices}
          {library ? (
            <Designs projects={projects} status={status} focusSearch={home === 'search'} ready={setup !== null} onOpen={drafts.open} onNew={newProject} onError={setError} />
          ) : (
            <Start
              projects={projects}
              status={status}
              onDesigns={() => navigate('designs')}
              onSuggest={idea => {
                drafts.type(idea)
                newProject()
              }}
              onOpen={drafts.open}
              onError={setError}
            />
          )}
        </main>
      )}

      {!current && composing && <NewDesignSheet close={closeSheet} inert={restarting}>{notices}{composer}</NewDesignSheet>}
    </div>
  )
}
