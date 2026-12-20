/**
 * The window's only way to web storage. Storage throws on a full quota (`QuotaExceededError`) and when the webview
 * refuses it (`SecurityError`, which even reading `localStorage` can raise). Each throw that reached the UI broke it
 * (#472, #473), so these calls never throw: a read that fails finds nothing, and a save or removal that fails is lost.
 * `scripts/ci/web-storage.test.ts` keeps every other file off `localStorage` and `sessionStorage`.
 */
export interface SafeStorage {
  /** The saved value, or null when nothing is saved or storage refuses the read. */
  get: (key: string) => string | null
  /** Saves `value`. When storage refuses it, the value lives only as long as the caller keeps it. */
  set: (key: string, value: string) => void
  remove: (key: string) => void
}

/** Wraps the storage `open` returns, so no throw from `open` or the storage reaches the caller. */
export function guarded(open: () => Storage): SafeStorage {
  const attempt = <T>(fallback: T, act: (storage: Storage) => T): T => {
    try {
      return act(open())
    } catch {
      return fallback
    }
  }
  return {
    get: (key) => attempt(null, (storage) => storage.getItem(key)),
    set: (key, value) => attempt(undefined, (storage) => storage.setItem(key, value)),
    remove: (key) => attempt(undefined, (storage) => storage.removeItem(key)),
  }
}

/** This app's `localStorage`, which outlives a restart and is shared by its windows. */
export const local = guarded(() => localStorage)
