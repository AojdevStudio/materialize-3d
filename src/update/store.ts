import { create } from 'zustand'
import { local } from '../storage'
import { updater, type UpdateCheck, type UpdateProgress } from '../studio/api'
import { useTauriEvent } from './useTauriEvent'

type Offer = Extract<UpdateCheck, { status: 'available' }>
type UpdateState =
  | { phase: 'idle' }
  | { phase: 'checking'; progress: UpdateProgress | null }
  | { phase: 'upToDate'; currentVersion: string; checked: number }
  | { phase: 'available'; available: Offer; dismissed: boolean }
  | { phase: 'installing'; available: Offer; waitingFor: number; saveReply: string | null }
  | { phase: 'error'; available: Offer | null; error: string; dismissed: boolean }

export const useUpdateStore = create<UpdateState>()(() => ({ phase: 'idle' }))
export const RESUME_PROJECT = 'update.resumeProject'
let checkedAtLaunch = false
let inFlight: Promise<void> | null = null

/** A check includes the background download. Both entry points wait for the same verified offer. */
export function checkForUpdates(): Promise<void> {
  if (inFlight) return inFlight
  const before = useUpdateStore.getState()
  if (before.phase === 'installing') return Promise.resolve()
  useUpdateStore.setState({ phase: 'checking', progress: null }, true)
  inFlight = updater.check()
    .then((check) => {
      if (check.status === 'available') {
        const dismissed = before.phase === 'available' && before.dismissed && before.available.packageId === check.packageId
        useUpdateStore.setState({ phase: 'available', available: check, dismissed }, true)
      } else {
        useUpdateStore.setState({ phase: 'upToDate', currentVersion: check.currentVersion, checked: Date.now() }, true)
      }
    })
    .catch((error) => useUpdateStore.setState({ phase: 'error', available: null, error: String(error), dismissed: false }, true))
    .finally(() => { inFlight = null })
  return inFlight
}

export function checkForUpdatesAtLaunch(): Promise<void> {
  if (checkedAtLaunch) return Promise.resolve()
  checkedAtLaunch = true
  return checkForUpdates()
}

export function dismissUpdate(): void {
  useUpdateStore.setState({ dismissed: true })
}

export async function installUpdate(): Promise<void> {
  const state = useUpdateStore.getState()
  if ((state.phase !== 'available' && state.phase !== 'error') || !state.available) return
  const { available } = state
  useUpdateStore.setState({ phase: 'installing', available, waitingFor: 0, saveReply: null }, true)
  try {
    await updater.install(available.version, available.packageId)
  } catch (error) {
    local.remove(RESUME_PROJECT)
    useUpdateStore.setState({ phase: 'error', available, error: String(error), dismissed: false }, true)
  }
}

export function useUpdateEvents() {
  useTauriEvent('update:progress', (progress) => {
    if (useUpdateStore.getState().phase === 'checking') useUpdateStore.setState({ progress })
  })
  useTauriEvent('update:waiting', (waitingFor) => {
    if (useUpdateStore.getState().phase === 'installing') useUpdateStore.setState({ waitingFor })
  })
}
