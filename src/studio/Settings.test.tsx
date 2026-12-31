// @vitest-environment jsdom
import './dialogMock'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

type Listener = (event: { payload: unknown }) => void
const { invokeMock, revealMock, listeners } = vi.hoisted(() => ({ invokeMock: vi.fn(), revealMock: vi.fn(), listeners: [] as Listener[] }))

vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }))
vi.mock('@tauri-apps/api/event', () => ({
  listen: (name: string, listener: Listener) => {
    if (name === 'sidecar://event') listeners.push(listener)
    return Promise.resolve(() => {})
  },
}))
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: () => Promise.resolve(), revealItemInDir: revealMock }))
vi.mock('@tauri-apps/api/webview', () => ({ getCurrentWebview: () => ({ onDragDropEvent: () => Promise.resolve(() => {}) }) }))

import type { Login, MobilePairing, ModelChoice, ModelOption, PairedDevice, Printer, Project, Settings, Toolchain } from '../../sidecar/src/protocol'
import type { BambuLastUsed, PrinterChoice, SlicerCheck } from './api'
import StudioApp from './StudioApp'

Element.prototype.scrollIntoView = vi.fn()

afterEach(() => {
  cleanup()
  invokeMock.mockReset()
  revealMock.mockReset()
  listeners.length = 0
  slicerAnswer = undefined
  printerSaved = undefined
  window.localStorage.clear()
  delete document.documentElement.dataset.theme
})

const emit = (event: object) => act(async () => listeners.forEach((listener) => listener({ payload: event })))

const claudeOnly: Login[] = [
  { provider: 'anthropic', name: 'Anthropic', login: 'oauth', kinds: ['oauth', 'api_key'] },
  { provider: 'openai-codex', name: 'ChatGPT', login: null, kinds: ['oauth'] },
]
const bothIn = claudeOnly.map((login) => (login.provider === 'openai-codex' ? { ...login, login: 'oauth' as const } : login))
const models: ModelOption[] = [
  { provider: 'anthropic', modelId: 'claude-opus-5-5', name: 'Opus 5.5', description: 'The strongest for hard parts.' },
  { provider: 'anthropic', modelId: 'claude-sonnet-5-5', name: 'Sonnet 5.5', description: 'Fast for everyday parts.' },
  { provider: 'openai-codex', modelId: 'gpt-6.3-astra', name: 'GPT 6.3 Astra', description: 'Good for drawings.', defaultHelper: true },
]
const FOLDER = '/Users/someone/Documents/Materialize 3D'
const project: Project = { id: '2026-11-12-clip', conversation: 1, title: 'Cable clip', createdMs: 1, model: { provider: 'anthropic', modelId: 'claude-opus-5-5' }, helper: null, roles: 0, engine: 'manifold' }

const P2S = { machine: 'Bambu Lab P2S 0.4 nozzle', process: '0.20mm Standard @BBL P2S', filament: 'Bambu PETG Basic @BBL P2S' }
const A1_MINI = { machine: 'Bambu Lab A1 mini 0.4 nozzle', process: '0.20mm Standard @BBL A1M', filament: 'Bambu PLA Basic @BBL A1M' }
const printers: PrinterChoice[] = [
  {
    printer: 'Bambu Lab P2S',
    plates: ['Textured PEI Plate', 'Supertack Plate'],
    defaultPlate: 'Textured PEI Plate',
    nozzles: [{ nozzle: '0.4', ...P2S, processes: [P2S.process, '0.16mm Standard @BBL P2S'], filaments: [P2S.filament, 'Bambu PLA Basic @BBL P2S'] }],
  },
  {
    printer: 'Bambu Lab A1 mini',
    plates: ['Textured PEI Plate'],
    defaultPlate: 'Textured PEI Plate',
    nozzles: [{ nozzle: '0.4', ...A1_MINI, processes: [A1_MINI.process], filaments: [A1_MINI.filament] }],
  },
]
const preset = (name: string) => ({ name, system: name })
const lastUsedA1Mini: BambuLastUsed = {
  printer: 'Bambu Lab A1 mini',
  nozzle: '0.4',
  machine: preset(A1_MINI.machine),
  process: preset(A1_MINI.process),
  filament: preset(A1_MINI.filament),
  plate: 'Textured PEI Plate',
}

