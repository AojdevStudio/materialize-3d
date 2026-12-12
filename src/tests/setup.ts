import { configure, getConfig } from '@testing-library/react'

// A query that fails inside waitFor or findBy* builds its error with the whole DOM printed, on every poll, and no one
// reads it. Under CPU load more polls fire before the DOM changes, so that printing grows with the load (#384).
// Testing Library flags its polls with `_disableExpensiveErrorDiagnostics`, which its types leave out, and prints the
// DOM again when a wait times out. So a poll's error skips the DOM, and every error a test sees still has it.
const printDom = getConfig().getElementError
configure({
  getElementError: (message, container) =>
    (getConfig() as { _disableExpensiveErrorDiagnostics?: boolean })._disableExpensiveErrorDiagnostics
      ? Object.assign(new Error(message ?? ''), { name: 'TestingLibraryElementError' })
      : printDom(message, container),
})

// jsdom has no ResizeObserver (the studio's ModelView uses it)
if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class ResizeObserver {
    callback: ResizeObserverCallback
    constructor(callback: ResizeObserverCallback) {
      this.callback = callback
    }
    observe() {}
    unobserve() {}
    disconnect() {}
  }
}

// jsdom parses its default stylesheet and loads its CSS code on the first computed
// style read in each test file. Role queries and focus() read styles, so pay it here,
// outside any test's timeout, where host load cannot turn it into a timeout (#113).
// jsdom 31 resolves a computed style only when a property is read (#384).
if (typeof window !== 'undefined') {
  void window.getComputedStyle(document.body).display
}

// Node 25 and newer has its own localStorage. Without --localstorage-file it stays undefined and hides jsdom's, so
// tests get an in-memory one.
if (typeof window !== 'undefined' && window.localStorage === undefined) {
  const items = new Map<string, string>()
  const storage: Storage = {
    get length() {
      return items.size
    },
    clear: () => items.clear(),
    getItem: (key) => items.get(key) ?? null,
    key: (index) => [...items.keys()][index] ?? null,
    removeItem: (key) => void items.delete(key),
    setItem: (key, value) => void items.set(key, String(value)),
  }
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true })
}
