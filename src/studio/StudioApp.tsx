import { useEffect, useMemo, useRef, useState } from 'react'
import { isPart } from '../../sidecar/src/fileKinds'
import type { Setup } from '../../sidecar/src/protocol'
import { fileUrl, sidecar } from './api'
import { ChatView } from './Chat'
import { Composer, NewDesignSheet } from './Composer'
import { useDrafts } from './drafts'
import { EngineHint, EngineSwitch, useStartEngine } from './EngineSwitch'
import ModelPicker from './ModelPicker'
import RightPanel from './RightPanel'
import { useRolePicks } from './rolePicks'
import SetupFlow, { SetupStep } from './Setup'
import Settings, { type Section } from './Settings'
import Start from './Start'
import Designs from './Designs'
import { formatSize, panelSelection } from './files'
import { printerModel, printerAndNozzle, filamentName } from './presetNames'
import TopBar from './TopBar'
import {
  afterSetup,
  answerSignIn,
  checkReady,
  importAgain,
  openFile,
  setError,
  setPanelView,
  useStudio,
  useStudioEvents,
} from './store'
import { buildChat } from './transcript'
import { buildActivity } from './buildActivity'
import Sidebar, { type ProjectPanel } from './Sidebar'
import { useWindowTheme } from './theme'
import { local } from '../storage'
import { sendGate } from './sendGate'
import { analytics, PART_BUILT } from './usage'
import type { Screen as UsageScreen } from '../analytics/analytics'
import { ASK_TEXT, AskButtons, PrivacyLink, useConsent } from '../analytics/UsageViews'
import { ImportBlockedBanner, SetupBanner, SignInAsk, WaitingBanner } from './Waiting'
import { UpdateBanner } from '../update/UpdateBanner'
import { checkOnTimer, checkForUpdatesAtLaunch, useUpdateEvents, useUpdateStore } from '../update/store'
import './studio.css'
import './topBar.css'
import './sheet.css'
import './start.css'
import './designs.css'
import './look.css'
import './follow.css'

const PRINT_REQUEST = 'Make the print file.'