type Machine = { toolchain: Toolchain; slicer: SlicerCheck }
const ready: Machine = { toolchain: { uv: '0.9.2', python: '3.12.1' }, slicer: { found: 'ready', version: '02.09.02.65' } }

/** When set, each slicer check waits for this answer instead of the machine's. */
let slicerAnswer: (() => Promise<SlicerCheck>) | undefined
/** When set, printer.set answers only once this settles. */
let printerSaved: Promise<void> | undefined

const pairing = (): MobilePairing => ({
  kind: 'ready',
  url: 'https://computer.tail0000.ts.net:47380/pair?code=abc',
  svg: '<svg xmlns="http://www.w3.org/2000/svg"/>',
  expiresMs: Date.now() + 278_000,
})
const tablet: PairedDevice = { id: 'device-1', name: 'Test iPad', pairedMs: Date.UTC(2026, 11, 15, 18), connected: true }
const offlinePhone: PairedDevice = { id: 'device-2', name: 'Old iPhone', pairedMs: Date.UTC(2026, 10, 2, 18) }

function mockApp(machine: Machine = ready, logins: Login[] = claudeOnly, waiting: object | null = null, listed = models, initialDevices: PairedDevice[] = [tablet]) {
  revealMock.mockResolvedValue(undefined)
  const store: { settings: Settings; logins: Login[]; devices: PairedDevice[] } = {
    logins,
    devices: initialDevices,
    settings: {
      model: { provider: 'anthropic', modelId: 'claude-opus-5-5' },
      thinking: 'high',
      printer: { ...P2S, plate: 'Textured PEI Plate' },
      astra: true,
    },
  }
  const state = () => ({ setup: { step: 'check', done: true }, settings: store.settings, projects: [project], drafts: {}, importBlocked: null })
  const answers: Record<string, (params: Record<string, unknown>) => unknown> = {
    'state.get': state,
    'settings.set': (params) => {
      store.settings = { ...store.settings, ...params }
      return state()
    },
    'printer.set': (params) => {
      store.settings = { ...store.settings, printer: params as Printer }
      return state()
    },
    'setup.tools': () => machine.toolchain,
    'auth.status': () => store.logins,
    'auth.logout': (params) => {
      store.logins = store.logins.map((l) => (l.provider === params.provider ? { ...l, login: null } : l))
      return store.logins
    },
    'auth.setKey': (params) => {
      store.logins = store.logins.map((l) => (l.provider === params.provider ? { ...l, login: 'api_key' } : l))
      return store.logins
    },
    'setup.check': () => [],
    'models.list': () => listed.filter((m) => store.logins.some((l) => l.provider === m.provider && l.login !== null)),
    'projects.status': () => ({}),
    'app.ping': () => ({ version: '1.2.3' }),
    'chat.open': () => ({ project: project.id, entries: [], running: false, waiting, turn: null, handoffs: [], seq: 0 }),
    'mobile.pair': () => pairing(),
    'mobile.devices': () => store.devices,
    'mobile.forget': (params) => {
      store.devices = store.devices.filter((device) => device.id !== params.device)
      return store.devices
    },
  }
  invokeMock.mockImplementation((command: string, args: { method: string; params: Record<string, unknown> }) => {
    if (command === 'update_check') return Promise.resolve({ status: 'upToDate', currentVersion: '0.4.0' })
    if (command === 'studio_slicer') return slicerAnswer?.() ?? Promise.resolve(machine.slicer)
    if (command === 'studio_projects_folder') return Promise.resolve(FOLDER)
    if (command === 'studio_printers') return Promise.resolve(printers)
    if (command === 'bambu_last_used') return Promise.resolve(lastUsedA1Mini)
    if (command === 'studio_files') return Promise.resolve([])
    if (command !== 'sidecar') return Promise.resolve(undefined)
    if (args.method === 'printer.set' && printerSaved) return printerSaved.then(() => answers['printer.set'](args.params))
    return Promise.resolve(answers[args.method]?.(args.params) ?? null)
  })
  return store
}

