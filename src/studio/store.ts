import { openUrl } from '@tauri-apps/plugin-opener'
import { useEffect } from 'react'
import { create } from 'zustand'
import type { AppState, ChatView, Login, LoginEvent, Methods, ModelOption, Need, Project, ProjectStatus, ProviderId, Settings, Setup, SidecarEvent, VersionsView } from '../../sidecar/src/protocol'
import { fileKind } from '../../sidecar/src/fileKinds'
import { checkSlicer, onSidecarEvent, sidecar, studio, type Listening, type ProjectFile, type SlicerCheck } from './api'
import { panelFiles, type ProjectTab } from './files'
import { openChat, type OpenChat } from './openChat'
import { projectFiles, type ProjectFiles } from './projectFiles'
import { projectStatus, type ProjectStatuses } from './projectStatus'

const STATE_RETRY_MS = 3000

type StudioState = {
  /** Every project, newest made first, with the newest roles the sidecar saved for each. */
  projects: Project[]
  /** The project on screen. Null on the start screen. */
  current: Project | null
  /** The open project's chat. Null until its first load lands. */
  view: ChatView | null
  /** Latest pushed versions snapshot for the open project, if any. */
  versions: VersionsView | null
  files: ProjectFile[]
  /** Whether the open project's file list has landed at least once. */
  filesLoaded: boolean
  /** The idle chat sequence at the start of this file read. A build can add a print file before its final read. */
  filesAfter?: number
  /** The file selected in Files (or overriding the newest guide/model). Null uses defaults. */
  selected: string | null
  /**
   * The open project's active tab. Null until the person picks one or the project's files are first listed.
   */
  panelView: ProjectTab | null
  /** Each project's status: the sidecar's last read, with whether its turn runs as this engine run's chat events said. */
  status: Record<string, ProjectStatus>
  error: string | null
  /** The engine's version, or what it is doing while it does not run. */
  engine: string
  /** What the window says while the engine is down. Nothing is sent or built then. */
  engineDown: string | null
  /** Increments each time the sidecar emits `ready`, so open screens can resync after a restart. */
  engineReady: number
  /** Null until the saved state is read. */
  setup: Setup | null
  /** Null until the saved state is read. */
  settings: Settings | null
  /** The folder the chats from before the store could not be read from, when macOS keeps it from the app. */
  importBlocked: string | null
  /** What the agent needs before a send from the open screen, from the sidecar's check. Null until the check answers, and Send waits. */
  needs: Need[] | null
  /** The models of the providers the person signed in to. */
  models: ModelOption[]
  /** The sign-ins, or `failed`. Undefined while a fresh read is on its way. */
  logins: Login[] | 'failed' | undefined
  /** What a running sign-in needs from the person: the code to enter on its page, or an answer. */
  signIn: Extract<LoginEvent, { step: 'open' | 'ask' }> | null
  /** What the newest look for the Bambu Studio the slice step uses found, or `failed`. Undefined until a look answers. */
  slicer: SlicerCheck | 'failed' | undefined
  /** The person went on from setup's check, so a missing slicer gets no banner until the next launch. */
  wentOnInSetup: boolean
}

const EMPTY: StudioState = {
  projects: [],
  current: null,
  view: null,
  versions: null,
  files: [],
  filesLoaded: false,
  selected: null,
  panelView: null,
  status: {},
  error: null,
  engine: 'Engine starting',
  engineDown: null,
  engineReady: 0,
  setup: null,
  settings: null,
  importBlocked: null,
  needs: null,
  models: [],
  logins: undefined,
  signIn: null,
  slicer: undefined,
  wentOnInSetup: false,
}

/**
 * The window's one store: the projects, chats, project status, the saved setup and settings, the sign-ins, and what the
 * agent needs before a send. Every sidecar event lands here once, chat events ordered by `seq`, and the screens read it.
 * `useStudioEvents` feeds it while the window is open.
 */
export const useStudio = create<StudioState>()(() => EMPTY)

const { getState: get, setState: set } = useStudio

/**
 * The startup read of the saved state. Only its first answer is taken: every startup read began before a send could go,
 * so a later answer would bring back what that send took.
 */
type SavedRead = { taken: boolean; retry?: number; take: (state: AppState) => void }

/** What the store keeps outside its state: it changes as each event arrives, and nothing renders from it. */
type Kept = {
  /** Each project's status: its reads and this engine run's chat states. */
  status: ProjectStatuses
  /** The open project's chat: its loads and the changes heard for it. */
  chat: OpenChat
  /** The open project's files, and the panel view they move. */
  files: ProjectFiles
  events: Listening | null
  /** Whether an engine event came, so a version ping that answers late never hides it. */
  engineChanged: boolean
  /** What waits for the engine's next start, as a quit's save the engine refused while it restarted. */
  readyWaiters: (() => void)[]
  saved: SavedRead | null
  /** Counts setup's saves, so a state read that started before the newest save never puts back the setup it replaced. */
  setupSaves: number
  savingSetup: boolean
  /** The newest save that answers the app's state, while it runs. The next save waits for it. */
  saving: Promise<AppState> | null
}

