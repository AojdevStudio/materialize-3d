// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }))
vi.mock('@tauri-apps/api/event', () => ({ listen: () => Promise.resolve(() => {}) }))

import type { Project, ProjectStatus } from '../../sidecar/src/protocol'
import type { ProjectFile } from './api'
import Start from './Start'

afterEach(() => {
  cleanup()
  invokeMock.mockReset()
})

const project = (id: string): Project => ({ id, conversation: 1, title: id, createdMs: 0, model: { provider: 'anthropic', modelId: 'claude-opus-5-5' }, helper: null, roles: 0, engine: 'manifold' })
const status = (lastMs: number, more: Partial<ProjectStatus> = {}): ProjectStatus => ({ running: false, printed: false, printFiles: 0, parts: 0, lastMs, ...more })
const file = (rel: string): ProjectFile => ({ rel, size: 1, modifiedMs: 1 })
const ignore = () => {}

/** Each project's folder as the app lists it. A function answers a read itself, to hold or fail it. */
let folders: Record<string, ProjectFile[] | (() => Promise<ProjectFile[]>)> = {}

/** The start screen over projects with these statuses, as the sidebar keeps them. `update` gives it new ones. */
function start(statuses: Record<string, ProjectStatus>, onError: (message: string) => void = ignore) {
  invokeMock.mockImplementation((command: string, args: { project: string }) => {
    const folder = folders[args.project]
    if (command !== 'studio_files') return Promise.resolve(undefined)
    return typeof folder === 'function' ? folder() : Promise.resolve(folder)
  })
  const view = (now: Record<string, ProjectStatus>) => (
    <Start projects={Object.keys(now).map(project)} status={now} onDesigns={ignore} onSuggest={ignore} onOpen={ignore} onError={onError} />
  )
  const { rerender } = render(view(statuses))
  const recent = within(screen.getByTestId('start-screen'))
  return { recent, chip: () => [recent.getByRole('heading', { level: 1 }).textContent, recent.getByRole('region', { name: 'Featured design' }).querySelector('p')?.textContent].join(''), update: (now: Record<string, ProjectStatus>) => rerender(view(now)) }
}

describe('Start', () => {
  it.each([
    ['Building', status(1, { running: true, printed: true, printFiles: 1 }), [file('guide.html')]],
    ['Printed', status(1, { printed: true, printFiles: 1 }), [file('guide.html')]],
    ['Ready to print', status(1, { printFiles: 1 }), [file('guide.html')]],
    ['Guide ready', status(1), [file('guide-adapter.html')]],
    ['Draft', status(1), [file('drawing.html'), file('parts/guide.html'), file('refs/guide.html')]],
  ])('says "%s" under a recent project in that state', async (line, partStatus, files) => {
    folders = { part: files }
    const { chip } = start({ part: partStatus })
    await waitFor(() => expect(chip()).toBe(`part${line}`))
  })

  it('leads with the newest project and shows the remaining projects in activity order', async () => {
    folders = { a: [], b: [], c: [], d: [] }
    const { recent } = start({ a: status(1), b: status(4), c: status(3), d: status(2) })
    expect(recent.getByRole('heading', { level: 1 }).textContent).toBe('b')
    const row = within(recent.getByTestId('recent'))
    await waitFor(() => expect(row.getAllByTitle(/./).map(chip => chip.textContent)).toEqual(['cDraft', 'dDraft', 'aDraft']))
  })

  it('reads only the lead and four recent designs from a library of 200', async () => {
    const statuses = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [String(i), status(i)]))
    statuses['1'] = status(1, { running: true })
    statuses['0'] = status(0, { printFiles: 1 })
    folders = Object.fromEntries(Object.keys(statuses).map(id => [id, []]))
    const { recent, update } = start(statuses)
    await waitFor(() => expect(recent.getByRole('heading', { level: 1 }).textContent).toBe('0'))
    expect(invokeMock.mock.calls.map(([, args]) => args.project).sort()).toEqual(['0', '196', '197', '198', '199'])
    update({ ...statuses, '0': status(0, { printed: true, printFiles: 1 }) })
    expect(recent.getByRole('heading', { level: 1 }).textContent).toBe('1')
  })

  it('keeps a line until the folder is read again, so a turn that wrote a guide never reads as a draft', async () => {
    folders = { part: [] }
    const { chip, update } = start({ part: status(1, { running: true }) })
    await waitFor(() => expect(chip()).toBe('partBuilding'))
    let release = () => {}
    folders.part = () => new Promise((resolve) => (release = () => resolve([file('guide.html')])))
    update({ part: status(1) })
    await act(() => Promise.resolve())
    expect(chip()).toBe('partBuilding')
    await act(async () => release())
    await waitFor(() => expect(chip()).toBe('partGuide ready'))
  })

  it('reads the folder again when a turn ends, though the turn wrote nothing newer', async () => {
    folders = { part: [file('guide.html')] }
    const { chip, update } = start({ part: status(1) })
    await waitFor(() => expect(chip()).toBe('partGuide ready'))
    update({ part: status(5, { running: true }) })
    await waitFor(() => expect(chip()).toBe('partBuilding'))
    folders.part = []
    update({ part: status(5) })
    await waitFor(() => expect(chip()).toBe('partDraft'))
  })

  it("shows each project's state though another project's folder could not be read", async () => {
    folders = { a: [file('guide.html')], b: () => Promise.reject(new Error('gone')) }
    const onError = vi.fn()
    const { chip } = start({ a: status(2), b: status(1) }, onError)
    await waitFor(() => expect(chip()).toBe('aGuide ready'))
    expect(onError).toHaveBeenCalledWith('Error: gone')
  })

  it('drops a building line when its turn ends, though the folder read after it fails', async () => {
    folders = { part: [] }
    const { chip, update } = start({ part: status(1, { running: true }) })
    await waitFor(() => expect(chip()).toBe('partBuilding'))
    folders = { part: () => Promise.reject(new Error('gone')) }
    update({ part: status(2, { printFiles: 1 }) })
    await waitFor(() => expect(chip()).toBe('partReady to print'))
  })

  it('shows no line for a draft whose folder read fails, as only the folder tells a guide from a draft', async () => {
    folders = { part: [file('guide.html')] }
    const { chip, update } = start({ part: status(1, { printFiles: 1 }) })
    await waitFor(() => expect(chip()).toBe('partReady to print'))
    folders = { part: () => Promise.reject(new Error('gone')) }
    update({ part: status(2) })
    await waitFor(() => expect(chip()).toBe('part'))
  })

  it('drops a broken preview image instead of leaving a failed img element', async () => {
    folders = { part: [file('render.png')] }
    start({ part: status(1, { printFiles: 1 }) })
    const tile = screen.getByTestId('recent-part')
    await waitFor(() => expect(tile.querySelector('img')).toBeTruthy())
    fireEvent.error(tile.querySelector('img')!)
    expect(tile.querySelector('img')).toBeNull()
    expect(tile.getAttribute('data-empty')).toBe('true')
  })
})