const calls = (method: string) => invokeMock.mock.calls.filter(([command, args]) => command === 'sidecar' && args.method === method).map(([, args]) => args.params)
const saves = () => calls('settings.set')
const button = (name: string) => screen.getByRole('button', { name })
const section = (name: string) => screen.getByRole('region', { name })

async function openSettings() {
  fireEvent.click(await screen.findByRole('button', { name: 'Settings' }))
  return screen.findByTestId('settings')
}

const closeSettings = () => fireEvent.click(within(screen.getByTestId('settings')).getByRole('button', { name: 'Done' }))

async function show(name: string) {
  fireEvent.click(within(screen.getByRole('navigation', { name: 'Settings' })).getByRole('button', { name }))
  return section(name)
}

describe('settings', () => {
  it('opens from the gear on the four sections, with Done in the title bar', async () => {
    mockApp()
    render(<StudioApp />)
    await openSettings()
    const nav = within(screen.getByRole('navigation', { name: 'Settings' }))
    expect(nav.getAllByRole('button').map((item) => item.textContent?.trim())).toEqual([
      'Agents and models',
      'Printer and tools',
      'Phone and tablet',
      'Updates and privacy',
    ])
    expect(nav.getByRole('button', { name: 'Agents and models' }).getAttribute('aria-current')).toBe('page')
    const updates = within(await show('Updates and privacy'))
    expect(await updates.findByText('Materialize 3D 0.4.0')).toBeTruthy()
    expect(updates.getByText('You’re up to date')).toBeTruthy()
    fireEvent.click(updates.getByRole('button', { name: 'Check now' }))
    await waitFor(() => expect(invokeMock.mock.calls.filter(([cmd]) => cmd === 'update_check')).toHaveLength(2))
    expect(screen.queryByTestId('start-screen')).toBeNull()
    closeSettings()
    expect(await screen.findByTestId('start-screen')).toBeTruthy()
  }, 20_000)

  it('signs out an account, lets you save an API key and proxy URL, and signs in directly', async () => {
    mockApp()
    render(<StudioApp />)
    await openSettings()
    const claude = within(await screen.findByTestId('settings-claude'))
    expect(await claude.findByText('Signed in')).toBeTruthy()
    fireEvent.click(claude.getByRole('button', { name: 'Sign out' }))
    await waitFor(() => expect(calls('auth.logout')).toEqual([{ provider: 'anthropic' }]))
    expect(await claude.findByRole('button', { name: 'Use a key' })).toBeTruthy()

    fireEvent.click(claude.getByRole('button', { name: 'Use a key' }))
    fireEvent.change(claude.getByLabelText('API key or token'), { target: { value: 'sk-proxy-123' } })
    fireEvent.change(claude.getByLabelText('Proxy URL'), { target: { value: 'https://proxy.example' } })
    fireEvent.click(claude.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(calls('auth.setKey')).toEqual([{ provider: 'anthropic', key: 'sk-proxy-123', baseUrl: 'https://proxy.example' }]))

    const chatgpt = within(screen.getByTestId('settings-chatgpt'))
    fireEvent.click(chatgpt.getByRole('button', { name: 'Sign in' }))
    expect(calls('auth.login')).toEqual([{ provider: 'openai-codex' }])
  }, 10_000)

  it('saves the default model through settings.set, and new projects start with it', async () => {
    mockApp()
    render(<StudioApp />)
    await openSettings()
    const opus = (await screen.findByRole('radio', { name: /Opus 5.5/ })) as HTMLInputElement
    await waitFor(() => expect(opus.checked).toBe(true))
    fireEvent.click(screen.getByRole('radio', { name: /Sonnet 5.5/ }))
    await waitFor(() => expect(saves()).toEqual([{ model: { provider: 'anthropic', modelId: 'claude-sonnet-5-5' } satisfies ModelChoice }]))
    await waitFor(() => expect((screen.getByRole('radio', { name: /Sonnet 5.5/ }) as HTMLInputElement).checked).toBe(true))
    closeSettings()
    expect(await screen.findByTestId('start-screen')).toBeTruthy()
    fireEvent.click(button('New design'))
    fireEvent.click(screen.getByRole('button', { name: 'Build options' }))
    expect(screen.getByRole('button', { name: /Sonnet 5.5/ })).toBeTruthy()
  }, 10_000)

  it('keeps a saved default checked and named after a newer version takes its place in the list', async () => {
    const [opus, ...rest] = models
    mockApp(ready, claudeOnly, null, [{ ...opus!, modelId: 'claude-opus-next', name: 'Opus Next' }, ...rest])
    render(<StudioApp />)
    await openSettings()
    const saved = (await screen.findByRole('radio', { name: /Opus 5.5.*Your current default/ })) as HTMLInputElement
    await waitFor(() => expect(saved.checked).toBe(true))
    fireEvent.click(screen.getByRole('radio', { name: /Opus Next/ }))
    await waitFor(() => expect(saves()).toEqual([{ model: { provider: 'anthropic', modelId: 'claude-opus-next' } satisfies ModelChoice }]))
    await waitFor(() => expect(screen.queryByRole('radio', { name: /Your current default/ })).toBeNull())
  })

  it('turns the helper off through settings.set when ChatGPT is signed in, and shows the real default helper name', async () => {
    mockApp(ready, bothIn)
    render(<StudioApp />)
    await openSettings()
    const astra = (await screen.findByRole('switch', { name: /Start new designs with a helper/ })) as HTMLInputElement
    await waitFor(() => expect(astra.disabled).toBe(false))
    expect(astra.checked).toBe(true)
    expect(screen.getAllByText('GPT 6.3 Astra').length).toBeGreaterThanOrEqual(2)
    fireEvent.click(astra)
    await waitFor(() => expect(saves()).toEqual([{ astra: false }]))
    await waitFor(() => expect(astra.checked).toBe(false))
  })

  it('shows helper off and locked without a ChatGPT sign-in', async () => {
    mockApp()
    render(<StudioApp />)
    await openSettings()
    expect(await screen.findByText('Needs a ChatGPT sign-in.')).toBeTruthy()
    const astra = screen.getByRole('switch', { name: /Start new designs with a helper/ }) as HTMLInputElement
    expect(astra.checked).toBe(false)
    expect(astra.disabled).toBe(true)
  })

  it('reads the sign-ins again when one ends while Settings shows', async () => {
    const store = mockApp()
    render(<StudioApp />)
    await openSettings()
    const chatgpt = within(await screen.findByTestId('settings-chatgpt'))
    expect(await chatgpt.findByText('Not signed in')).toBeTruthy()
    store.logins = bothIn
    await emit({ type: 'login', provider: 'openai-codex', step: 'done' })
    expect(await chatgpt.findByText('Signed in')).toBeTruthy()
    await waitFor(() => expect((screen.getByRole('switch', { name: /Start new designs with a helper/ }) as HTMLInputElement).disabled).toBe(false))
  })

  it("shows a running sign-in's question over Settings", async () => {
    mockApp()
    render(<StudioApp />)
    await openSettings()
    await emit({ type: 'login', provider: 'openai-codex', step: 'ask', kind: 'text', message: 'Paste the code from the browser' })
    expect(await within(screen.getByTestId('settings')).findByTestId('sign-in')).toBeTruthy()
  })

  it('shows a sign-in a waiting turn was refused with as needing login', async () => {
    mockApp(ready, claudeOnly, { kind: 'login', provider: 'anthropic', name: 'Anthropic', fix: 'Sign in to Anthropic. The message picks up where it stopped.' })
    render(<StudioApp />)
    fireEvent.click(await screen.findByRole('button', { name: 'All designs' }))
    fireEvent.click(await within(screen.getByRole('region', { name: 'Designs' })).findByText('Cable clip'))
    expect(await screen.findByTestId('setup-needed')).toBeTruthy()
    await openSettings()
    const claude = within(await screen.findByTestId('settings-claude'))
    expect(await claude.findByText('Needs login')).toBeTruthy()
    expect(claude.getByRole('button', { name: 'Sign in' })).toBeTruthy()
  }, 10_000)

  it('changes printer settings inline, shows slicer and tool versions, and reveals the projects folder', async () => {
    const store = mockApp()
    render(<StudioApp />)
    await openSettings()
    const printerSection = await show('Printer and tools')
    const printerPicker = (await within(printerSection).findByRole('combobox', { name: 'Printer' })) as HTMLSelectElement
    expect(printerPicker.value).toBe('Bambu Lab P2S')
    expect(within(within(printerSection).getByTestId('settings-bambu')).getByText('02.09.02.65')).toBeTruthy()
    expect(within(within(printerSection).getByTestId('settings-uv')).getByText('0.9.2')).toBeTruthy()
    expect(within(within(printerSection).getByTestId('settings-python')).getByText('3.12.1')).toBeTruthy()

    fireEvent.change(printerPicker, { target: { value: 'Bambu Lab A1 mini' } })
    await waitFor(() => expect(store.settings.printer.machine).toBe(A1_MINI.machine))

    const folder = within(printerSection).getByTestId('settings-folder')
    expect(await within(folder).findByText(FOLDER)).toBeTruthy()
    fireEvent.click(within(folder).getByRole('button', { name: 'Reveal in Finder' }))
    expect(revealMock).toHaveBeenCalledWith(FOLDER)
  })

  it('keeps each printer pick on screen while it saves, and a second quick pick builds on the first', async () => {
    const store = mockApp()
    let answer = () => {}
    printerSaved = new Promise((resolve) => { answer = resolve })
    render(<StudioApp />)
    await openSettings()
    const section = within(await show('Printer and tools'))
    const picker = async (name: string) => (await section.findByRole('combobox', { name })) as HTMLSelectElement
    fireEvent.change(await picker('Printer'), { target: { value: 'Bambu Lab A1 mini' } })
    expect((await picker('Printer')).value).toBe('Bambu Lab A1 mini')
    fireEvent.change(await picker('Filament'), { target: { value: A1_MINI.filament } })
    expect((await picker('Printer')).value).toBe('Bambu Lab A1 mini')
    await act(async () => answer())
    await waitFor(() => expect(store.settings.printer).toMatchObject({ machine: A1_MINI.machine, filament: A1_MINI.filament }))
    expect((await picker('Printer')).value).toBe('Bambu Lab A1 mini')
  })

  it('goes back to the saved printer and says why when a pick is refused', async () => {
    const store = mockApp()
    printerSaved = Promise.reject(new Error('Bambu Studio cannot slice for this printer.'))
    // The save reads it later, so it is not an unhandled rejection before then.
    printerSaved.catch(() => {})
    render(<StudioApp />)
    await openSettings()
    const section = within(await show('Printer and tools'))
    fireEvent.change(await section.findByRole('combobox', { name: 'Printer' }), { target: { value: 'Bambu Lab A1 mini' } })
    expect((await screen.findByRole('alert')).textContent).toContain('cannot slice for this printer')
    await waitFor(() => expect(((section.getByRole('combobox', { name: 'Printer' })) as HTMLSelectElement).value).toBe('Bambu Lab P2S'))
    expect(store.settings.printer.machine).toBe(P2S.machine)
  })

  it('moves the appearance with the arrow keys', async () => {
    mockApp()
    render(<StudioApp />)
    await openSettings()
    const section = within(await show('Updates and privacy'))
    const light = section.getByRole('radio', { name: 'Light' })
    fireEvent.keyDown(light, { key: 'ArrowRight' })
    const dark = section.getByRole('radio', { name: 'Dark' })
    expect(dark.getAttribute('aria-checked')).toBe('true')
    expect(document.activeElement).toBe(dark)
    fireEvent.keyDown(dark, { key: 'ArrowLeft' })
    expect(light.getAttribute('aria-checked')).toBe('true')
  })

  it('stops asking for a slicer once Settings found the Bambu Studio installed since launch', async () => {
    let installed = false
    slicerAnswer = () => Promise.resolve(installed ? ready.slicer : { found: 'none' })
    mockApp()
    render(<StudioApp />)
    expect((await screen.findByTestId('setup-needed')).textContent).toContain('No slicer found.')

    installed = true
    await openSettings()
    expect(await within(await show('Printer and tools')).findByText('02.09.02.65')).toBeTruthy()
    closeSettings()
    await screen.findByTestId('start-screen')
    expect(screen.queryByTestId('setup-needed')).toBeNull()
  })

  it('asks for a slicer once Settings found Bambu Studio gone since launch, even when it closed before the answer', async () => {
    mockApp()
    render(<StudioApp />)
    await screen.findByTestId('start-screen')
    let answer = (_: SlicerCheck) => {}
    slicerAnswer = () => new Promise((resolve) => (answer = resolve))
    await openSettings()
    closeSettings()
    await screen.findByTestId('start-screen')
    expect(screen.queryByTestId('setup-needed')).toBeNull()

    await act(async () => answer({ found: 'none' }))
    expect(screen.getByTestId('setup-needed').textContent).toContain('No slicer found.')
  })

  it('shows a missing slicer and missing Python with Fix in setup, and keeps the printer step open when Bambu Studio is missing', async () => {
    mockApp({ toolchain: { uv: '0.9.2', python: null }, slicer: { found: 'none' } })
    render(<StudioApp />)
    await openSettings()
    const sectionEl = await show('Printer and tools')
    const bambu = within(within(sectionEl).getByTestId('settings-bambu'))
    expect(await bambu.findByText('Not found')).toBeTruthy()
    expect(bambu.getByRole('button', { name: 'Fix in setup' })).toBeTruthy()
    const python = within(within(sectionEl).getByTestId('settings-python'))
    expect(python.getByText('Missing')).toBeTruthy()
    expect(python.getByRole('button', { name: 'Fix in setup' })).toBeTruthy()

    const printer = within(within(sectionEl).getByTestId('settings-printer'))
    await act(async () => {
      fireEvent.click(printer.getByRole('button', { name: 'Change' }))
    })
    const step = within(screen.getByRole('region', { name: 'Your printer' }))
    expect(step.getByRole('alert').textContent).toBe('Not installed. Bambu Studio makes the print-ready 3MF.')
    fireEvent.click(step.getAllByRole('button', { name: 'Back' })[0])
    expect(screen.getByRole('region', { name: 'Printer and tools' })).toBeTruthy()
  })

  it('stops calling a phone connected once the phone service gives no answer', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      mockApp()
      render(<StudioApp />)
      await openSettings()
      const section = within(await show('Phone and tablet'))
      expect(await section.findByText('Connected')).toBeTruthy()
      const answers = invokeMock.getMockImplementation()!
      invokeMock.mockImplementation((command: string, args: { method?: string }) =>
        args?.method === 'mobile.devices' ? Promise.reject(new Error('phone service stopped')) : answers(command, args))
      await act(async () => { await vi.advanceTimersByTimeAsync(11_000) })
      expect(section.queryByText('Connected')).toBeNull()
      expect(section.getByText('Test iPad')).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows the pairing code with a live countdown, shows Connected only when true, and Forget unpairs a device', async () => {
    mockApp(ready, claudeOnly, null, models, [tablet, offlinePhone])
    render(<StudioApp />)
    await openSettings()
    const phone = within(await show('Phone and tablet'))
    const qr = (await phone.findByRole('img', { name: 'Pairing code' })) as HTMLImageElement
    expect(qr.getAttribute('src')).toContain('data:image/svg+xml,')
    expect(phone.getByTestId('pair-countdown').textContent).toMatch(/^Expires in 4 min 3[78] s$/)

    const rows = screen.getAllByTestId('settings-device')
    expect(rows).toHaveLength(2)
    expect(within(rows[0]).getByText('Test iPad')).toBeTruthy()
    expect(within(rows[0]).getByText('Paired December 15, 2026')).toBeTruthy()
    expect(within(rows[0]).getByText('Connected')).toBeTruthy()
    expect(within(rows[1]).getByText('Old iPhone')).toBeTruthy()
    expect(within(rows[1]).queryByText('Connected')).toBeNull()

    fireEvent.click(within(rows[0]).getByRole('button', { name: 'Forget' }))
    await waitFor(() => expect(screen.getAllByTestId('settings-device')).toHaveLength(1))
    expect(calls('mobile.forget')).toEqual([{ device: tablet.id }])

    fireEvent.click(within(screen.getByTestId('settings-device')).getByRole('button', { name: 'Forget' }))
    await waitFor(() => expect(screen.queryByTestId('settings-device')).toBeNull())
    expect(await phone.findByText('No phone or tablet is paired.')).toBeTruthy()
  })

  it('shows a device that redeems the code on screen, and takes the spent code away', async () => {
    mockApp()
    render(<StudioApp />)
    await openSettings()
    const phone = within(await show('Phone and tablet'))
    await phone.findByRole('img', { name: 'Pairing code' })
    const iphone = { id: 'device-iphone', name: 'Test iPhone', pairedMs: Date.UTC(2026, 11, 20, 18) }
    await emit({ type: 'paired', device: iphone, devices: [tablet, iphone] })
    expect(await phone.findByText('Test iPhone is paired. Show a new code to pair another device.')).toBeTruthy()
    expect(phone.queryByRole('img', { name: 'Pairing code' })).toBeNull()
    expect(screen.getAllByTestId('settings-device').map((row) => within(row).getByText(/Test/).textContent)).toEqual(['Test iPad', 'Test iPhone'])

    // Forgetting that device takes the message away too.
    fireEvent.click(within(screen.getAllByTestId('settings-device')[1] as HTMLElement).getByRole('button', { name: 'Forget' }))
    await waitFor(() => expect(phone.queryByText('Test iPhone is paired. Show a new code to pair another device.')).toBeNull())
  })

  it('switches Appearance between Light, Dark, and Match the Mac', async () => {
    mockApp()
    render(<StudioApp />)
    await openSettings()
    const updates = within(await show('Updates and privacy'))
    const light = updates.getByRole('radio', { name: 'Light' })
    const dark = updates.getByRole('radio', { name: 'Dark' })
    const match = updates.getByRole('radio', { name: 'Match the Mac' })
    expect(light.getAttribute('aria-checked')).toBe('true')
    fireEvent.click(dark)
    expect(dark.getAttribute('aria-checked')).toBe('true')
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(window.localStorage.getItem('materialize-3d.theme')).toBe('dark')
    fireEvent.click(match)
    expect(match.getAttribute('aria-checked')).toBe('true')
    expect(window.localStorage.getItem('materialize-3d.theme')).toBe('system')
  })

  it('Done returns to the project it was opened from', async () => {
    mockApp()
    render(<StudioApp />)
    fireEvent.click(await screen.findByRole('button', { name: 'All designs' }))
    fireEvent.click(await within(screen.getByRole('region', { name: 'Designs' })).findByText('Cable clip'))
    expect((await screen.findByTestId('project-screen')).getAttribute('data-project-title')).toBe('Cable clip')
    await openSettings()
    fireEvent.click(button('Done'))
    expect((await screen.findByTestId('project-screen')).getAttribute('data-project-title')).toBe('Cable clip')
    expect(screen.queryByTestId('settings')).toBeNull()
  })
})