const fresh = (): Kept => ({
  status: projectStatus({
    read: () => sidecar('projects.status', {}),
    show: (status) => set({ status }),
    fail: (message) => setError(message),
  }),
  chat: openChat({
    read: (project) => sidecar('chat.open', { project }),
    show: (view, recovered) => set(({ error }) => ({ view, error: recovered !== null && error === recovered ? null : error })),
    // `setError` is declared below, so it is reached only when a load fails.
    fail: (message) => setError(message),
  }),
  files: projectFiles({
    list: (project) => studio.files(project),
    show: (files, move, filesAfter) =>
      set(({ panelView, files: previous, selected }) => {
        if (!move) return { filesAfter, files, filesLoaded: true }
        if ('opensOn' in move) return { filesAfter, files, filesLoaded: true, panelView: panelView ?? move.opensOn }
        // A revision can write its guide or drawing last. Keep the camera on the part.
        if (panelView === 'model' && move.takesOver !== 'model') {
          const model = panelFiles(files).model
          const prior = panelFiles(previous).model
          if (model && (model.rel !== prior?.rel || model.modifiedMs !== prior.modifiedMs)) return { filesAfter, files, filesLoaded: true, selected: null }
          if (model || files.some((file) => file.rel === selected && fileKind(file.rel) === 'model')) return { filesAfter, files, filesLoaded: true }
        }
        return {
          filesAfter,
          files,
          filesLoaded: true,
          selected: move.takesOver === 'files' && move.rel ? move.rel : null,
          panelView: move.takesOver,
        }
      }),
    fail: (message) => setError(message),
  }),
  events: null,
  engineChanged: false,
  readyWaiters: [],
  saved: null,
  setupSaves: 0,
  savingSetup: false,
  saving: null,
})

let kept = fresh()

function reset() {
  window.clearTimeout(kept.saved?.retry)
  kept.chat.close()
  kept.files.close()
  kept.status.close()
  kept = fresh()
}
/** Counts readiness checks, so only the newest check's answer reaches the screen. */
let checks = 0
/** Counts looks for Bambu Studio, so an older look that answers late never replaces a newer one. */
let looks = 0
/** Counts sign-in reads, so an older read that answers late never replaces a newer one. */
let loginReads = 0
/** Counts model list reads, so an older read that answers late never replaces a newer one. */
let modelReads = 0

export const setError = (error: string | null) => set({ error })

/**
 * `incoming`, a project as a read, an event, or a reply brings it, in place of `row`, the one the window has. The roles
 * and the engine go with the higher revision, so the newest the sidecar saved win whatever way and order they came in.
 * The engine changes only in a start screen send, which also counts a revision.
 */
const newest = (row: Project | undefined, incoming: Project): Project =>
  row !== undefined && row.roles >= incoming.roles ? { ...incoming, model: row.model, helper: row.helper, roles: row.roles, engine: row.engine } : incoming

/** Shows a new project list, and reads every status again for it. The same list reads nothing. */
function setProjects(projects: Project[]) {
  if (projects === get().projects) return
  set({ projects })
  kept.status.refresh()
}

/**
 * Takes in a project a send, a role save, or an event brought: in place of its row, or first when the window does not
 * list it yet. A row that comes back as it was leaves the list as it was.
 */
export function takeProject(incoming: Project) {
  const projects = get().projects
  const row = projects.find((p) => p.id === incoming.id)
  if (row === undefined) return setProjects([incoming, ...projects])
  const taken = newest(row, incoming)
  if (JSON.stringify(taken) !== JSON.stringify(row)) setProjects(projects.map((p) => (p === row ? taken : p)))
}

/** Takes in the saved project list. A project made while it was on its way is newer than the list, so it stays. */
function takeSaved(saved: Project[]) {
  const made = get().projects
  setProjects([...made.filter((p) => !saved.some((s) => s.id === p.id)), ...saved.map((s) => newest(made.find((p) => p.id === s.id), s))])
}

export function markPrinted(project: string) {
  void sidecar('projects.markPrinted', { project })
    .then(() => kept.status.refresh())
    .catch((err: unknown) => setError(String(err)))
}

