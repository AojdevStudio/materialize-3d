import { useEffect, useMemo, useRef, useState } from 'react'
import type { Setup } from '../../sidecar/src/protocol'
import { fileUrl, sidecar } from './api'
import { ChatView } from './Chat'
import { Composer } from './Composer'
import { useDrafts } from './drafts'
import { EngineHint, EngineSwitch, useStartEngine } from './EngineSwitch'
import ModelPicker from './ModelPicker'
import RightPanel from './RightPanel'
import { useRolePicks } from './rolePicks'
import SetupFlow, { SetupStep } from './Setup'
import Settings, { type Section } from './Settings'
import Start from './Start'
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
import Sidebar from './Sidebar'
import { useWindowTheme } from './theme'
import { sendGate } from './sendGate'
import { ImportBlockedBanner, SetupBanner, SignInAsk, WaitingBanner } from './Waiting'
import { UpdateBanner } from '../update/UpdateBanner'
import { checkForUpdatesAtLaunch, useUpdateEvents } from '../update/store'
import './studio.css'

export default function StudioApp() {
  const { projects, current, view, files, selected, panelView, status, error, engine, setup, settings: savedSettings, importBlocked, needs, models, signIn, slicerFound, wentOnInSetup } = useStudio()
  /** The setup step opened again, and which opening it is, so a step left earlier cannot close a later one. */
  const [fixing, setFixing] = useState<{ step: Setup['step']; opening: number } | null>(null)
  const openings = useRef(0)
  const openFix = (step: Setup['step']) => {
    openings.current += 1
    setFixing({ step, opening: openings.current })
  }
  /** The Settings section on screen. Closing it shows the screen it was opened from. */
  const [settings, setSettings] = useState<Section | null>(null)

  const items = useMemo(
    () => buildChat(view?.entries ?? [], view?.running ?? true, view?.handoffs ?? []),
    [view?.entries, view?.running, view?.handoffs],
  )
  const running = view?.running ?? false

  useStudioEvents()
  useUpdateEvents()
  useWindowTheme()
  useEffect(() => {
    void checkForUpdatesAtLaunch()
  }, [])

  const { rolePicks, lead: chosenModel, helper: chosenHelper } = useRolePicks()
  const { drafts, shown, attachments, sending, sendErrors } = useDrafts(rolePicks.quit)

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
  const gate = sendGate({ setup, needs, engineNeeds, waiting, lead: chosenModel, slicerFound, wentOnInSetup, modelsListed: models.length > 0 })

  const composer = (
    <Composer
      place={current ? 'chat' : 'start'}
      text={shown.text}
      onText={drafts.type}
      attachments={attachments}
      onAttach={(more) => drafts.attach(more.map((a) => a.path))}
      onPaste={drafts.paste}
      onRemove={(index) => drafts.remove(attachments[index], index)}
      onSend={() => {
        if (running || !gate.ready || chosenModel === null) return
        rolePicks.send((pair) => drafts.send(pair, current === null ? start.engine : undefined))
      }}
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
          {gate.offerLead && <ModelPicker role="Lead" models={models} chosen={chosenModel} onPick={rolePicks.pickLead} />}
          <ModelPicker role="Helper" models={models} chosen={chosenHelper} onPick={rolePicks.pickHelper} />
        </span>
      }
    />
  )
  const startComposer = (
    <>
      {composer}
      <EngineHint engine={start.engine} need={start.engine === 'blender' ? start.shown?.[0] : undefined} failed={start.engine === 'blender' && start.failed} onCheck={start.recheck} />
    </>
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
        onError={setError}
        error={errorBar}
        signIn={signInAsk}
        refused={gate.refused}
      />
    )
  }

  return (
    <div className={`studio ${current ? 'studio-work' : 'studio-start'}`}>
      <Sidebar
        projects={projects}
        current={current?.id ?? null}
        engine={engine}
        printer={savedSettings?.printer ?? null}
        onOpen={drafts.open}
        onNew={() => drafts.show(null)}
        onSettings={() => setSettings('agents')}
      />

      <main className="chat" aria-label="Chat">
        <UpdateBanner />
        {errorBar}
        {importBlocked !== null && <ImportBlockedBanner folder={importBlocked} onRetry={retryImport} onError={setError} />}
        {signInAsk}
        {gate.banner !== undefined && <SetupBanner cause={gate.banner} onFix={() => openFix('check')} onCheck={checkReady} />}
        {current ? (
          <>
            {waiting?.kind === 'error' && <WaitingBanner project={current.id} waiting={waiting} onError={setError} />}
            <ChatView
              pictureUrl={(rel) => fileUrl(current.id, rel)}
              items={items}
              running={running}
              startedMs={view?.turn?.startedMs}
              onError={setError}
            />
            {composer}
          </>
        ) : (
          <Start
            projects={projects}
            status={status}
            composer={startComposer}
            onSuggest={drafts.type}
            onOpen={drafts.open}
            onError={setError}
          />
        )}
      </main>

      {current && (
        <RightPanel project={current.id} files={files} view={panelView ?? 'guide'} selected={selected} onView={setPanelView} onOpen={openFile} onError={setError} />
      )}
    </div>
  )
}
