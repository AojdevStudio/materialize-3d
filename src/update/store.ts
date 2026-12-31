import { create } from 'zustand'
import { local } from '../storage'
import { updater, type UpdateCheck, type UpdateProgress } from '../studio/api'
import { useBuildWaits } from './buildWaits'
import { useTauriEvent } from './useTauriEvent'

type Offer = Extract<UpdateCheck, { status: 'available' }> & { checked: number }
type LastCheck = { currentVersion: string; checked: number }
export type UpdateState =
  | { phase: 'idle' }
  | { phase: 'checking'; progress: UpdateProgress | null }
  | { phase: 'upToDate'; currentVersion: string; checked: number }
  | { phase: 'available'; available: Offer; dismissed: boolean }
  | { phase: 'installing'; available: Offer; waitingFor: number; saveReply: string | null }
  | { phase: 'error'; failed: 'check'; available: Offer | null; lastCheck: LastCheck | null; error: string; dismissed: boolean }
  | { phase: 'error'; failed: 'install'; available: Offer; error: string; dismissed: boolean }

export const useUpdateStore = create<UpdateState>()(() => ({ phase: 'idle' }))
const RESUME_PROJECT = 'update.resumeProject'
let inFlight: Promise<void> | null = null

/** A check includes the background download. Both entry points wait for the same verified offer. */
export function checkForUpdates(): Promise<void> {
  return runCheck(false)
}

export function checkOnTimer(): Promise<void> {
  return runCheck(true)
}

function runCheck(background: boolean): Promise<void> {
  if (inFlight) return inFlight
  const before = useUpdateStore.getState()
  const previous = 'available' in before ? before.available : null
  if (background && previous) return Promise.resolve()
  if (before.phase === 'installing') return Promise.resolve()
  const deferred = 'dismissed' in before && before.dismissed && previous !== null
  const lastCheck = before.phase === 'upToDate' ? before : 'lastCheck' in before ? before.lastCheck : previous
  useUpdateStore.setState({ phase: 'checking', progress: null }, true)
  inFlight = updater.check()
    .then((check) => {
      if (check.status === 'available') {
        const dismissed = deferred && previous.packageId === check.packageId
        useUpdateStore.setState({ phase: 'available', available: { ...check, checked: Date.now() }, dismissed }, true)
      } else {
        useUpdateStore.setState({ phase: 'upToDate', currentVersion: check.currentVersion, checked: Date.now() }, true)
      }
    })
    .catch((error) => useUpdateStore.setState({
      phase: 'error', failed: 'check', available: previous, lastCheck, error: String(error), dismissed: background || deferred,
    }, true))
    .finally(() => { inFlight = null })
  return inFlight
}

export function checkForUpdatesAtLaunch(): Promise<void> {
  return useUpdateStore.getState().phase === 'idle' ? checkForUpdates() : inFlight ?? Promise.resolve()
}

export function dismissUpdate(): void {
  if ('dismissed' in useUpdateStore.getState()) useUpdateStore.setState({ dismissed: true })
}

const befores = new Set<() => Promise<string | undefined> | undefined>()
/**
 * Work to end before an install begins, as no new work starts once the gate closes. `work` answers undefined when there
 * is none, and else why the install must not go on, if it must not. Returns how to take it back.
 */
export function beforeInstall(work: () => Promise<string | undefined> | undefined): () => void {
  befores.add(work)
  return () => void befores.delete(work)
}

export async function installUpdate(): Promise<void> {
  const state = useUpdateStore.getState()
  if ((state.phase !== 'available' && state.phase !== 'error') || !state.available) return
  const { available } = state
  useUpdateStore.setState({ phase: 'installing', available, waitingFor: 0, saveReply: null }, true)
  try {
    const waits = [...befores].map((work) => work()).filter((wait) => wait !== undefined)
    const stop = waits.length > 0 ? (await Promise.all(waits)).find((reason) => reason !== undefined) : undefined
    if (stop !== undefined) {
      useUpdateStore.setState({ phase: 'error', failed: 'install', available, error: stop, dismissed: false }, true)
      return
    }
    await updater.install(available.version, available.packageId)
  } catch (error) {
    local.remove(RESUME_PROJECT)
    useUpdateStore.setState({ phase: 'error', failed: 'install', available, error: String(error), dismissed: false }, true)
  }
}

export function useUpdateEvents() {
  useBuildWaits()
  useTauriEvent('update:progress', (progress) => {
    if (useUpdateStore.getState().phase === 'checking') useUpdateStore.setState({ progress })
  })
  useTauriEvent('update:waiting', (waitingFor) => {
    if (useUpdateStore.getState().phase === 'installing') useUpdateStore.setState({ waitingFor })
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
