// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { invokeMock, listeners, mockSidecar, projectA, projectB, resetSidecar, sidecarCalls } from '../studio/sidecarMock'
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
  useUpdateStore.setState(useUpdateStore.getInitialState(), true)
  reply.mockClear()
  resetSidecar()
})

function offerUpdate() {
  const native = invokeMock.getMockImplementation()!
  invokeMock.mockImplementation((cmd, args) => {
    if (cmd === 'update_check') return Promise.resolve({ status: 'available', currentVersion: '0.4.0', version: '9.9.9' })
    if (cmd === 'update_install') return new Promise(() => {})
    return native(cmd, args)
  })
}

it('one click waits for the other design, then reopens the same project with the last edit and file', async () => {
  const store = mockSidecar({
    'projects.status': async () => ({ [projectB.id]: { running: true, parts: 0, printed: false, printFiles: 0, lastMs: 1 } }),
    'drafts.set': async ({ key, text, attachments }, save) => {
      const { rev } = await save() as { rev: number }
      store.drafts[String(key)] = { rev, text: String(text), attachments: attachments as string[] }
      return { rev }
    },
  }, [projectA, projectB])
  offerUpdate()
  const nav = () => within(screen.getByRole('navigation', { name: 'Projects' }))
  const prompt = () => screen.getByTestId('prompt') as HTMLTextAreaElement
  render(<StudioApp />)
  fireEvent.click(await screen.findByRole('button', { name: 'Designs' }))
  const designs = within(await screen.findByRole('region', { name: 'Designs' }))
  fireEvent.click(await designs.findByText(projectA.title))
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
  useUpdateStore.setState(useUpdateStore.getInitialState(), true)
  render(<StudioApp />)
  await screen.findByRole('navigation', { name: 'Projects' })
  expect((await nav().findByRole('button', { current: true })).title).toBe(projectA.title)
  expect(prompt().value).toBe('Wider slots')
  expect(screen.getByTestId('attachments').textContent).toContain('clip.stl')
})

it('never confirms a restart when a pending paste fails and does not guess between running projects', async () => {
  let rejectPaste!: (error: Error) => void
  const running = { running: true, parts: 0, printed: false, printFiles: 0, lastMs: 1 }
  mockSidecar({
    'projects.status': async () => ({ [projectA.id]: running, [projectB.id]: running }),
    'drafts.picture': () => new Promise((_, reject) => { rejectPaste = reject }),
  }, [projectA, projectB])
  offerUpdate()
  render(<StudioApp />)
  const prompt = await screen.findByTestId('prompt')
  fireEvent.paste(prompt, { clipboardData: { files: [new File(['png'], 'shot.png', { type: 'image/png' })] } })
  await waitFor(() => expect(sidecarCalls('drafts.picture')).toHaveLength(1))
  fireEvent.click(screen.getByTestId('update-now'))
  await act(async () => events.get('update:waiting')!({ payload: 1 }))
  expect(screen.getByTestId('update-progress').textContent).toContain('Waiting for 1 build')
  await act(async () => { events.get('update:save')!({ payload: 'update:saved:2' }) })
  expect(reply).not.toHaveBeenCalled()
  await act(async () => rejectPaste(new Error('disk full')))
  expect(reply).toHaveBeenCalledExactlyOnceWith('update:saved:2', false)
})
