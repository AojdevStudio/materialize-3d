// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'

type Listener = (event: { payload: unknown }) => void
const { invokeMock, listeners } = vi.hoisted(() => ({ invokeMock: vi.fn(), listeners: [] as Listener[] }))
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }))
vi.mock('@tauri-apps/api/event', () => ({
  listen: (_: string, listener: Listener) => {
    listeners.push(listener)
    return Promise.resolve(() => {})
  },
}))

import type { AppState, ChatView, ModelOption, Printer, Project } from '../../sidecar/src/protocol'
import type { ProjectFile } from './api'
import { loadModels, savePrinter, saveSettings, show, start, takeProject, useStudio, useStudioEvents } from './store'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  invokeMock.mockReset()
  listeners.length = 0
})

const project: Project = { id: '2026-11-17-clip', conversation: 1, title: 'Clip', createdMs: 0, model: { provider: 'anthropic', modelId: 'claude-opus-5-5' }, helper: null, roles: 0, engine: 'manifold' }
const projects = [project]

function Window() {
  useStudioEvents()
  return null
}

it('drops a chat load that answers after the window opened again', async () => {
  let finishOpen: (view: ChatView) => void = () => {}
  invokeMock.mockImplementation((command: string, { method }: { method?: string } = {}) => {
    if (command === 'sidecar' && method === 'chat.open') return new Promise((resolve) => (finishOpen = resolve))
    if (command === 'sidecar' && method === 'projects.status') return Promise.resolve({})
    return Promise.resolve([])
  })
  const first = render(<Window />)
  act(() => show(project))
  first.unmount()
  render(<Window />)

  await act(async () => finishOpen({ project: project.id, entries: [], running: true, waiting: null, turn: null, work: null, handoffs: [], seq: 2 }))
  expect(useStudio.getState().view).toBeNull()
})

it('takes saves that answer the app state in the order they were made, so a late answer never puts back an older printer', async () => {
  const p2s: Printer = { machine: 'Bambu Lab P2S 0.4 nozzle', process: '0.20mm Standard @BBL P2S', filament: 'Bambu PLA Basic @BBL P2S' }
  const a1: Printer = { machine: 'Bambu Lab A1 mini 0.4 nozzle', process: '0.20mm Standard @BBL A1M', filament: 'Bambu PLA Basic @BBL A1M' }
  const state = (printer: Printer): AppState => ({
    setup: { step: 'ready', done: true },
    settings: { model: { provider: 'anthropic', modelId: 'claude-opus-5-5' }, thinking: 'high', printer, astra: false },
    projects: [],
    drafts: {},
    importBlocked: null,
  })
  let answerSettings: (value: AppState) => void = () => {}
  const methods: string[] = []
  invokeMock.mockImplementation((command: string, { method }: { method?: string } = {}) => {
    if (command === 'sidecar' && method !== undefined) methods.push(method)
    if (command === 'sidecar' && method === 'settings.set') return new Promise((resolve) => (answerSettings = resolve))
    if (command === 'sidecar' && method === 'printer.set') return Promise.resolve(state(a1))
    if (command === 'sidecar' && method === 'projects.status') return Promise.resolve({})
    return Promise.resolve([])
  })
  render(<Window />)

  const settings = saveSettings({ astra: false })
  const printer = savePrinter({ ...a1, plate: 'Textured PEI Plate' })
  await act(async () => {})
  expect(methods).not.toContain('printer.set')
  await act(async () => {
    answerSettings(state(p2s))
    await Promise.all([settings, printer])
  })
  expect(useStudio.getState().settings?.printer).toEqual(a1)
})

it('keeps the newest model list when an older read answers late', async () => {
  const opus: ModelOption = { provider: 'anthropic', modelId: 'claude-opus-5-5', name: 'Opus 5.5', description: '' }
  const answers: ((models: ModelOption[]) => void)[] = []
  invokeMock.mockImplementation((command: string, { method }: { method?: string } = {}) => {
    if (command === 'sidecar' && method === 'models.list') return new Promise((resolve) => answers.push(resolve))
    if (command === 'sidecar' && method === 'projects.status') return Promise.resolve({})
    return Promise.resolve([])
  })
  render(<Window />)
  const reads = answers.length
  act(() => loadModels())
  act(() => loadModels())
  const [older, newer] = answers.slice(reads)

  await act(async () => newer([opus]))
  await act(async () => older([]))
  expect(useStudio.getState().models).toEqual([opus])
})

it('keeps the newest file list when an older list answers late', async () => {
  const lists: ((files: ProjectFile[]) => void)[] = []
  invokeMock.mockImplementation((command: string, { method }: { method?: string } = {}) => {
    if (command === 'studio_files') return new Promise((resolve) => lists.push(resolve))
    if (command === 'sidecar' && method === 'chat.open') return Promise.resolve({ project: project.id, entries: [], running: true, waiting: null, turn: null, work: null, handoffs: [], seq: 2 })
    if (command === 'sidecar' && method === 'projects.status') return Promise.resolve({})
    return Promise.resolve([])
  })
  render(<Window />)
  // Opening the project lists its files, and the turn it finds running lists them again.
  await act(async () => show(project))
  expect(lists).toHaveLength(2)
  const [older, newer] = lists
  const guide = { rel: 'guide.html', size: 10, modifiedMs: 1 }
  const print = { rel: 'print/part.3mf', size: 10, modifiedMs: 2 }

  await act(async () => newer([guide, print]))
  await act(async () => older([guide]))
  expect(useStudio.getState().files).toEqual([guide, print])
})

