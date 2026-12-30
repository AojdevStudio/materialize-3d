import { create } from 'zustand'
import { newer } from '../studio/chatView'
import { local } from '../storage'
import { updater, type UpdateCheck, type UpdateProgress } from '../studio/api'
import { useTauriEvent } from './useTauriEvent'

type AvailableUpdate = Extract<UpdateCheck, { status: 'available' }>

/**
 * idle: no check yet. checking: a check is running. upToDate and available: the
 * last check's answer. installing: Update now was clicked; the app restarts when
 * it succeeds. error: the last check or install failed and the app runs on.
 */
type UpdatePhase = 'idle' | 'checking' | 'upToDate' | 'available' | 'installing' | 'error'

interface UpdateState {
  phase: UpdatePhase
  available: AvailableUpdate | null
  error: string | null
  failed: 'check' | 'install' | null
  progress: UpdateProgress | null
  /** Running builds the downloaded update waits for before it installs. 0 when it is not waiting. */
  waitingFor: number
  saveReply: string | null
  /** Later hides the banner for this launch only. The next launch asks again. */
  dismissed: boolean
}

const UPDATE_DEFAULT_STATE: UpdateState = {
  phase: 'idle',
  available: null,
  error: null,
  failed: null,
  progress: null,
  waitingFor: 0,
  saveReply: null,
  dismissed: false,
}

export const useUpdateStore = create<UpdateState>()(() => ({ ...UPDATE_DEFAULT_STATE }))

let inFlight: Promise<void> | null = null
const RESUME_PROJECT = 'update.resumeProject'

/** Asks the backend for a newer release. Concurrent calls share one check. */
export function checkForUpdates(): Promise<void> {
  if (useUpdateStore.getState().phase === 'installing') return Promise.resolve()
  inFlight ??= (async () => {
    useUpdateStore.setState({ phase: 'checking', error: null })
    try {
      const check = await updater.check()
      useUpdateStore.setState(
        check.status === 'available'
          ? { phase: 'available', available: check }
          : { phase: 'upToDate', available: null },
      )
    } catch (error) {
      useUpdateStore.setState({ phase: 'error', error: String(error), failed: 'check' })
    } finally {
      inFlight = null
    }
  })()
  return inFlight
}

export function checkForUpdatesAtLaunch(): Promise<void> {
  return useUpdateStore.getState().phase === 'idle' ? checkForUpdates() : inFlight ?? Promise.resolve()
}

export function dismissUpdate(): void {
  useUpdateStore.setState({ dismissed: true })
}

/** Update now. On success the backend restarts the app, so this only returns on failure. */
export async function installUpdate(): Promise<void> {
  const { available, phase } = useUpdateStore.getState()
  if (!available || phase === 'installing') return
  useUpdateStore.setState({ phase: 'installing', error: null, progress: null, waitingFor: 0, dismissed: false })
  try {
    await updater.install(available.version)
  } catch (error) {
    local.remove(RESUME_PROJECT)
    useUpdateStore.setState({ phase: 'error', saveReply: null, error: String(error), failed: 'install', progress: null, waitingFor: 0 })
  }
}

// The sidecar sends a chat event for every project on startup and when a login wait changes.
// Keep just these flags, so opening another project cannot hide a parked turn.
export const useLoginWaits = create<Record<string, { seq: number; parked: boolean }>>(() => ({}))

export function useUpdateEvents() {
  useTauriEvent('sidecar://event', (event) => {
    if (event.type === 'ready') useLoginWaits.setState({}, true)
    if (event.type !== 'chat' || !newer(useLoginWaits.getState()[event.project]?.seq, event.seq)) return
    useLoginWaits.setState({ [event.project]: { seq: event.seq, parked: event.waiting?.kind === 'login' } })
  })
  useTauriEvent('update:progress', (progress) => {
    useUpdateStore.setState({ progress })
  })
  useTauriEvent('update:waiting', (waitingFor) => {
    useUpdateStore.setState({ waitingFor })
  })
}

export function takeResumeProject() {
  const id = local.get(RESUME_PROJECT)
  if (id !== null) local.remove(RESUME_PROJECT)
  return id
}

export function useUpdateSave(save: () => Promise<string | undefined>) {
  useTauriEvent('update:save', async (reply) => {
    if (useUpdateStore.getState().phase !== 'installing') return
    useUpdateStore.setState({ waitingFor: 0, saveReply: reply })
    try {
      const id = await save()
      const update = useUpdateStore.getState()
      if (update.phase !== 'installing' || update.saveReply !== reply) return
      if (id) {
        local.set(RESUME_PROJECT, id)
        if (local.get(RESUME_PROJECT) !== id) throw new Error('Could not save the open project')
      }
      await updater.saved(reply, true)
    } catch {
      await updater.saved(reply, false)
    }
  })
}
