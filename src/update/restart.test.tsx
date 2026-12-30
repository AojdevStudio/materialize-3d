// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { emit, invokeMock, listeners, mockSidecar, projectA, projectB, resetSidecar, sidecarCalls, view } from '../studio/sidecarMock'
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
    if (name === 'sidecar://event') {
      listeners.sidecar.push(handler)
      return () => {
        const index = listeners.sidecar.indexOf(handler)
        if (index >= 0) listeners.sidecar.splice(index, 1)
      }
    }
    events.set(name, handler)
    return () => events.delete(name)
  },
}))

Element.prototype.scrollIntoView = vi.fn()

afterEach(() => {
  cleanup()
  useUpdateStore.setState({ phase: 'idle' }, true)
  reply.mockClear()
  resetSidecar()
})

function offerUpdate(install = () => new Promise<never>(() => {})) {
  const native = invokeMock.getMockImplementation()!
  invokeMock.mockImplementation((cmd, args) => {
    if (cmd === 'update_check') return Promise.resolve({ status: 'available', currentVersion: '0.4.0', version: '9.9.9', packageId: 1 })
    if (cmd === 'update_install') return install()
    return native(cmd, args)
  })
}

it.each(['studio', 'settings', 'composer', 'files', 'files-composer'])('restores update focus after save failure only if it held focus (%s)', async (surface) => {
  mockSidecar({}, [projectA])
  let fail!: (error: Error) => void
  offerUpdate(() => new Promise<never>((_, reject) => { fail = reject }))
  render(<StudioApp />)
  await screen.findByTestId('update-now')
  const files = surface === 'files' || surface === 'files-composer'
  if (files) {
    fireEvent.click(await screen.findByTestId(`recent-${projectA.id}`))
    fireEvent.click(await screen.findByTestId('files-tab'))
    await emit({ type: 'chat', ...view(projectA.id, { seq: 2, running: true }) })
    await screen.findByTestId('stop')
  }
  if (surface === 'settings') {
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    fireEvent.click(screen.getByRole('button', { name: 'Updates' }))
  }
  const button = screen.getByRole('button', { name: 'Update to 9.9.9' })
  button.focus()
  fireEvent.click(button)
  if (surface === 'studio') expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Updates' }))
  const moved = surface === 'composer' || surface === 'files-composer'
  if (moved) screen.getByTestId('prompt').focus()
  if (files) {
    await emit({ type: 'chat', ...view(projectA.id, { seq: 3 }) })
    expect((await screen.findByTestId('files-tab')).getAttribute('aria-selected')).toBe('true')
    const target = moved ? screen.getByTestId('prompt') : screen.getByRole('region', { name: 'Updates' })
    expect(document.activeElement).toBe(target)
  }
  const focused = document.activeElement as HTMLElement
  expect(focused).not.toBe(document.body)
  await act(async () => events.get('update:save')!({ payload: 'update:saved:1' }))
  expect(focused.closest('[inert]')).toBeTruthy()
  // jsdom does not drop focus when the window becomes inert like a browser does.
  focused.blur()
  await act(async () => fail(new Error('Could not save')))
  const alert = screen.getByRole('alert')
  expect(document.activeElement).toBe(moved ? document.body : alert)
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
  offerUpdate()
  const nav = () => within(screen.getByRole('navigation', { name: 'Projects' }))
  const prompt = () => screen.getByTestId('prompt') as HTMLTextAreaElement
  render(<StudioApp />)
  fireEvent.click(await screen.findByRole('button', { name: 'Designs' }))
  const designs = within(await screen.findByRole('region', { name: 'Designs' }))
  fireEvent.click(await designs.findByText(projectA.title))
  await screen.findByPlaceholderText('Reply, paste a link, or attach a file')
  fireEvent.click(screen.getByRole('button', { name: 'Update to 9.9.9' }))
  expect(invokeMock.mock.calls.filter(([cmd]) => cmd === 'update_install')).toHaveLength(1)
  await act(async () => events.get('update:waiting')!({ payload: 1 }))
  expect(screen.getByTestId('update-progress').textContent).toContain(projectB.title)
  fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
  fireEvent.click(screen.getByRole('button', { name: 'Updates' }))
  expect(screen.getByTestId('update-progress').textContent).toContain(projectB.title)
  fireEvent.click(screen.getByRole('button', { name: 'Close' }))
  fireEvent.change(prompt(), { target: { value: 'Wider slots' } })
  await act(async () => listeners.drop[0]({ payload: { type: 'drop', paths: ['/tmp/clip.stl'] } }))
  expect(reply).not.toHaveBeenCalled()
  await act(async () => events.get('update:save')!({ payload: 'update:saved:1' }))
  expect(reply).toHaveBeenCalledWith('update:saved:1', true)
  cleanup()
  useUpdateStore.setState({ phase: 'idle' }, true)
  render(<StudioApp />)
  await screen.findByRole('navigation', { name: 'Projects' })
  expect((await nav().findByRole('button', { current: true })).title).toBe(projectA.title)
  expect(prompt().value).toBe('Wider slots')
  expect(screen.getByTestId('attachments').textContent).toContain('clip.stl')
})