export default function StudioApp() {
  const { projects, current, view, files, filesAfter, selected, panelView, status, error, engine, setup, settings: savedSettings, importBlocked, needs, models, signIn, slicer, wentOnInSetup } = useStudio()
  /** The setup step opened again, and which opening it is, so a step left earlier cannot close a later one. */
  const [fixing, setFixing] = useState<{ step: Setup['step']; opening: number } | null>(null)
  const openings = useRef(0)
  const openFix = (step: Setup['step']) => {
    openings.current += 1
    setFixing({ step, opening: openings.current })
  }
  /** The Settings section on screen. Closing it shows the screen it was opened from. */
  const [settings, setSettings] = useState<Section | null>(null)

  const [home, setHome] = useState<'start' | 'designs' | 'search' | ProjectPanel>('start')
  const panel = typeof home === 'object' ? home : null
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
  const { drafts, shown, attachments, sending, sendErrors } = useDrafts(rolePicks.quit, setComposing)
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

  // Keep the focused rail button mounted while the new project's first file list is in flight.
  const [wasLooking, setWasLooking] = useState(false)
  const looking = current !== null && (running || (panelView === null ? wasLooking : panelView === 'model'))
  if (looking !== wasLooking) setWasLooking(looking)
  const selection = looking && view && !running ? panelSelection(files, selected) : undefined
  const model = selection?.fileOf('model')
  const shownPart = !items.length ? model : undefined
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
  const needsPrint = current && panelView === 'model' && model && isPart(model.rel) && !selection?.prints.length &&
    !status[current.id]?.running && !status[current.id]?.printFiles
  const readyForRequest = view && !running && !waiting && filesAfter === view.seq &&
    !(sentAt?.project === view.project && sentAt.seq === view.seq) &&
    !(last?.kind === 'user' && last.text === PRINT_REQUEST)
  const canRequest = needsPrint && readyForRequest && emptyDraft && gate.ready && chosenModel && slicerFound && !sending
  const send = () => {
    if (running || !gate.ready || chosenModel === null) return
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
  const printer = savedSettings?.printer
  const composer = (
    <Composer
      {...current ? { place: looking ? 'change' as const : 'chat' as const } : {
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
      onStop={current ? () => void sidecar('chat.stop', { project: current.id }).catch((err: unknown) => setError(String(err))) : undefined}
      busy={sending || running || !gate.ready}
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

  const usageAsk = analytics.enabled && consent === 'pending' && (builtNow || partBuilt) && (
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

  const notices = (
    <>
      <UpdateBanner />
      {errorBar}
      {importBlocked !== null && <ImportBlockedBanner folder={importBlocked} onRetry={retryImport} onError={setError} />}
      {usageAsk}
      {signInAsk}
      {gate.banner !== undefined && <SetupBanner cause={gate.banner} onFix={() => openFix('check')} onCheck={checkReady} />}
    </>
  )
  const actions = { onNew: newProject, onSettings: () => setSettings('agents') }
  const activity = running ? buildActivity(items) : null
  return (
    <div inert={restarting} className={`studio ${running ? 'studio-look studio-follow' : looking ? 'studio-look' : current ? 'studio-work' : 'studio-start'}`}>
      {current ? (
        <TopBar mode="project" {...actions} onHome={() => navigate('start')} onDesigns={() => navigate('designs')} onSearch={() => navigate('search')} />
      ) : library ? (
        <TopBar mode="library" {...actions} onHome={() => navigate('start')} />
      ) : (
        <TopBar mode="home" {...actions} onDesigns={() => navigate('designs')} onSearch={() => navigate('search')}
          expanded={!!panel && !panel.collapsed}
          onProjects={() => setHome(panel && !panel.collapsed ? 'start' : { collapsed: false, search: panel?.search ?? '' })}
        />
      )}
      {(current || panel) && (
        <Sidebar
          rail={looking}
          panel={panel && [panel, setHome]}
          projects={projects}
          current={current?.id ?? null}
          engine={engine}
          printer={savedSettings?.printer ?? null}
          onOpen={drafts.open}
          onNew={newProject}
        />
      )}

      <main className="chat" aria-label="Chat">
        {running && current ? (
          <header className="build-heading">
            <h2>{current.title}</h2>
            <span className="recent-detail" data-state="working">Building</span>
          </header>
        ) : looking && <h2>Your changes</h2>}
        {shownPart && (
          <div className="showing-part">
            <span>Showing</span>
            <strong>{shownPart.rel}</strong>
            <small>{formatSize(shownPart.size)}</small>
          </div>
        )}
        {!composing && notices}
        {current ? (
          <>
            {waiting?.kind === 'error' && <WaitingBanner project={current.id} waiting={waiting} onError={setError} />}
            <ChatView
              pictureUrl={(rel) => fileUrl(current.id, rel)}
              items={items}
              running={running}
              buildTurn={view?.turn ?? null}
              onError={setError}
            />
            {canRequest && (
              <footer className="print-request">
                {savedSettings?.printer && <p>Happy with it? Ask for a file for your {printerModel(savedSettings.printer.machine)}. This won’t start a print.</p>}
                <button type="button" onClick={requestPrint}>Make the print file</button>
              </footer>
            )}
          </>
        ) : library ? (
          <Designs projects={projects} status={status} focusSearch={home === 'search'} onOpen={drafts.open} onError={setError} />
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

      {!current && composing && <NewDesignSheet close={closeSheet} inert={restarting}>{notices}{composer}</NewDesignSheet>}
      {current && <div className={looking ? 'change-prompt' : 'chat-prompt'}>{composer}</div>}
      {current && (
        <RightPanel
          project={current.id}
          title={activity?.title ?? (looking ? current.title : undefined)}
          lastHelperStep={activity?.lastHelperStep}
          files={files}
          view={panelView ?? 'guide'}
          selected={selected}
          onView={setPanelView}
          onOpen={openFile}
          onError={setError}
        />
      )}
    </div>
  )
}
