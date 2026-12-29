import { create } from 'zustand'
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
  currentVersion: string | null
  available: AvailableUpdate | null
  error: string | null
  failed: 'check' | 'install' | null
  progress: UpdateProgress | null
  /** Running builds the downloaded update waits for before it installs. Null while downloading, 0 once ready to install. */
  waitingFor: number | null
  /** A timed-out save must not set the project to reopen, even if it completes during a retry. */
  saveReply: string | null
  /** A check can swap Rust's pending package just before a click acquires it. */
  replacement: UpdateCheck | null
  /** Later hides the banner for this launch only. The next launch asks again. */
  dismissed: boolean
}

const UPDATE_DEFAULT_STATE: UpdateState = {
  phase: 'idle',
  currentVersion: null,
  available: null,
  error: null,
  failed: null,
  progress: null,
  waitingFor: null,
  saveReply: null,
  replacement: null,
  dismissed: false,
}

export const useUpdateStore = create<UpdateState>()(() => ({ ...UPDATE_DEFAULT_STATE }))

let inFlight: Promise<void> | null = null
let manual = false
let checkedAtLaunch = false

/** A manual check can join a quiet one. An answer never overwrites a click in progress. */
export function checkForUpdates(source: 'manual' | 'background' = 'manual'): Promise<void> {
  const before = useUpdateStore.getState()
  if (before.phase === 'installing') return Promise.resolve()
  if (source === 'manual') {
    manual = true
    useUpdateStore.setState({ phase: 'checking', error: null })
  }
  inFlight ??= (async () => {
    try {
      const check = await updater.check()
      const current = useUpdateStore.getState()
      if (current.phase === 'installing') {
        if (check.status === 'upToDate' || check.packageId !== current.available?.packageId) useUpdateStore.setState({ replacement: check })
        return
      }
      if (check.status === 'available') {
        const same = current.available?.packageId === check.packageId
        if (!manual && same && current.failed === 'install') return
        useUpdateStore.setState({
          phase: 'available', currentVersion: check.currentVersion, available: check, failed: null, error: null,
          dismissed: same && current.dismissed, progress: same ? current.progress : null,
        })
      } else {
        useUpdateStore.setState({ ...UPDATE_DEFAULT_STATE, phase: 'upToDate', currentVersion: check.currentVersion })
      }
    } catch {
      if (manual && useUpdateStore.getState().phase !== 'installing') {
        useUpdateStore.setState({ phase: 'error', error: 'Could not check for updates. Check your connection and try again.', failed: 'check' })
      }
    } finally {
      manual = false
      inFlight = null
    }
  })()
  return inFlight
}

export function checkForUpdatesAtLaunch(): Promise<void> {
  if (checkedAtLaunch) return Promise.resolve()
  checkedAtLaunch = true
  return checkForUpdates('background')
}

export function waitingMessage(builds: number): string {
  return `Waiting for ${builds === 1 ? '1 build' : `${builds} builds`} to finish. Then the update installs and the app restarts.`
}

export function dismissUpdate(): void {
  useUpdateStore.setState({ dismissed: true })
}

/** Update now. On success the backend restarts the app, so this only returns on failure. */
export async function installUpdate(): Promise<void> {
  const { available, phase } = useUpdateStore.getState()
  if (!available || phase === 'installing') return
  useUpdateStore.setState({ phase: 'installing', replacement: null, error: null, failed: null, waitingFor: null, dismissed: false })
  try {
    await updater.install(available.version, available.packageId)
  } catch (error) {
    local.remove(RESUME_PROJECT)
    const latest = useUpdateStore.getState().replacement
    if (latest) {
      useUpdateStore.setState({
        ...UPDATE_DEFAULT_STATE, currentVersion: latest.currentVersion,
        phase: latest.status, available: latest.status === 'available' ? latest : null,
      })
      return
    }
    const reason = typeof error === 'string' ? error : 'The update could not be installed. Try again.'
    useUpdateStore.setState({ phase: 'error', error: reason, failed: 'install', progress: null, waitingFor: null, saveReply: null })
  }
}

export const RESUME_PROJECT = 'update.resumeProject'

export function useUpdateEvents() {
  useTauriEvent('update:progress', (progress) => {
    const { available } = useUpdateStore.getState()
    if (available && available.packageId === progress.packageId) useUpdateStore.setState({ progress })
  })
  useTauriEvent('update:waiting', (waitingFor) => {
    if (useUpdateStore.getState().phase === 'installing') useUpdateStore.setState({ waitingFor })
  })
}
