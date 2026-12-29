// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

const pickFile = vi.hoisted(() => vi.fn<() => Promise<string | null>>())
vi.mock('../lib/fileDialog', () => ({ pickFile }))

const menu: Listener[] = []
const save: Listener[] = []
const replied = vi.fn()
type Listener = (event: { payload: unknown }) => void
const { invokeMock, revealMock, listeners } = vi.hoisted(() => ({ invokeMock: vi.fn(), revealMock: vi.fn(), listeners: [] as Listener[] }))

vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }))
vi.mock('@tauri-apps/api/event', () => ({
  emit: (...args: unknown[]) => replied(...args),
  listen: (name: string, listener: Listener) => {
    if (name === 'update:save') save.push(listener)
    if (name === 'update:check') menu.push(listener)
    if (name === 'sidecar://event') listeners.push(listener)
    return Promise.resolve(() => {})
  },
}))
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: () => Promise.resolve(), revealItemInDir: revealMock }))
vi.mock('@tauri-apps/api/webview', () => ({ getCurrentWebview: () => ({ onDragDropEvent: () => Promise.resolve(() => {}) }) }))

import type { Login, MobilePairing, ModelChoice, ModelOption, PairedDevice, Printer, Project, Settings, Toolchain } from '../../sidecar/src/protocol'
import type { BambuLastUsed, PrinterChoice, SlicerCheck } from './api'
import { version } from '../../package.json'
import { installUpdate, RESUME_PROJECT, useUpdateStore } from '../update/store'
import StudioApp from './StudioApp'

Element.prototype.scrollIntoView = vi.fn()

