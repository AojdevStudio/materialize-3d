// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import page from '../../index.html?raw'

type ChangeListener = (event: MediaQueryListEvent) => void

function mockSystemDark(initial: boolean) {
  let matches = initial
  const listeners = new Set<ChangeListener>()
  const mql = {
    get matches() {
      return matches
    },
    media: '(prefers-color-scheme: dark)',
    addEventListener: (_: string, listener: ChangeListener) => listeners.add(listener),
    removeEventListener: (_: string, listener: ChangeListener) => listeners.delete(listener),
  }
  Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: () => mql })
  return {
    set(dark: boolean) {
      matches = dark
      const event = { matches: dark, media: mql.media } as MediaQueryListEvent
      for (const listener of listeners) listener(event)
    },
  }
}

// The theme is read once, when the module loads, as at the app's start. Each test loads it fresh.
const start = async () => {
  const { useTheme, useWindowTheme } = await import('./theme')
  renderHook(useWindowTheme)
  return useTheme.getState()
}

afterEach(() => {
  cleanup()
  window.localStorage.clear()
  delete (window as { matchMedia?: unknown }).matchMedia
  delete document.documentElement.dataset.theme
  vi.resetModules()
})

describe('theme', () => {
  it('starts light when nothing was saved, even when the Mac is in dark mode', async () => {
    mockSystemDark(true)
    const state = await start()
    expect(state.choice).toBe('light')
    expect(state.theme).toBe('light')
    expect(document.documentElement.dataset.theme).toBe('light')
  })

  it('starts dark when the person chose dark before', async () => {
    window.localStorage.setItem('materialize-3d.theme', 'dark')
    const state = await start()
    expect(state.choice).toBe('dark')
    expect(state.theme).toBe('dark')
    expect(document.documentElement.dataset.theme).toBe('dark')
  })

  it('follows the Mac and updates live when system is chosen, and stops when set explicitly', async () => {
    const os = mockSystemDark(false)
    window.localStorage.setItem('materialize-3d.theme', 'system')
    const { useTheme, useWindowTheme } = await import('./theme')
    renderHook(useWindowTheme)
    expect(useTheme.getState().choice).toBe('system')
    expect(useTheme.getState().theme).toBe('light')
    expect(document.documentElement.dataset.theme).toBe('light')

    act(() => os.set(true))
    expect(useTheme.getState().theme).toBe('dark')
    expect(document.documentElement.dataset.theme).toBe('dark')

    act(() => useTheme.getState().setChoice('light'))
    expect(document.documentElement.dataset.theme).toBe('light')
    act(() => os.set(false))
    act(() => os.set(true))
    expect(document.documentElement.dataset.theme).toBe('light')
  })

  it('takes a choice another window saved after the app loaded and before the window started, and follows storage events', async () => {
    const os = mockSystemDark(true)
    const { useTheme, useWindowTheme } = await import('./theme')
    window.localStorage.setItem('materialize-3d.theme', 'dark')
    renderHook(useWindowTheme)
    expect(useTheme.getState().theme).toBe('dark')
    expect(document.documentElement.dataset.theme).toBe('dark')

    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'materialize-3d.theme', newValue: 'system' }))
    })
    expect(useTheme.getState().choice).toBe('system')
    expect(useTheme.getState().theme).toBe('dark')

    act(() => os.set(false))
    expect(useTheme.getState().theme).toBe('light')
    expect(document.documentElement.dataset.theme).toBe('light')
  })
})

describe('the theme contract', () => {
  it('index.html reads the saved choice before the first paint with the key and rule theme.ts saves it by', async () => {
    const os = mockSystemDark(false)
    const { useTheme } = await import('./theme')
    const boot = new Function(/<script>([\s\S]*?)<\/script>/.exec(page)![1])
    for (const [choice, osDark, expected] of [
      ['light', false, 'light'],
      ['light', true, 'light'],
      ['dark', false, 'dark'],
      ['dark', true, 'dark'],
      ['system', false, 'light'],
      ['system', true, 'dark'],
    ] as const) {
      os.set(osDark)
      useTheme.getState().setChoice(choice)
      delete document.documentElement.dataset.theme
      boot()
      expect(document.documentElement.dataset.theme).toBe(expected)
      expect(useTheme.getState().theme).toBe(expected)
    }
  })
})
