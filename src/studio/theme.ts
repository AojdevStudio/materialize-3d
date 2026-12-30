import { useEffect } from 'react'
import { create } from 'zustand'
import { local } from '../storage'

export type Theme = 'light' | 'dark'
export type Appearance = Theme | 'system'

/**
 * Where the person's choice is kept, in this app's own webview storage, so it outlives a restart. The script in
 * `index.html` reads it before the first paint, and a test holds that script to this key and this parse.
 */
const KEY = 'materialize-3d.theme'
const DARK_QUERY = '(prefers-color-scheme: dark)'

const parseChoice = (saved: string | null): Appearance => (saved === 'dark' || saved === 'system' ? saved : 'light')
const systemTheme = (): Theme =>
  typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(DARK_QUERY).matches ? 'dark' : 'light'
const resolve = (choice: Appearance): Theme => (choice === 'system' ? systemTheme() : choice)

/**
 * How a page in a frame learns the theme: a query on its address when it opens, and a message on each change. The guide
 * template (`sidecar/src/templates/guide.html`) listens for both, and a test holds it to these names.
 */
export const FRAME_THEME = { query: 'theme', message: 'm3d:theme' } as const

type ThemeState = {
  choice: Appearance
  theme: Theme
  setChoice: (choice: Appearance) => void
  toggle: () => void
}

const initial = parseChoice(local.get(KEY))

/**
 * The app's theme. Light unless the person chose dark or Match the Mac (`system`). Read the resolved theme with
 * `useTheme((s) => s.theme)`, the saved preference with `useTheme((s) => s.choice)`, or follow changes outside React
 * with `useTheme.subscribe`.
 */
export const useTheme = create<ThemeState>()((set, get) => ({
  choice: initial,
  theme: resolve(initial),
  setChoice: (choice) => {
    local.set(KEY, choice)
    set({ choice, theme: resolve(choice) })
  },
  toggle: () => {
    const next: Theme = get().theme === 'dark' ? 'light' : 'dark'
    local.set(KEY, next)
    set({ choice: next, theme: next })
  },
}))

/**
 * Keeps the root element's `data-theme` on the resolved theme, follows system changes when `system` is chosen, and
 * follows a choice made in another window of the app through the storage they share, so pop-outs and guide frames
 * stay in sync. Each window's root calls it once.
 */
export function useWindowTheme() {
  useEffect(() => {
    const sync = (saved: string | null) => {
      const choice = parseChoice(saved)
      useTheme.setState({ choice, theme: resolve(choice) })
    }
    // Another window may have saved a choice after this module loaded and before this listener starts.
    sync(local.get(KEY))
    const root = document.documentElement
    root.dataset.theme = useTheme.getState().theme
    const unsubscribe = useTheme.subscribe(({ theme }) => {
      root.dataset.theme = theme
    })
    const follow = (event: StorageEvent) => {
      if (event.key === KEY || event.key === null) sync(event.key === null ? null : event.newValue)
    }
    window.addEventListener('storage', follow)
    const media = typeof window.matchMedia === 'function' ? window.matchMedia(DARK_QUERY) : null
    const onSystem = (event: MediaQueryListEvent) => {
      if (useTheme.getState().choice === 'system') useTheme.setState({ theme: event.matches ? 'dark' : 'light' })
    }
    media?.addEventListener('change', onSystem)
    return () => {
      unsubscribe()
      window.removeEventListener('storage', follow)
      media?.removeEventListener('change', onSystem)
    }
  }, [])
}