afterEach(() => {
  cleanup()
  useUpdateStore.setState(useUpdateStore.getInitialState())
  invokeMock.mockReset()
  revealMock.mockReset()
  listeners.length = 0
  menu.length = 0
  save.length = 0
  replied.mockReset()
  pickFile.mockReset()
  window.localStorage.clear()
  slicerAnswer = undefined
  printerSaved = undefined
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
]
const FOLDER = '/Users/someone/Documents/Materialize 3D'
const project: Project = { id: '2026-11-12-clip', conversation: 1, title: 'Cable clip', createdMs: 1, model: { provider: 'anthropic', modelId: 'claude-opus-5-5' }, helper: null, roles: 0, engine: 'manifold' }

const A1_MINI = { machine: 'Bambu Lab A1 mini 0.4 nozzle', process: '0.20mm Standard @BBL A1M', filament: 'Bambu PLA Basic @BBL A1M' }
const printers: PrinterChoice[] = [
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
const ready: Machine = { toolchain: { uv: '0.9.2', python: '3.12.1' }, slicer: { found: 'ready', version: '02.08.02.61' } }

/** When set, each slicer check waits for this answer instead of the machine's. */
let slicerAnswer: (() => Promise<SlicerCheck>) | undefined
/** When set, printer.set answers only once this settles. */
let printerSaved: Promise<void> | undefined

const pairing: MobilePairing = { kind: 'ready', url: 'https://computer.tail0000.ts.net:47380/pair?code=abc', svg: '<svg xmlns="http://www.w3.org/2000/svg"/>', expiresMs: 1 }
const tablet: PairedDevice = { id: 'device-1', name: 'Test iPad', pairedMs: 1 }

function mockApp(machine: Machine = ready, logins: Login[] = claudeOnly, waiting: object | null = null, listed = models) {
  revealMock.mockResolvedValue(undefined)
  const store: { settings: Settings; logins: Login[]; devices: PairedDevice[] } = {
    logins,
    devices: [tablet],
    settings: {
      model: { provider: 'anthropic', modelId: 'claude-opus-5-5' },
      thinking: 'high',
      printer: { machine: 'Bambu Lab P2S 0.4 nozzle', process: '0.20mm Standard @BBL P2S', filament: 'Bambu PETG Basic @BBL P2S', plate: 'Textured PEI Plate' },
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
    'setup.check': () => [],
    'models.list': () => listed,
    'projects.status': () => ({}),
    'app.ping': () => ({ version: '1.2.3' }),
    'chat.open': () => ({ project: project.id, entries: [], running: false, waiting, turn: null, handoffs: [], seq: 0 }),
    'mobile.pair': () => pairing,
    'mobile.devices': () => store.devices,
    'mobile.forget': (params) => {
      store.devices = store.devices.filter((device) => device.id !== params.device)
      return store.devices
    },
  }
  invokeMock.mockImplementation((command: string, args: { method: string; params: Record<string, unknown> }) => {
    if (command === 'studio_slicer') return slicerAnswer?.() ?? Promise.resolve(machine.slicer)
    if (command === 'studio_projects_folder') return Promise.resolve(FOLDER)
    if (command === 'studio_printers') return Promise.resolve(printers)
    if (command === 'bambu_last_used') return Promise.resolve(lastUsedA1Mini)
    if (command === 'update_check') return Promise.resolve({ status: 'upToDate', currentVersion: version })
    if (command === 'studio_files') return Promise.resolve([])
    if (command !== 'sidecar') return Promise.resolve(undefined)
    if (args.method === 'printer.set' && printerSaved) return printerSaved.then(() => answers['printer.set'](args.params))
    return Promise.resolve(answers[args.method]?.(args.params) ?? null)
  })
  return store
}

const saves = () => invokeMock.mock.calls.filter(([command, args]) => command === 'sidecar' && args.method === 'settings.set').map(([, args]) => args.params)
const button = (name: string) => screen.getByRole('button', { name })
const section = (name: string) => screen.getByRole('region', { name })

async function openSettings() {
  fireEvent.click(await screen.findByRole('button', { name: 'Settings' }))
  return screen.findByTestId('settings')
}

const closeSettings = () => fireEvent.click(within(screen.getByTestId('settings')).getByRole('button', { name: 'Close' }))

async function show(name: string) {
  fireEvent.click(within(screen.getByRole('navigation', { name: 'Settings' })).getByRole('button', { name }))
  return section(name)
}

describe('settings', () => {
  it('checks again after four hours and installs directly from Settings', async () => {
    mockApp()
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      render(<StudioApp />)
      await screen.findByText('Engine 1.2.3')
      const real = invokeMock.getMockImplementation()!
      invokeMock.mockImplementation((command, args) => command === 'update_check'
        ? Promise.resolve({ status: 'available', packageId: 1, currentVersion: version, version: '9.9.9' })
        : real(command, args))
      await act(async () => { vi.advanceTimersByTime(4 * 60 * 60 * 1000) })
      expect(screen.getByTestId('update-banner')).toBeTruthy()
      await openSettings()
      await show('Updates')
      fireEvent.click(button('Update now'))
      expect(invokeMock.mock.calls.filter(([cmd]) => cmd === 'update_install')).toEqual([['update_install', { version: '9.9.9', packageId: 1 }]])
    } finally {
      vi.useRealTimers()
    }
  })

  it('checks from Settings and keeps Update by the version after Later', async () => {
    mockApp()
    render(<StudioApp />)
    await openSettings()
    const updates = await show('Updates')
    expect(updates.textContent).toContain(version)
    const real = invokeMock.getMockImplementation()!
    let answer = () => {}
    invokeMock.mockImplementation((command, args) => command === 'update_check'
      ? new Promise((resolve) => (answer = () => resolve({ status: 'available', packageId: 1, currentVersion: version, version: '9.9.9' })))
      : real(command, args))
    fireEvent.click(button('Check for updates'))
    expect(within(updates).getByText(/Checking/)).toBeTruthy()
    await act(async () => answer())
    expect(updates.textContent).toContain('Version 9.9.9 is ready')
    closeSettings()
    fireEvent.click(screen.getByTestId('update-later'))
    expect(screen.queryByTestId('update-banner')).toBeNull()
    expect(invokeMock.mock.calls.some(([cmd]) => cmd === 'update_install')).toBe(false)
    fireEvent.click(button('Update'))
    expect(screen.queryByTestId('settings')).toBeNull()
    fireEvent.click(screen.getByTestId('update-now'))
    expect(invokeMock.mock.calls.filter(([cmd]) => cmd === 'update_install')).toEqual([['update_install', { version: '9.9.9', packageId: 1 }]])
  })

  it('keeps menu-opened Settings on screen through navigation until Close during setup', async () => {
    mockApp()
    const real = invokeMock.getMockImplementation()!
    invokeMock.mockImplementation(async (cmd, args) => {
      const value = await real(cmd, args)
      if (cmd === 'sidecar' && args.method === 'state.get') value.setup = { step: 'welcome', done: false }
      return value
    })
    render(<StudioApp />)
    await screen.findByText('Start setup')
    await act(async () => menu.forEach((listener) => listener({ payload: null })))
    expect(await show('Privacy')).toBeTruthy()
    closeSettings()
    expect(button('Start setup')).toBeTruthy()
  })

  it('waits for an open Attach dialog and saves its selection before allowing restart', async () => {
    mockApp()
    let choose!: (path: string) => void
    pickFile.mockImplementation(() => new Promise((resolve) => { choose = resolve }))
    const real = invokeMock.getMockImplementation()!
    const kept: string[][] = []
    invokeMock.mockImplementation((cmd, args) => {
      if (cmd === 'sidecar' && args.method === 'drafts.set') {
        kept.push(args.params.attachments)
        return Promise.resolve({ rev: 1 })
      }
      return real(cmd, args)
    })
    render(<StudioApp />)
    fireEvent.click(await screen.findByTestId(`recent-${project.id}`))
    await act(async () => { useUpdateStore.setState({ phase: 'installing', waitingFor: 1 }) })
    fireEvent.click(screen.getByTestId('attach'))
    await act(async () => save.forEach((listener) => listener({ payload: 'update:saved:4' })))
    expect(replied).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('attach'))
    expect(pickFile).toHaveBeenCalledTimes(1)
    await act(async () => choose('/tmp/clip.stl'))
    expect(kept).toEqual([['/tmp/clip.stl']])
    expect(replied).toHaveBeenCalledWith('update:saved:4', true)
  })

  it('a suggestion cannot change the start draft after the update saves it', async () => {
    mockApp()
    render(<StudioApp />)
    await screen.findByText('Engine 1.2.3')
    await act(async () => {
      useUpdateStore.setState({ phase: 'installing' })
      save.forEach((listener) => listener({ payload: 'update:saved:2' }))
    })
    expect(replied).toHaveBeenCalledWith('update:saved:2', true)
    fireEvent.click(button('A desk organizer'))
    expect((screen.getByTestId('prompt') as HTMLTextAreaElement).value).toBe('')
  })

  it('a late draft write after an update timeout cannot restore the project on an ordinary launch', async () => {
    mockApp()
    const real = invokeMock.getMockImplementation()!
    let finishWrite!: () => void
    let timeOut!: () => void
    invokeMock.mockImplementation((cmd, args) => {
      if (cmd === 'update_install') return new Promise((_, reject) => { timeOut = () => reject('Your draft could not be saved. The app stayed open.') })
      if (cmd === 'sidecar' && args.method === 'drafts.set') return new Promise((resolve) => { finishWrite = () => resolve({ rev: 1 }) })
      return real(cmd, args)
    })
    render(<StudioApp />)
    fireEvent.click(await screen.findByTestId(`recent-${project.id}`))
    fireEvent.change(screen.getByTestId('prompt'), { target: { value: 'keep this' } })
    await act(async () => {
      useUpdateStore.setState({ available: { status: 'available', packageId: 1, currentVersion: version, version: '9.9.9', notes: null, date: null } })
      void installUpdate()
      save.forEach((listener) => listener({ payload: 'update:saved:3' }))
    })
    expect(invokeMock.mock.calls.some(([cmd, args]) => cmd === 'sidecar' && args.method === 'drafts.set')).toBe(true)
    await act(async () => timeOut())
    await act(async () => finishWrite())
    expect(window.localStorage.getItem(RESUME_PROJECT)).toBeNull()
    expect(replied).not.toHaveBeenCalledWith('update:saved:3', true)
  })

  it('saves the last keystroke before restart and reopens that project once', async () => {
    mockApp()
    let draft = ''
    const real = invokeMock.getMockImplementation()!
    invokeMock.mockImplementation(async (cmd, args) => {
      if (cmd === 'sidecar' && args.method === 'drafts.set') {
        draft = args.params.text
        return { rev: 1 }
      }
      const value = await real(cmd, args)
      if (cmd === 'sidecar' && args.method === 'state.get' && draft) {
        value.drafts[project.id] = { text: draft, attachments: [], rev: 1 }
      }
      return value
    })
    render(<StudioApp />)
    fireEvent.click(await screen.findByTestId(`recent-${project.id}`))
    fireEvent.change(screen.getByTestId('prompt'), { target: { value: 'Make it wider' } })
    await act(async () => {
      useUpdateStore.setState({ phase: 'installing' })
      save.forEach((listener) => listener({ payload: 'update:saved:1' }))
    })
    expect(replied).toHaveBeenCalledWith('update:saved:1', true)
    expect(draft).toBe('Make it wider')
    cleanup()
    useUpdateStore.setState(useUpdateStore.getInitialState())
    render(<StudioApp />)
    expect(await screen.findByDisplayValue('Make it wider')).toBeTruthy()
    expect(screen.queryByTestId('start-screen')).toBeNull()
    cleanup()
    render(<StudioApp />)
    await screen.findByText('Engine 1.2.3')
    expect(screen.getByTestId('start-screen')).toBeTruthy()
  })

  it('the Mac menu opens Updates, checks again, and offers a plain retry on failure', async () => {
    mockApp()
    render(<StudioApp />)
    await screen.findByText('Engine 1.2.3')
    const real = invokeMock.getMockImplementation()!
    let offline = true
    invokeMock.mockImplementation((command, args) => command === 'update_check' && offline
      ? Promise.reject('error sending request for url (https://example.invalid)')
      : real(command, args))
    await act(async () => menu.forEach((listener) => listener({ payload: null })))
    expect(section('Updates').textContent).toContain('Could not check for updates')
    expect(section('Updates').textContent).not.toContain('example.invalid')
    offline = false
    fireEvent.click(button('Try again'))
    expect(await screen.findByText("You're up to date")).toBeTruthy()
  })

  it('opens from the gear on the seven sections, without Agent tools', async () => {
    mockApp()
    render(<StudioApp />)
    await openSettings()
    const nav = within(screen.getByRole('navigation', { name: 'Settings' }))
    expect(nav.getAllByRole('button').map((item) => item.textContent?.trim())).toEqual(['Agents and models', 'Slicer and printer', 'Build tools', 'Projects folder', 'Phone and tablet', 'Privacy', 'Updates'])
    expect(nav.getByRole('button', { name: 'Agents and models' }).getAttribute('aria-current')).toBe('page')
    expect(screen.queryByText(/Agent tools/)).toBeNull()
    expect(screen.queryByTestId('start-screen')).toBeNull()
  }, 20_000)

  it('shows each sign-in, and a missing one is fixed in setup, which Back leaves for Settings', async () => {
    mockApp()
    render(<StudioApp />)
    await openSettings()
    const claude = within(await screen.findByTestId('settings-claude'))
    expect(await claude.findByText('Ready')).toBeTruthy()
    expect(claude.queryByRole('button')).toBeNull()
    const chatgpt = within(screen.getByTestId('settings-chatgpt'))
    expect(await chatgpt.findByText('Needs login')).toBeTruthy()
    fireEvent.click(chatgpt.getByRole('button', { name: 'Fix in setup' }))
    expect(await screen.findByRole('heading', { name: 'Your Mac is ready' })).toBeTruthy()
    fireEvent.click(button('Back'))
    expect(await screen.findByTestId('settings')).toBeTruthy()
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
    fireEvent.click(button('Close'))
    expect(await screen.findByTestId('start-screen')).toBeTruthy()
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

  it('turns Astra off through settings.set when ChatGPT is signed in', async () => {
    mockApp(ready, bothIn)
    render(<StudioApp />)
    await openSettings()
    const astra = (await screen.findByRole('switch', { name: /Astra/ })) as HTMLInputElement
    await waitFor(() => expect(astra.disabled).toBe(false))
    expect(astra.checked).toBe(true)
    fireEvent.click(astra)
    await waitFor(() => expect(saves()).toEqual([{ astra: false }]))
    await waitFor(() => expect(astra.checked).toBe(false))
  })

  it('shows Astra off and locked without a ChatGPT sign-in', async () => {
    mockApp()
    render(<StudioApp />)
    await openSettings()
    expect(await screen.findByText('Needs a ChatGPT sign-in.')).toBeTruthy()
    const astra = screen.getByRole('switch', { name: /Astra/ }) as HTMLInputElement
    expect(astra.checked).toBe(false)
    expect(astra.disabled).toBe(true)
  })

  it('reads the sign-ins again when one ends while Settings shows', async () => {
    const store = mockApp()
    render(<StudioApp />)
    await openSettings()
    const chatgpt = within(await screen.findByTestId('settings-chatgpt'))
    expect(await chatgpt.findByText('Needs login')).toBeTruthy()
    store.logins = bothIn
    await emit({ type: 'login', provider: 'openai-codex', step: 'done' })
    expect(await chatgpt.findByText('Ready')).toBeTruthy()
    await waitFor(() => expect((screen.getByRole('switch', { name: /Astra/ }) as HTMLInputElement).disabled).toBe(false))
  })

  it('shows a running sign-in\'s question over Settings', async () => {
    mockApp()
    render(<StudioApp />)
    await openSettings()
    await emit({ type: 'login', provider: 'openai-codex', step: 'ask', kind: 'text', message: 'Paste the code from the browser' })
    expect(await within(screen.getByTestId('settings')).findByTestId('sign-in')).toBeTruthy()
  })

  it('shows a sign-in a waiting turn was refused with as needing login', async () => {
    mockApp(ready, claudeOnly, { kind: 'login', provider: 'anthropic', name: 'Anthropic', fix: 'Sign in to Anthropic. The message picks up where it stopped.' })
    render(<StudioApp />)
    fireEvent.click(await within(screen.getByRole('navigation', { name: 'Projects' })).findByText('Cable clip'))
    expect(await screen.findByTestId('setup-needed')).toBeTruthy()
    await openSettings()
    const claude = within(await screen.findByTestId('settings-claude'))
    expect(await claude.findByText('Needs login')).toBeTruthy()
    expect(claude.getByRole('button', { name: 'Fix in setup' })).toBeTruthy()
  }, 10_000)

  it('shows Bambu Studio and the chosen printer, and Change opens setup, which Back leaves for Slicer and printer', async () => {
    mockApp()
    render(<StudioApp />)
    await openSettings()
    const slicer = await show('Slicer and printer')
    expect(await within(slicer).findByText('Version 02.08.02.61.')).toBeTruthy()
    const printer = within(await within(slicer).findByTestId('settings-printer'))
    expect(await printer.findByText('Bambu Lab P2S 0.4 nozzle')).toBeTruthy()
    expect(printer.getByText('Bambu PETG Basic @BBL P2S, 0.20mm Standard @BBL P2S, Textured PEI Plate')).toBeTruthy()
    fireEvent.click(printer.getByRole('button', { name: 'Change' }))
    expect(await screen.findByRole('heading', { name: 'Is this your printer?' })).toBeTruthy()
    fireEvent.click(within(screen.getByTestId('setup')).getAllByRole('button', { name: 'Back' })[0])
    expect(await screen.findByRole('region', { name: 'Slicer and printer' })).toBeTruthy()
  })

  it('stops asking for a slicer once Settings found the Bambu Studio installed since launch', async () => {
    let installed = false
    slicerAnswer = () => Promise.resolve(installed ? ready.slicer : { found: 'none' })
    mockApp()
    render(<StudioApp />)
    expect((await screen.findByTestId('setup-needed')).textContent).toContain('No slicer found.')

    installed = true
    await openSettings()
    expect(await within(await show('Slicer and printer')).findByText('Version 02.08.02.61.')).toBeTruthy()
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

  it('keeps the printer step open when Bambu Studio is not found', async () => {
    mockApp({ ...ready, slicer: { found: 'none' } })
    render(<StudioApp />)
    await openSettings()
    const slicer = await show('Slicer and printer')
    const printer = within(await within(slicer).findByTestId('settings-printer'))
    await act(async () => {
      fireEvent.click(printer.getByRole('button', { name: 'Change' }))
    })
    const step = within(screen.getByRole('region', { name: 'Your printer' }))
    expect(step.getByRole('alert').textContent).toBe('Not installed. Bambu Studio makes the print-ready 3MF.')
    fireEvent.click(step.getByRole('button', { name: 'Back' }))
    expect(screen.getByRole('region', { name: 'Slicer and printer' })).toBeTruthy()
  })

  it('a slicer check the printer step left by Back does not close the setup step opened after it', async () => {
    mockApp()
    render(<StudioApp />)
    await openSettings()
    const slicer = await show('Slicer and printer')
    await within(slicer).findByText('Version 02.08.02.61.')
    let answer = (_: SlicerCheck) => {}
    slicerAnswer = () => new Promise((resolve) => (answer = resolve))
    fireEvent.click(within(await within(slicer).findByTestId('settings-printer')).getByRole('button', { name: 'Change' }))
    await screen.findByRole('region', { name: 'Your printer' })
    const late = answer
    fireEvent.click(within(screen.getByTestId('setup')).getAllByRole('button', { name: 'Back' })[0])
    fireEvent.click(await within(await show('Agents and models')).findByRole('button', { name: 'Fix in setup' }))
    await screen.findByRole('region', { name: 'Check your Mac' })
    await act(async () => late({ found: 'none' }))
    expect(screen.getByRole('region', { name: 'Check your Mac' })).toBeTruthy()
  })

  it.each(['Close', 'Check for Updates'])('a late printer save cannot undo %s', async (action) => {
    const store = mockApp()
    render(<StudioApp />)
    await openSettings()
    const slicer = await show('Slicer and printer')
    let land = () => {}
    printerSaved = new Promise((resolve) => (land = resolve))
    fireEvent.click(within(await within(slicer).findByTestId('settings-printer')).getByRole('button', { name: 'Change' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Looks right' }))
    if (action === 'Close') {
      fireEvent.click(within(screen.getByTestId('setup')).getAllByRole('button', { name: 'Back' })[0])
      closeSettings()
    } else {
      await act(async () => menu.forEach((listener) => listener({ payload: null })))
    }
    await act(async () => land())
    expect(store.settings.printer.machine).toBe(A1_MINI.machine)
    if (action === 'Close') expect(screen.getByTestId('start-screen')).toBeTruthy()
    else expect(section('Updates')).toBeTruthy()
  })

  it('a printer save the step left by Back does not close the setup step opened after it', async () => {
    const store = mockApp()
    render(<StudioApp />)
    await openSettings()
    const slicer = await show('Slicer and printer')
    let land = () => {}
    printerSaved = new Promise((resolve) => (land = resolve))
    fireEvent.click(within(await within(slicer).findByTestId('settings-printer')).getByRole('button', { name: 'Change' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Looks right' }))
    fireEvent.click(within(screen.getByTestId('setup')).getAllByRole('button', { name: 'Back' })[0])
    fireEvent.click(await within(await show('Agents and models')).findByRole('button', { name: 'Fix in setup' }))
    await screen.findByRole('region', { name: 'Check your Mac' })
    await act(async () => land())
    expect(screen.getByRole('region', { name: 'Check your Mac' })).toBeTruthy()
    expect(store.settings.printer.machine).toBe(A1_MINI.machine)
  }, 10_000)

  it('saves a new printer through setup\'s printer step, and Settings and the sidebar show it', async () => {
    const store = mockApp()
    render(<StudioApp />)
    expect(await screen.findByTestId('printer')).toBeTruthy()
    await openSettings()
    const slicer = await show('Slicer and printer')
    fireEvent.click(within(await within(slicer).findByTestId('settings-printer')).getByRole('button', { name: 'Change' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Looks right' }))
    const row = within(await screen.findByTestId('settings-printer'))
    expect(await row.findByText(A1_MINI.machine)).toBeTruthy()
    expect(store.settings.printer.machine).toBe(A1_MINI.machine)
    fireEvent.click(button('Close'))
    expect((await screen.findByTestId('printer')).getAttribute('title')).toBe(A1_MINI.machine)
  })

  it('shows a missing slicer with its fix in setup', async () => {
    mockApp({ ...ready, slicer: { found: 'none' } })
    render(<StudioApp />)
    await openSettings()
    const bambu = within(await within(await show('Slicer and printer')).findByTestId('settings-bambu'))
    expect(await bambu.findByText('Not found')).toBeTruthy()
    expect(bambu.getByRole('button', { name: 'Fix in setup' })).toBeTruthy()
  })

  it('shows uv and Python with their state', async () => {
    mockApp({ ...ready, toolchain: { uv: '0.9.2', python: null } })
    render(<StudioApp />)
    await openSettings()
    const tools = await show('Build tools')
    expect(await within(within(tools).getByTestId('settings-uv')).findByText('Ready')).toBeTruthy()
    const python = within(within(tools).getByTestId('settings-python'))
    expect(python.getByText('Missing')).toBeTruthy()
    expect(python.getByRole('button', { name: 'Fix in setup' })).toBeTruthy()
  })

  it('shows where projects live, and Reveal shows that folder', async () => {
    mockApp()
    render(<StudioApp />)
    await openSettings()
    const folder = await show('Projects folder')
    expect(await within(folder).findByText(FOLDER)).toBeTruthy()
    fireEvent.click(within(folder).getByRole('button', { name: 'Reveal' }))
    expect(revealMock).toHaveBeenCalledWith(FOLDER)
  })

  it('shows the pairing code as a QR image, and Forget unpairs a device through mobile.forget', async () => {
    mockApp()
    render(<StudioApp />)
    await openSettings()
    const phone = within(await show('Phone and tablet'))
    const qr = (await phone.findByRole('img', { name: 'Pairing code' })) as HTMLImageElement
    expect(qr.getAttribute('src')).toBe(`data:image/svg+xml,${encodeURIComponent(pairing.svg)}`)
    const row = within(await screen.findByTestId('settings-device'))
    expect(row.getByText('Test iPad')).toBeTruthy()
    fireEvent.click(row.getByRole('button', { name: 'Forget' }))
    await waitFor(() => expect(screen.queryByTestId('settings-device')).toBeNull())
    const forgets = invokeMock.mock.calls.filter(([command, args]) => command === 'sidecar' && args.method === 'mobile.forget').map(([, args]) => args.params)
    expect(forgets).toEqual([{ device: tablet.id }])
    expect(await phone.findByText('No phone or tablet is paired.')).toBeTruthy()
  })

  it('shows a device that redeems the code on screen, and takes the spent code away', async () => {
    mockApp()
    render(<StudioApp />)
    await openSettings()
    const phone = within(await show('Phone and tablet'))
    await phone.findByRole('img', { name: 'Pairing code' })
    const iphone = { id: 'device-iphone', name: 'Test iPhone', pairedMs: 1_700_000_000_000 }
    await emit({ type: 'paired', device: iphone, devices: [tablet, iphone] })
    expect(await phone.findByText('Test iPhone is paired. Show a new code to pair another device.')).toBeTruthy()
    expect(phone.queryByRole('img', { name: 'Pairing code' })).toBeNull()
    expect(screen.getAllByTestId('settings-device').map((row) => within(row).getByText(/Test/).textContent)).toEqual(['Test iPad', 'Test iPhone'])

    // Forgetting that device takes the message away too.
    fireEvent.click(within(screen.getAllByTestId('settings-device')[1] as HTMLElement).getByRole('button', { name: 'Forget' }))
    await waitFor(() => expect(phone.queryByText('Test iPhone is paired. Show a new code to pair another device.')).toBeNull())
  })

  it('Close returns to the project it was opened from', async () => {
    mockApp()
    render(<StudioApp />)
    fireEvent.click(await within(screen.getByRole('navigation', { name: 'Projects' })).findByText('Cable clip'))
    expect(await screen.findByPlaceholderText('Reply, paste a link, or attach a file')).toBeTruthy()
    await openSettings()
    fireEvent.click(button('Close'))
    expect(await screen.findByPlaceholderText('Reply, paste a link, or attach a file')).toBeTruthy()
    expect(screen.queryByTestId('settings')).toBeNull()
  })
})