const saved = (importBlocked: string | null = null): AppState => ({
  setup: { step: 'ready', done: true },
  settings: { model: { provider: 'anthropic', modelId: 'claude-opus-5-5' }, thinking: 'high', printer: { machine: 'Bambu Lab P2S 0.4 nozzle', process: '0.20mm Standard @BBL P2S', filament: 'Bambu PLA Basic @BBL P2S' }, astra: false },
  projects,
  drafts: {},
  importBlocked,
})

/** Answers each `state.get` with `read`, by its number from 1, and counts the reads. */
function readsWith(read: (n: number) => Promise<AppState>) {
  const reads = { count: 0 }
  invokeMock.mockImplementation((command: string, { method }: { method?: string } = {}) => {
    if (command === 'sidecar' && method === 'state.get') return read(++reads.count)
    if (command === 'sidecar' && method === 'projects.status') return Promise.resolve({})
    return Promise.resolve([])
  })
  return reads
}

const pass = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
const engineReady = () => act(async () => listeners.forEach((listener) => listener({ payload: { type: 'ready', version: '0.3.2' } })))

it('reads the saved state again after a pause when the first read fails', async () => {
  vi.useFakeTimers()
  const reads = readsWith((n) => (n === 1 ? Promise.reject('The store was busy.') : Promise.resolve(saved())))
  render(<Window />)
  let taken: AppState | undefined
  void start().then((state) => (taken = state))
  await pass(0)
  expect(useStudio.getState().error).toBe('The store was busy.')
  expect(useStudio.getState().setup).toBeNull()
  await pass(2999)
  expect(reads.count).toBe(1)
  await pass(1)
  expect(reads.count).toBe(2)
  expect(taken).toEqual(saved())
  // Send waits for the saved setup, so the store must hold it once the retry answers.
  expect(useStudio.getState().setup).toEqual(saved().setup)
})

it.each(['answers', 'fails'])('takes only the first answer to the startup reads, so a read that %s after it changes nothing', async (outcome) => {
  vi.useFakeTimers()
  let late = () => {}
  const reads = readsWith((n) =>
    n === 1
      ? new Promise((resolve, reject) => (late = () => (outcome === 'answers' ? resolve(saved('/Users/me/Documents/Materialize 3D')) : reject('The engine stopped.'))))
      : Promise.resolve(saved()),
  )
  render(<Window />)
  let taken: AppState | undefined
  void start().then((state) => (taken = state))
  await engineReady()
  expect(taken).toEqual(saved())

  await act(async () => late())
  await pass(3500)
  expect(useStudio.getState().importBlocked).toBeNull()
  expect(useStudio.getState().error).toBeNull()
  expect(reads.count).toBe(2)
})

it('reads the saved state no more once the window closes, even when a read fails after', async () => {
  vi.useFakeTimers()
  let failFirst = () => {}
  const reads = readsWith(() => new Promise((_, reject) => (failFirst = () => reject('The engine stopped.'))))
  const window = render(<Window />)
  void start()
  window.unmount()
  await act(async () => failFirst())
  await pass(3500)
  expect(reads.count).toBe(1)
})

it('keeps the roles with the higher revision and a project made meanwhile, whatever order the saved list, events, and replies come in', async () => {
  let answerState: (state: AppState) => void = () => {}
  let statusReads = 0
  invokeMock.mockImplementation((command: string, { method }: { method?: string } = {}) => {
    if (command === 'sidecar' && method === 'state.get') return new Promise((resolve) => (answerState = resolve))
    if (command === 'sidecar' && method === 'projects.status') return Promise.resolve({}).finally(() => statusReads++)
    return Promise.resolve([])
  })
  const emit = (event: object) => act(async () => listeners.forEach((listener) => listener({ payload: event })))
  const made: Project = { ...project, id: '2026-11-18-knob', title: 'Knob', createdMs: 1 }
  const sonnet = { provider: 'anthropic' as const, modelId: 'claude-sonnet-5-5' }
  render(<Window />)
  void start()

  // A phone changes the clip's helper and a send makes the knob, both before the saved list answers.
  await emit({ type: 'project', project: { ...project, helper: sonnet, roles: 2 } })
  await act(async () => takeProject(made))
  await act(async () => answerState(saved()))
  expect(useStudio.getState().projects).toEqual([made, { ...project, helper: sonnet, roles: 2 }])

  // An older save's reply never puts back the roles it replaced, and moves nothing.
  const list = useStudio.getState().projects
  const reads = statusReads
  await emit({ type: 'project', project: { ...project, helper: null, roles: 1 } })
  expect(useStudio.getState().projects).toBe(list)
  expect(statusReads).toBe(reads)

  await act(async () => takeProject({ ...project, model: sonnet, roles: 3 }))
  expect(useStudio.getState().projects).toEqual([made, { ...project, model: sonnet, roles: 3 }])
  expect(statusReads).toBe(reads + 1)
})