it.each(['before click', 'while waiting'])('refuses restart after a paste started %s fails and does not guess between running projects', async (when) => {
  let rejectPaste!: (error: Error) => void
  const running = { running: true, parts: 0, printed: false, printFiles: 0, lastMs: 1 }
  mockSidecar({
    'projects.status': async () => ({ [projectA.id]: running, [projectB.id]: running }),
    'drafts.picture': () => new Promise((_, reject) => { rejectPaste = reject }),
  }, [projectA, projectB])
  offerUpdate()
  render(<StudioApp />)
  const prompt = await screen.findByTestId('prompt')
  const paste = async () => {
    fireEvent.paste(prompt, { clipboardData: { files: [new File(['png'], 'shot.png', { type: 'image/png' })] } })
    await waitFor(() => expect(sidecarCalls('drafts.picture')).toHaveLength(1))
  }
  if (when === 'before click') await paste()
  const top = within(screen.getByRole('banner'))
  fireEvent.click(top.getByRole('button', { name: 'Update to 9.9.9' }))
  await act(async () => events.get('update:waiting')!({ payload: 1 }))
  expect(screen.getByTestId('update-progress').textContent).toContain('Waiting for 1 build')
  if (when === 'while waiting') {
    await paste()
    await act(async () => rejectPaste(new Error('disk full')))
  }
  await act(async () => { events.get('update:save')!({ payload: 'update:saved:2' }) })
  if (when === 'before click') {
    expect(reply).not.toHaveBeenCalled()
    await act(async () => rejectPaste(new Error('disk full')))
  }
  expect(reply).toHaveBeenCalledExactlyOnceWith('update:saved:2', false)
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

it('names the building design when another design is waiting for sign-in in the background', async () => {
  const running = { running: true, parts: 0, printed: false, printFiles: 0, lastMs: 1 }
  mockSidecar({
    'projects.status': async () => ({ [projectA.id]: running, [projectB.id]: running }),
  }, [projectA, projectB])
  offerUpdate()
  render(<StudioApp />)
  await screen.findByTestId('prompt')
  const chat = (seq: number, login: boolean) => emit({
    type: 'chat', ...view(projectA.id, { seq, running: true, waiting: login ? { kind: 'login' } : null }),
  })
  chat(99, false)
  cleanup()
  useUpdateStore.setState(useUpdateStore.getInitialState(), true)
  render(<StudioApp />)
  await screen.findByTestId('prompt')
  chat(2, true)
  fireEvent.click(screen.getByTestId('update-now'))
  await act(async () => events.get('update:waiting')!({ payload: 1 }))
  const waiting = () => screen.getByTestId('update-progress').textContent
  expect(waiting()).toContain(projectB.title)
  chat(1, false)
  expect(waiting()).toContain(projectB.title)
  chat(3, false)
  expect(waiting()).toContain('Waiting for 1 build')
})

it('keeps a sign-in wait learned by opening a design when switching to the building design', async () => {
  const running = { running: true, parts: 0, printed: false, printFiles: 0, lastMs: 1 }
  const login = { kind: 'login', provider: 'anthropic', name: 'Anthropic', fix: 'Sign in to Anthropic.' }
  mockSidecar({
    'projects.status': async () => ({ [projectA.id]: running, [projectB.id]: running }),
    'chat.open': async ({ project }) => view(String(project), { seq: 20, running: true, waiting: project === projectA.id ? login : null }),
  }, [projectA, projectB])
  offerUpdate()
  render(<StudioApp />)
  fireEvent.click(await screen.findByRole('button', { name: 'Designs' }))
  const designs = within(await screen.findByRole('region', { name: 'Designs' }))
  fireEvent.click(await designs.findByText(projectA.title))
  await screen.findByTestId('setup-needed')
  fireEvent.click(within(screen.getByRole('navigation', { name: 'Projects' })).getByText(projectB.title))
  await screen.findByTestId('stop')
  fireEvent.click(screen.getByTestId('update-now'))
  await act(async () => events.get('update:waiting')!({ payload: 1 }))
  expect(screen.getByTestId('update-progress').textContent).toContain(projectB.title)
  emit({ type: 'chat', ...view(projectA.id, { seq: 19, running: true }) })
  expect(screen.getByTestId('update-progress').textContent).toContain(projectB.title)
  emit({ type: 'chat', ...view(projectA.id, { seq: 21, running: true }) })
  expect(screen.getByTestId('update-progress').textContent).toContain('Waiting for 1 build')
  emit({ type: 'chat', ...view(projectB.id, { seq: 19, running: false }) })
  expect(screen.getByTestId('stop')).toBeTruthy()
  expect(screen.getByTestId('update-progress').textContent).toContain('Waiting for 1 build')
})

it('offers the update only once in the Model view header', async () => {
  mockSidecar({}, [projectA], {}, { [projectA.id]: [{ rel: 'part.stl', size: 20, modifiedMs: 2 }] })
  offerUpdate()
  render(<StudioApp />)
  fireEvent.click(await screen.findByTestId(`recent-${projectA.id}`))
  await screen.findByText('Your changes')
  const button = screen.getByRole('button', { name: 'Update to 9.9.9' })
  expect(screen.getByRole('banner').contains(button)).toBe(true)
})