/**
 * Asks the sidecar what the agent still needs before a send from the open screen, as its model's provider may differ
 * from another screen's. Each change of screen, model, or sign-in asks again, so an older check's answer is about a
 * screen or a model the person left, and it is dropped.
 */
export function checkReady() {
  const check = ++checks
  const project = get().current?.id
  void sidecar('setup.check', project === undefined ? {} : { project })
    .then((needs) => check === checks && set({ needs }))
    .catch((err: unknown) => check === checks && setError(String(err)))
}

/** Reads the models the person can pick, which change with each sign-in. */
export function loadModels() {
  const read = ++modelReads
  void sidecar('models.list', {})
    .then((models) => read === modelReads && set({ models }))
    .catch((err: unknown) => read === modelReads && setError(String(err)))
}

/** Looks for Bambu Studio. With `clear`, it shows as being checked until the look answers, as on a screen that opens. */
export function findSlicer(clear = false) {
  const look = ++looks
  if (clear) set({ slicer: undefined })
  void checkSlicer().then(
    (slicer) => look === looks && set({ slicer }),
    (err: unknown) => {
      if (look !== looks) return
      set({ slicer: 'failed' })
      setError(String(err))
    },
  )
}

/** Reads the sign-ins. With `clear`, they show as being checked until it answers, as on a screen that opens. */
export function readLogins(clear = false) {
  const read = ++loginReads
  if (clear) set({ logins: undefined })
  void sidecar('auth.status', {}).then(
    (logins) => read === loginReads && set({ logins }),
    (err: unknown) => {
      if (read !== loginReads) return
      set({ logins: 'failed' })
      setError(String(err))
    },
  )
}

/** Setup's check ended, by going on or by Back. What it can change is read again. */
export function afterSetup(wentOn: boolean) {
  if (wentOn) set({ wentOnInSetup: true })
  checkReady()
  loadModels()
  findSlicer()
}

/**
 * Runs a save that answers the app's state once the save before it ended, and takes the settings it answers. One at a
 * time, so an older answer never lands after a newer one and puts back what that one changed. An answer for a window
 * that closed meanwhile is not taken.
 */
function saveState(call: () => Promise<AppState>) {
  const at = kept
  const save = () =>
    call().then((state) => {
      if (at === kept) set({ settings: state.settings })
      return state
    })
  const turn = at.saving === null ? save() : at.saving.then(save, save)
  at.saving = turn
  const ended = () => {
    if (at.saving === turn) at.saving = null
  }
  void turn.then(ended, ended)
  return turn
}

export const saveSettings = (change: Methods['settings.set']['params']) => saveState(() => sidecar('settings.set', change))

export const savePrinter = (choice: Methods['printer.set']['params']) => saveState(() => sidecar('printer.set', choice))

/**
 * Saves setup's step, one save at a time: a save asked for while one runs does nothing. The next step's screen can save
 * as soon as it shows, so the save in flight ends before its answer moves setup on. An answer for a window that closed
 * meanwhile moves nothing.
 */
export async function saveSetup(change: Setup) {
  const at = kept
  if (at.savingSetup) return
  at.savingSetup = true
  const state = await saveState(() => sidecar('setup.set', change)).finally(() => {
    at.savingSetup = false
  })
  if (at !== kept) return
  at.setupSaves += 1
  set({ setup: state.setup })
  if (state.setup.done) afterSetup(true)
}

export function answerSignIn(provider: ProviderId, text: string) {
  set({ signIn: null })
  void sidecar('auth.answer', { provider, text }).catch((err: unknown) => setError(String(err)))
}

export function onNextReady(wake: () => void) {
  kept.readyWaiters.push(wake)
}

function readState(saved: SavedRead) {
  const saves = kept.setupSaves
  void sidecar('state.get', {})
    .then(
      (state) => {
        if (saved !== kept.saved || saved.taken) return
        saved.taken = true
        set({ settings: state.settings, importBlocked: state.importBlocked, ...(saves === kept.setupSaves ? { setup: state.setup } : {}) })
        takeSaved(state.projects)
        saved.take(state)
      },
      (err: unknown) => {
        if (saved !== kept.saved || saved.taken) return
        setError(String(err))
        window.clearTimeout(saved.retry)
        saved.retry = window.setTimeout(() => {
          if (!saved.taken) readState(saved)
        }, STATE_RETRY_MS)
      },
    )
    .catch((err: unknown) => setError(String(err)))
}

/**
 * Reads what the window starts from: the saved state, which Send waits for, what the agent needs, the models, Bambu
 * Studio, and the engine's version. A state read that fails is tried again after a pause, and at once when the engine
 * is back. The projects it reads join the list. Answers the saved state the window took, for the drafts.
 */
