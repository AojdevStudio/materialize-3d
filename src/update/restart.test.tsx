// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { invokeMock, listeners, mockSidecar, projectA, projectB, resetSidecar } from '../studio/sidecarMock'
import StudioApp from '../studio/StudioApp'
import { useUpdateStore } from './store'

const events = new Map<string, (event: { payload: unknown }) => void>()
const reply = vi.fn()
vi.mock('@tauri-apps/api/core', async () => (await import('../studio/sidecarMock')).tauriCore())
vi.mock('@tauri-apps/api/webview', async () => (await import('../studio/sidecarMock')).tauriWebview())
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: vi.fn() }))
vi.mock('@tauri-apps/api/event', () => ({
  emit: (...args: unknown[]) => reply(...args),
  listen: async (name: string, handler: (event: { payload: unknown }) => void) => {
    events.set(name, handler)
    return () => events.delete(name)
  },
}))

Element.prototype.scrollIntoView = vi.fn()

afterEach(() => {
  cleanup()
  useUpdateStore.setState({ phase: 'idle' }, true)
  resetSidecar()
})

it('one click waits for the other design, then reopens the same project with the last edit and file', async () => {
  const store = mockSidecar({
    'projects.status': async () => ({ [projectB.id]: { running: true, parts: 0, printed: false, printFiles: 0, lastMs: 1 } }),
    'drafts.set': async ({ key, text, attachments }, save) => {
      const { rev } = await save() as { rev: number }
      store.drafts[String(key)] = { rev, text: String(text), attachments: attachments as string[] }
      return { rev }
    },
  }, [projectA, projectB])
  const native = invokeMock.getMockImplementation()!
  invokeMock.mockImplementation((cmd, args) => {
    if (cmd === 'update_check') return Promise.resolve({ status: 'available', currentVersion: '0.4.0', version: '9.9.9', packageId: 1 })
    if (cmd === 'update_install') return new Promise(() => {})
    return native(cmd, args)
  })
  const nav = () => within(screen.getByRole('navigation', { name: 'Projects' }))
  const prompt = () => screen.getByTestId('prompt') as HTMLTextAreaElement
  render(<StudioApp />)
  fireEvent.click(await nav().findByText(projectA.title))
  await screen.findByPlaceholderText('Reply, paste a link, or attach a file')
  fireEvent.click(screen.getByTestId('update-now'))
  expect(invokeMock.mock.calls.filter(([cmd]) => cmd === 'update_install')).toHaveLength(1)
  await act(async () => events.get('update:waiting')!({ payload: 1 }))
  expect(screen.getByTestId('update-progress').textContent).toContain(projectB.title)
  fireEvent.change(prompt(), { target: { value: 'Wider slots' } })
  await act(async () => listeners.drop[0]({ payload: { type: 'drop', paths: ['/tmp/clip.stl'] } }))
  expect(reply).not.toHaveBeenCalled()
  await act(async () => events.get('update:save')!({ payload: 'update:saved:1' }))
  expect(reply).toHaveBeenCalledWith('update:saved:1', true)
  cleanup()
  useUpdateStore.setState({ phase: 'idle' }, true)
  render(<StudioApp />)
  expect((await nav().findByRole('button', { current: true })).title).toBe(projectA.title)
  expect(prompt().value).toBe('Wider slots')
  expect(screen.getByTestId('attachments').textContent).toContain('clip.stl')
})

it('checks again after four hours, stays quiet offline and keeps a verified update clickable', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  try {
    mockSidecar()
    const native = invokeMock.getMockImplementation()!
    let checks = 0
    invokeMock.mockImplementation((cmd, args) => {
      if (cmd === 'update_install') return new Promise(() => {})
      if (cmd !== 'update_check') return native(cmd, args)
      checks++
      if (checks === 1) return Promise.resolve({ status: 'upToDate', currentVersion: '0.4.0' })
      if (checks === 3) return Promise.resolve({ status: 'available', currentVersion: '0.4.0', version: '9.9.9', packageId: 1 })
      return Promise.reject('offline')
    })
    const tick = () => act(() => vi.advanceTimersByTimeAsync(4 * 60 * 60 * 1000))
    await act(async () => { render(<StudioApp />) })
    await tick()
    expect(checks).toBe(2)
    expect(screen.queryByTestId('update-error')).toBeNull()
    await tick()
    expect(screen.getByTestId('update-now')).toBeTruthy()
    await tick()
    fireEvent.click(screen.getByTestId('update-now'))
    expect(invokeMock).toHaveBeenCalledWith('update_install', { version: '9.9.9', packageId: 1 })
  } finally {
    vi.useRealTimers()
  }
})