export function start(): Promise<AppState> {
  const taken = new Promise<AppState>((take) => {
    const saved: SavedRead = { taken: false, take }
    kept.saved = saved
    readState(saved)
  })
  checkReady()
  loadModels()
  findSlicer()
  // The listener is in place before the ping, so no engine change is missed, and a ping that answers late never hides
  // one.
  const at = kept
  void at.events?.ready
    .then(() => sidecar('app.ping', {}))
    .then(({ version }) => at === kept && !at.engineChanged && set({ engine: `Engine ${version}` }))
    .catch((err: unknown) => at === kept && !at.engineChanged && set({ engine: String(err) }))
  return taken
}

/**
 * An import retry brings old chats in as projects, from the saved state read after it. That read may come before a
 * send the person makes meanwhile, so it brings no drafts.
 */
export async function importAgain() {
  await sidecar('legacy.import', {})
  const state = await sidecar('state.get', {})
  set({ importBlocked: state.importBlocked })
  takeSaved(state.projects)
}

/** Shows a project and loads its chat, or the start screen with null, from a clean slate. */
export function show(project: Project | null) {
  set({ current: project, view: null, versions: null, files: [], filesLoaded: false, filesAfter: undefined, selected: null, panelView: null, error: null })
  kept.chat.open(project?.id ?? null)
  kept.files.open(project?.id ?? null)
}

/** The open project was opened again. A chat whose load failed is loaded again, and its error goes. */
export function reopen() {
  if (kept.chat.reopen()) setError(null)
}

export const openFile = (rel: string | null) => set({ selected: rel })

export const setPanelView = (panelView: ProjectTab) => set({ panelView })

export const refreshFiles = () => {
  const { view } = get()
  void kept.files.refresh(view?.running ? undefined : view?.seq)
}

export const refreshStatus = () => kept.status.refresh()

function heardReady(version: string) {
  // An engine that started again holds its own turns, so its status read replaces what the old run's events said. It
  // also holds what a crash cut off from the window, such as a turn's last entry, so the open chat is read again. The
  // changes that arrive meanwhile are kept, as when it first opened.
  kept.status.engineStarted()
  kept.chat.reload()
  kept.engineChanged = true
  set((state) => ({ engine: `Engine ${version}`, engineDown: null, engineReady: state.engineReady + 1 }))
  // A check that failed while the engine started again is asked again, so Send does not stay off.
  checkReady()
  loadModels()
  for (const wake of kept.readyWaiters.splice(0)) wake()
  if (kept.saved !== null && !kept.saved.taken) readState(kept.saved)
}

function heardLogin(event: LoginEvent) {
  switch (event.step) {
    case 'open':
      void openUrl(event.url).catch((err: unknown) => setError(String(err)))
      set({ signIn: event.code === undefined ? null : event })
      break
    case 'ask':
      set({ signIn: event })
      break
    case 'done':
      set({ signIn: null })
      checkReady()
      loadModels()
      readLogins()
      break
    case 'failed':
      set({ signIn: null })
      setError(event.detail)
      break
  }
}

function hear(event: SidecarEvent) {
  switch (event.type) {
    case 'ready':
      return heardReady(event.version)
    case 'engine':
      kept.engineChanged = true
      return set(event.state === 'stopped'
        ? { engine: event.detail, engineDown: event.detail }
        : { engine: 'Engine restarting', engineDown: 'The engine that runs your chats is starting again.' })
    case 'login':
      return heardLogin(event)
    case 'chat':
      kept.status.heard(event)
      return kept.chat.heard(event)
    case 'versions':
      if (get().current?.id === event.project) {
        const { type: _, ...versions } = event
        set({ versions })
      }
      return
    case 'project':
      // A paired phone can change a chat's roles too, so what the next send needs is checked again, as after a pick here.
      takeProject(event.project)
      return checkReady()
  }
}

/**
 * Feeds the store while the window is open: sidecar events, a first status read, and the open project's files. A
 * window that opens again starts from a clean store.
 */
export function useStudioEvents() {
  useEffect(() => {
    reset()
    set(EMPTY)
    const events = onSidecarEvent(hear)
    kept.events = events
    kept.status.refresh()
    return () => {
      events.stop()
      reset()
    }
  }, [])

  const current = useStudio((s) => s.current)
  const running = useStudio((s) => s.view?.running ?? false)
  const idleSeq = useStudio((s) => s.view?.running ? undefined : s.view?.seq)
  // While the agent works, new files show up within a couple of seconds.
  useEffect(() => {
    if (current === null) return
    const refresh = () => void kept.files.refresh(idleSeq)
    refresh()
    if (!running) return
    const timer = window.setInterval(refresh, 1500)
    return () => window.clearInterval(timer)
  }, [current, running, idleSeq])
}
