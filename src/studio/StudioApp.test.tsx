// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

vi.mock('@tauri-apps/api/core', async () => (await import('./sidecarMock')).tauriCore())
vi.mock('@tauri-apps/api/event', async () => (await import('./sidecarMock')).tauriEvent())
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: () => Promise.resolve() }))
vi.mock('@tauri-apps/api/webview', async () => (await import('./sidecarMock')).tauriWebview())

import type { AppState, ChatView, Project } from '../../sidecar/src/protocol'
import type { ProjectFile } from './api'
import { draftRevs, emit, held, invokeMock, listeners, LOST, made, mockSidecar, models, projectA, projectB, resetSidecar, settings, sidecarCalls, view } from './sidecarMock'
import StudioApp from './StudioApp'
import { useTheme } from './theme'
import mark from '../assets/brand/mark-small-32.svg'

// jsdom has no layout, so the chat's scroll to its newest line is a no-op here, and no object URLs for previews.
Element.prototype.scrollIntoView = vi.fn()
URL.createObjectURL = vi.fn(() => 'blob:preview')
URL.revokeObjectURL = vi.fn()

function reset() {
  cleanup()
  vi.useRealTimers()
  resetSidecar()
  window.localStorage.clear()
  useTheme.setState({ theme: 'light' })
}

afterEach(reset)

/** The sidebar's project list. The start screen's recent chips name the same projects. */
const projectList = () => {
  if (!screen.queryByRole('navigation', { name: 'Projects' })) fireEvent.click(screen.getByRole('button', { name: 'Search designs' }))
  return within(screen.getByRole('navigation', { name: 'Projects' }))
}
function showBuildOptions() {
  const options = screen.queryByRole('button', { name: 'Build options', expanded: false })
  if (options) fireEvent.click(options)
}
const openRow = () => projectList().findByRole('button', { current: true })
const openTitle = () => projectList().getByRole('button', { current: true }).getAttribute('title')
const prompt = () => screen.getByTestId('prompt') as HTMLTextAreaElement
const type = (text: string) => fireEvent.change(prompt(), { target: { value: text } })
const drop = (paths: string[]) => act(async () => listeners.drop.forEach((listener) => listener({ payload: { type: 'drop', paths } })))
const pause = (ms: number) => act(() => new Promise((resolve) => setTimeout(resolve, ms)))

const sends = () => sidecarCalls('chat.send')
const saves = (key?: string) => sidecarCalls('drafts.set').filter((save) => key === undefined || save.key === key)
const last = <T,>(items: T[]) => items[items.length - 1]

// The first pass through the app in a fresh test worker compiles React's, jsdom's, and the chat's code, about as much
// CPU as the first test itself, and a loaded host stretches it past that test's 5 s (#384). So the file walks the first
// test's path once here, while Vitest collects it, where no timeout runs: a send from the start screen, the chat's
// reply, the guide preview, and the files list.
mockSidecar({
  'chat.open': (params) => Promise.resolve(view(String(params.project), {
    entries: [{ id: 1, kind: 'assistant', model: settings.model, text: 'The clip is ready.', calls: [] }],
  })),
}, [projectA, projectB], {}, { [made.id]: [{ rel: 'guide.html', size: 334, modifiedMs: 1 }] })
render(<StudioApp />)
await projectList().findByText('Project B')
type(made.title)
await waitFor(() => expect(screen.getByTestId('send').hasAttribute('disabled')).toBe(false))
fireEvent.click(screen.getByTestId('send'))
await screen.findByTestId('html-preview')
fireEvent.click(screen.getByTestId('files-tab'))
reset()

describe('StudioApp', () => {
  const printFiles = [
    { rel: 'print/old.3mf', size: 200, modifiedMs: 1, print: { printer: 'P2S', filaments: [] } },
    { rel: 'print/new.3mf', size: 400, modifiedMs: 2, print: { printSeconds: 1710, filaments: [] } },
  ]

  async function previewOlderPrint(running: boolean) {
    mockSidecar({ 'chat.open': () => Promise.resolve(view(projectA.id, { running })) },
      [projectA], {}, { [projectA.id]: printFiles })
    render(<StudioApp />)
    fireEvent.click(await screen.findByTestId(`recent-${projectA.id}`))
    fireEvent.click(await screen.findByTestId('files-tab'))
    fireEvent.click(await screen.findByText('print/old.3mf'))
    expect(screen.getByTestId('model-tab').title).toBe('print/old.3mf')
    return within(screen.getByTestId('print-files'))
  }

  it('opens and reveals the previewed print file while a build runs', async () => {
    const bar = await previewOlderPrint(true)
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy()
    fireEvent.click(bar.getByText('Open in Bambu Studio'))
    fireEvent.click(bar.getByText('Show in folder'))
    for (const command of ['studio_open_in_bambu', 'studio_reveal']) {
      expect(invokeMock).toHaveBeenCalledWith(command, { project: projectA.id, rel: 'print/old.3mf' })
    }
  })

  it('explains slicing when the previewed file has settings but no slice estimate', async () => {
    const guide = await previewOlderPrint(false)
    expect(guide.getByText('Slice plate if needed')).toBeTruthy()
    expect(guide.queryByText('2 print files ready')).toBeNull()
    const preview = within(screen.getByRole('region', { name: 'Preview and files' }))
    expect(preview.queryByText('Ready to print')).toBeNull()
    expect(preview.getByText('Model ready')).toBeTruthy()
    expect(guide.getByText('P2S')).toBeTruthy()
    expect(guide.queryByText('29 min')).toBeNull()
  })

  it('uses the previewed print file for settings, opening and revealing, and marks only the project printed', async () => {
    const file = { rel: 'print/clip.3mf', size: 200, modifiedMs: 2, print: {
      printer: 'P2S', printSeconds: 1710, filamentGrams: 3.61, layerHeightMm: 0.2, filaments: ['PETG Basic'],
    } }
    let printed = false
    mockSidecar({
      'projects.status': async () => ({ [projectA.id]: { running: false, printed, printFiles: 2, lastMs: 1 } }),
      'projects.markPrinted': async () => { printed = true },
    }, [projectA], {}, { [projectA.id]: [
      { rel: 'part.stl', size: 84, modifiedMs: 1 }, file, { rel: 'print/new.3mf', size: 400, modifiedMs: 3 },
    ] })
    render(<StudioApp />)
    fireEvent.click(await screen.findByTestId(`recent-${projectA.id}`))
    fireEvent.click(await screen.findByRole('button', { name: 'Preview print file' }))
    expect(await screen.findByText('Look at the plate')).toBeTruthy()
    expect(screen.queryByText('29 min')).toBeNull()
    expect(screen.queryByText('Printer')).toBeNull()
    fireEvent.click(screen.getByTestId('files-tab'))
    fireEvent.click(await screen.findByText(file.rel))
    const panel = within(screen.getByTestId('print-files'))
    for (const fact of ['29 min', '3.6 g', 'P2S', 'PETG Basic', '0.20 mm']) expect(panel.getByText(fact)).toBeTruthy()
    expect(prompt().placeholder).toBe('Change something first?')
    fireEvent.click(panel.getByText('Open in Bambu Studio'))
    fireEvent.click(panel.getByText('Show in folder'))
    for (const command of ['studio_open_in_bambu', 'studio_reveal']) {
      expect(invokeMock).toHaveBeenCalledWith(command, { project: projectA.id, rel: file.rel })
    }
    expect(sidecarCalls('projects.markPrinted')).toHaveLength(0)
    fireEvent.click(panel.getByText('Mark as printed'))
    await waitFor(() => expect(panel.queryByText('Mark as printed')).toBeNull())
    const preview = within(screen.getByRole('region', { name: 'Preview and files' }))
    expect(preview.getByText('Printed').getAttribute('data-state')).toBe('printed')
    expect(sidecarCalls('projects.markPrinted')).toEqual([{ project: projectA.id }])
    expect(sends()).toHaveLength(0)
  })

  describe('Make the print file', () => {
    const part = { rel: 'clip.stl', size: 84, modifiedMs: 1 }
    const action = () => screen.queryByRole('button', { name: 'Make the print file' })
    const open = async () => {
      render(<StudioApp />)
      fireEvent.click(await screen.findByTestId(`recent-${projectA.id}`))
      return screen.findByRole('button', { name: 'Make the print file' })
    }

    it('sends one request through the open chat and leaves the next draft alone', async () => {
      const send = held()
      mockSidecar({ 'chat.send': send.call }, [projectA], {}, { [projectA.id]: [part] })
      const button = await open()
      fireEvent.click(button)
      expect(action()).toBeNull()
      await waitFor(() => expect(sends()).toEqual([{ key: projectA.id, rev: draftRevs, pair: {} }]))
      expect(saves()).toEqual([{ key: projectA.id, text: 'Make the print file.', attachments: [] }])
      type('Keep the slot')
      await send.release()
      expect(prompt().value).toBe('Keep the slot')
      type('')
      expect(action()).toBeNull()
      expect(sends()).toHaveLength(1)
    })

    it('leaves a failed request in the composer for a manual retry', async () => {
      mockSidecar({ 'chat.send': () => Promise.reject(new Error('Send failed')) }, [projectA], {}, { [projectA.id]: [part] })
      fireEvent.click(await open())
      await screen.findByText('Error: Send failed')
      expect(prompt().value).toBe('Make the print file.')
      expect(action()).toBeNull()
      expect(sends()).toHaveLength(1)
    })

    it('never takes over text, pending pictures or attachments', async () => {
      const picture = held()
      mockSidecar({ 'drafts.picture': (params) => picture.call(params, async () => 'shot.png') }, [projectA], {}, { [projectA.id]: [part] })
      await open()
      type('Adjust the width')
      expect(action()).toBeNull()
      type('')
      expect(action()).toBeTruthy()
      fireEvent.paste(prompt(), { clipboardData: { files: [new File(['png'], 'shot.png', { type: 'image/png' })] } })
      await waitFor(() => expect(sidecarCalls('drafts.picture')).toHaveLength(1))
      expect(action()).toBeNull()
      await picture.release()
      expect(action()).toBeNull()
      expect(sends()).toHaveLength(0)
    })

    it('offers a print file again after a pasted picture goes out and the build finishes', async () => {
      mockSidecar({ 'drafts.picture': async () => 'shot.png' }, [projectA], {}, { [projectA.id]: [part] })
      await open()
      fireEvent.paste(prompt(), { clipboardData: { files: [new File(['png'], 'shot.png', { type: 'image/png' })] } })
      await screen.findByTestId('attachments')
      fireEvent.click(screen.getByTestId('send'))
      await waitFor(() => expect(sends()).toHaveLength(1))
      await emit({ type: 'chat', ...view(projectA.id, { running: true, seq: 2 }) })
      expect(action()).toBeNull()
      await emit({ type: 'chat', ...view(projectA.id, { seq: 3 }) })
      await waitFor(() => expect(action()).toBeTruthy())
      expect(sends()).toHaveLength(1)
    })

    it('offers a print file again after a paste fails', async () => {
      mockSidecar({ 'drafts.picture': async () => { throw new Error('No space') } }, [projectA], {}, { [projectA.id]: [part] })
      await open()
      fireEvent.paste(prompt(), { clipboardData: { files: [new File(['png'], 'shot.png', { type: 'image/png' })] } })
      await screen.findByText('Error: No space')
      expect(action()).toBeTruthy()
      expect(sends()).toHaveLength(0)
    })

    it('waits for the file list after the build and stays hidden when it made a 3MF', async () => {
      mockSidecar({}, [projectA], {}, { [projectA.id]: [part] })
      await open()
      const invoke = invokeMock.getMockImplementation()!
      const reads: ((files: ProjectFile[]) => void)[] = []
      invokeMock.mockImplementation((command: string, args: unknown) =>
        command === 'studio_files' ? new Promise(resolve => reads.push(resolve)) : invoke(command, args),
      )
      await emit({ type: 'chat', ...view(projectA.id, { running: true, seq: 2 }) })
      expect(action()).toBeNull()
      await emit({ type: 'chat', ...view(projectA.id, { seq: 3 }) })
      expect(action()).toBeNull()
      await act(async () => reads[0]([part]))
      expect(action()).toBeNull()
      await act(async () => reads[1]([part, { rel: 'clip.3mf', size: 500, modifiedMs: 2 }]))
      expect(await screen.findByTestId('print-files')).toBeTruthy()
      expect(action()).toBeNull()
    })
  })

  it.each(['send', 'sidebar'])('keeps files, the opened guide, view, draft, and chat when reopening the project from %s', async (source) => {
    const title = source === 'send' ? 'A clip' : projectA.title
    const id = source === 'send' ? '2026-11-06-a-clip' : projectA.id
    mockSidecar({
      'chat.open': (params) => Promise.resolve(view(String(params.project), {
        entries: [{ id: 1, kind: 'assistant', model: settings.model, text: 'The clip is ready.', calls: [] }],
      })),
    }, [projectA, projectB], {}, { [id]: [
      { rel: 'guide.html', size: 334, modifiedMs: 1 },
      { rel: 'guide-v2.html', size: 100, modifiedMs: 2 },
    ] })
    render(<StudioApp />)
    const sidebar = projectList()
    await sidebar.findByText('Project B')
    if (source === 'send') {
      type(title)
      await waitFor(() => expect(screen.getByTestId('send').hasAttribute('disabled')).toBe(false))
      fireEvent.click(screen.getByTestId('send'))
    } else {
      fireEvent.click(sidebar.getByText(title))
    }
    expect((await screen.findByTestId('html-preview')).getAttribute('src')).toContain('/guide-v2.html?')
    fireEvent.click(screen.getByTestId('files-tab'))
    fireEvent.click(within(screen.getByTestId('files-list')).getByText('guide.html'))
    type('Make it blue')

    fireEvent.click(sidebar.getByText(title))
    expect(screen.getByTestId('guide-tab').getAttribute('aria-selected')).toBe('true')
    expect(screen.getByTestId('html-preview').getAttribute('src')).toContain('/guide.html?')
    expect(prompt().value).toBe('Make it blue')
    expect(screen.getByText('The clip is ready.')).toBeTruthy()
    fireEvent.click(screen.getByTestId('files-tab'))
    fireEvent.click(sidebar.getByText(title))
    expect(screen.getByTestId('files-tab').getAttribute('aria-selected')).toBe('true')
    expect(screen.getByTestId('files-list').textContent).toContain('guide.html')

    fireEvent.click(sidebar.getByText('Project B'))
    await waitFor(() => expect(openTitle()).toBe('Project B'))
    fireEvent.click(sidebar.getByText(title))
    expect((await screen.findByTestId('html-preview')).getAttribute('src')).toContain('/guide-v2.html?')
    expect(prompt().value).toBe('Make it blue')
    fireEvent.click(screen.getByTestId('files-tab'))
    expect(screen.getByTestId('files-list').textContent).toContain('guide.html')
  }, 20_000)

  it('retries a failed chat load when reopening the same project without losing files or the guide', async () => {
    let opens = 0
    mockSidecar({
      'chat.open': (params) => ++opens === 1
        ? Promise.reject('The chat could not be loaded.')
        : Promise.resolve(view(String(params.project), {
          entries: [{ id: 1, kind: 'assistant', model: settings.model, text: 'The clip is ready.', calls: [] }],
        })),
    }, [projectB], {}, { [projectB.id]: [{ rel: 'guide.html', size: 334, modifiedMs: 1 }] })
    render(<StudioApp />)
    const sidebar = projectList()
    fireEvent.click(await sidebar.findByText('Project B'))
    expect((await screen.findByRole('alert')).textContent).toContain('The chat could not be loaded.')
    expect((await screen.findByTestId('html-preview')).getAttribute('src')).toContain('/guide.html?')
    fireEvent.click(screen.getByTestId('files-tab'))
    expect(screen.getByTestId('files-list').textContent).toContain('guide.html')

    fireEvent.click(sidebar.getByText('Project B'))
    expect(await screen.findByText('The clip is ready.')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByTestId('files-tab').getAttribute('aria-selected')).toBe('true')
    expect(screen.getByTestId('files-list').textContent).toContain('guide.html')
    fireEvent.click(screen.getByRole('tab', { name: 'Guide' }))
    expect(screen.getByTestId('html-preview').getAttribute('src')).toContain('/guide.html?')
  }, 10_000)

  it.each([
    ['guide', 'Guide', ['guide.html', 'part.stl', 'drawing.html']],
    ['model', 'Model', ['part.stl', 'drawing.html']],
    ['drawing', 'Drawing', ['drawing.html', 'params.json']],
    ['files', 'Files 2', ['params.json', 'notes.html']],
  ])('opens a project on the %s view when that is the first view with something to show', async (_, label, rels) => {
    mockSidecar({}, [projectB], {}, { [projectB.id]: rels.map((rel, i) => ({ rel, size: 10, modifiedMs: 10 - i })) })
    render(<StudioApp />)
    fireEvent.click(await projectList().findByText('Project B'))
    await waitFor(() => expect(screen.getByRole('tab', { name: label }).getAttribute('aria-selected')).toBe('true'))
  })

  it('keeps a model draft across projects and shows the selected model even after previewing a note', async () => {
    mockSidecar({}, [projectA, projectB], {}, {
      [projectA.id]: [{ rel: 'part.stl', size: 20, modifiedMs: 2 }, { rel: 'note.txt', size: 12, modifiedMs: 3 }],
      [projectB.id]: [{ rel: 'clip.stl', size: 10, modifiedMs: 1 }],
    })
    render(<StudioApp />)
    fireEvent.click(await screen.findByTestId(`recent-${projectA.id}`))
    const chat = within(screen.getByRole('main', { name: 'Chat' }))
    expect(await chat.findByText('part.stl')).toBeTruthy()
    type('Move the slot')
    fireEvent.click(screen.getByTestId('files-tab'))
    fireEvent.click(screen.getByText('note.txt'))
    fireEvent.click(screen.getByTestId('model-tab'))
    expect(chat.getByText('part.stl')).toBeTruthy()
    fireEvent.click(projectList().getByTitle(projectB.title))
    expect(await chat.findByText('clip.stl')).toBeTruthy()
    expect(prompt().value).toBe('')
    fireEvent.click(projectList().getByTitle(projectA.title))
    expect(await chat.findByText('part.stl')).toBeTruthy()
    expect(prompt().value).toBe('Move the slot')
    showBuildOptions()
    expect(screen.getByTestId('engine-fixed')).toBeTruthy()
    expect(screen.getByTestId('model-picker')).toBeTruthy()
    expect(screen.getByTestId('helper-picker')).toBeTruthy()
  })

  it.each(['guide', 'drawing'])('keeps the revised model visible when the turn also writes a newer %s', async (page) => {
    const listed = { [projectA.id]: [{ rel: 'original.stl', size: 12, modifiedMs: 1 }] }
    const write = (rel: string, modifiedMs: number) => (listed[projectA.id] = [...listed[projectA.id], { rel, size: 24, modifiedMs }])
    mockSidecar({}, [projectA], {}, listed)
    render(<StudioApp />)
    fireEvent.click(await screen.findByTestId(`recent-${projectA.id}`))
    await screen.findByText('original.stl')
    fireEvent.click(screen.getByTestId('files-tab'))
    fireEvent.click(within(screen.getByTestId('files-list')).getByText('original.stl'))
    await emit({ type: 'chat', ...view(projectA.id, { running: true, seq: 2 }) })
    write('revised.stl', 2)
    if (page === 'guide') {
      await emit({ type: 'chat', ...view(projectA.id, { running: false, seq: 3 }) })
      await screen.findByText('revised.stl')
      await emit({ type: 'chat', ...view(projectA.id, { running: true, seq: 4 }) })
    }
    write(`${page}.html`, 3)
    await emit({ type: 'chat', ...view(projectA.id, { running: false, seq: 5 }) })
    const tab = screen.getByTestId(`${page}-tab`)
    await waitFor(() => expect(tab.hasAttribute('disabled')).toBe(false))
    expect(screen.getByTestId('model-tab').getAttribute('aria-selected')).toBe('true')
    expect(screen.getByText('revised.stl')).toBeTruthy()
    expect(prompt().placeholder).toBe('What should change?')
    fireEvent.click(tab)
    expect(screen.getByTestId('html-preview').getAttribute('title')).toBe(`${page}.html`)
  })

  it('keeps keyboard focus on the project chosen in the model rail', async () => {
    mockSidecar({}, [projectA, projectB], {}, {
      [projectA.id]: [{ rel: 'part.stl', size: 20, modifiedMs: 1 }],
      [projectB.id]: [{ rel: 'clip.stl', size: 10, modifiedMs: 1 }],
    })
    render(<StudioApp />)
    fireEvent.click(await screen.findByTestId(`recent-${projectA.id}`))
    await screen.findByText('part.stl')
    const next = projectList().getByTitle(projectB.title)
    next.focus()
    fireEvent.click(next)
    await screen.findByText('clip.stl')
    expect(document.activeElement === projectList().getByRole('button', { current: true })).toBe(true)
  })

  it('counts an empty folder under Drafts when the cached status still lists a part', async () => {
    const status = { running: false, printed: false, printFiles: 0, parts: 1, lastMs: 10 }
    mockSidecar({ 'projects.status': () => Promise.resolve({ [projectA.id]: status }) }, [projectA])
    render(<StudioApp />)
    await screen.findByTestId(`recent-${projectA.id}`)
    fireEvent.click(screen.getByRole('button', { name: 'Designs' }))
    await waitFor(() => expect(screen.getByTitle(projectA.title).textContent).toMatch(/draft/i))
    expect(screen.getByRole('button', { name: /^Model ready / }).textContent).toContain('0')
    fireEvent.click(screen.getByRole('button', { name: 'Drafts 1' }))
    expect(screen.getByTitle(projectA.title).textContent).not.toContain('1 part')
  })

  it('keeps a view the person picks before the files are first listed', async () => {
    mockSidecar({}, [projectB], {}, { [projectB.id]: [{ rel: 'guide.html', size: 10, modifiedMs: 1 }] })
    const real = invokeMock.getMockImplementation()!
    let list = () => {}
    invokeMock.mockImplementation((command: string, args: { project?: string }) =>
      command === 'studio_files' ? new Promise((resolve) => (list = () => resolve(real(command, args)))) : real(command, args),
    )
    render(<StudioApp />)
    fireEvent.click(await projectList().findByText('Project B'))
    fireEvent.click(await screen.findByTestId('files-tab'))
    await act(async () => list())
    expect(screen.getByTestId('files-list').textContent).toContain('guide.html')
    expect(screen.getByTestId('files-tab').getAttribute('aria-selected')).toBe('true')
  })

  it('switches to a newer guide, model, or drawing the agent writes, but not to a new print file', async () => {
    const listed = { [projectB.id]: [{ rel: 'guide.html', size: 10, modifiedMs: 1 }] }
    const write = (rel: string, modifiedMs: number) => (listed[projectB.id] = [...listed[projectB.id], { rel, size: 10, modifiedMs }])
    mockSidecar({}, [projectB], {}, listed)
    render(<StudioApp />)
    fireEvent.click(await projectList().findByText('Project B'))
    await waitFor(() => expect(screen.getByTestId('guide-tab').getAttribute('aria-selected')).toBe('true'))

    // Each turn's end lists the files again.
    const turn = async (seq: number) => {
      await emit({ type: 'chat', ...view(projectB.id, { running: true, seq }) })
      await emit({ type: 'chat', ...view(projectB.id, { running: false, seq: seq + 1 }) })
    }
    write('print/part.3mf', 2)
    await turn(2)
    await waitFor(() => expect(screen.getByTestId('print-files').textContent).toContain('1 print file ready'))
    expect(screen.getByTestId('guide-tab').getAttribute('aria-selected')).toBe('true')

    write('part.stl', 3)
    await turn(4)
    await waitFor(() => expect(screen.getByTestId('model-tab').getAttribute('aria-selected')).toBe('true'))
  }, 10_000)

  it('keeps the running chat visible when reopening the same project', async () => {
    mockSidecar({ 'chat.open': (params) => Promise.resolve(view(String(params.project), {
      entries: [{ id: 1, kind: 'assistant', model: settings.model, text: 'Making the clip.', calls: [] }], running: true,
    })) })
    render(<StudioApp />)
    const sidebar = projectList()
    fireEvent.click(await sidebar.findByText('Project B'))
    await screen.findByTestId('working')
    fireEvent.click(sidebar.getByText('Project B'))
    expect(screen.getByTestId('working')).toBeTruthy()
    expect(screen.getByText('Making the clip.')).toBeTruthy()
    await emit({ type: 'chat', ...view(projectB.id, {
      entries: [{ id: 2, kind: 'assistant', model: settings.model, text: 'The clip is ready.', calls: [] }], seq: 2,
    }) })
    expect(screen.queryByTestId('working')).toBeNull()
    expect(screen.getByText('The clip is ready.')).toBeTruthy()
  })

  it("gathers a running turn's steps in one trace that counts from the turn's start, and ends it with the reply", async () => {
    const turn = { requestId: 'r1', model: settings.model, thinking: 'high', tools: [], instructions: '', app: '0.2.2', startedMs: Date.now() - 39_000 }
    const asked = { id: 1, kind: 'user', text: 'A 2x2 grid', images: [], files: [] }
    const started = { id: 2, kind: 'assistant', model: settings.model, text: 'On it.', calls: [{ id: 'c1', name: 'write', args: { path: 'grid.py' } }] }
    mockSidecar({ 'chat.open': (params) => Promise.resolve(view(String(params.project), { entries: [asked, started], running: true, turn })) })
    render(<StudioApp />)
    fireEvent.click(await projectList().findByText('Project B'))
    expect((await screen.findByTestId('working')).textContent).toMatch(/^Working for 0:(39|40)1 step$/)
    expect(screen.getByText('On it.')).toBeTruthy()
    expect(screen.getByText('Writing')).toBeTruthy()
    const done = { id: 3, kind: 'tool', callId: 'c1', name: 'write', text: 'ok', failed: false }
    const reply = { id: 4, kind: 'assistant', model: settings.model, text: '## Ready\n\n- One body', calls: [] }
    await emit({ type: 'chat', ...view(projectB.id, { entries: [done, reply], running: false, turn, seq: 2 }) })
    expect(screen.queryByTestId('working')).toBeNull()
    expect(screen.getByText('Wrote')).toBeTruthy()
    expect(screen.getByRole('heading', { level: 2, name: 'Ready' })).toBeTruthy()
    expect(screen.getByText('One body').tagName).toBe('LI')
  })

  it('follows the live step and keeps the next draft when the build ends', async () => {
    const turn = { requestId: 'r1', model: settings.model, engine: 'manifold', thinking: 'high', tools: ['write'], instructions: '', app: '0.2.2', startedMs: Date.now() }
    const asked = { id: 1, kind: 'user', text: 'A shelf', images: [], files: [] }
    const write = { id: 2, kind: 'assistant', model: settings.model, text: '', calls: [{ id: 'c1', name: 'write', args: { path: 'shelf.py' } }] }
    const live = { running: true, turn, entries: [asked, write] }
    mockSidecar({ 'chat.open': () => Promise.resolve(view(projectA.id, live)) }, [projectA])
    render(<StudioApp />)
    fireEvent.click(await screen.findByTestId(`recent-${projectA.id}`))
    expect(await screen.findByRole('heading', { name: 'Writing shelf.py' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: projectA.title })).toBeTruthy()
    expect(prompt().placeholder).toBe('Add something while it builds')
    type('Move the slot')
    const wrote = { id: 3, kind: 'tool', callId: 'c1', name: 'write', text: 'ok', failed: false }
    await emit({ type: 'chat', ...view(projectA.id, { ...live, seq: 2, entries: [asked, write, wrote] }) })
    expect(screen.getByRole('heading', { name: 'Building' })).toBeTruthy()
    expect(screen.getByText('Wrote')).toBeTruthy()
    await emit({ type: 'chat', ...view(projectA.id, { seq: 3, entries: [asked, write, wrote] }) })
    expect(screen.queryByTestId('stop')).toBeNull()
    expect(prompt().value).toBe('Move the slot')
    expect(sends()).toHaveLength(0)
  })

  it("follows the helper's newest step in the preview heading", async () => {
    const entries = [
      { id: 1, kind: 'user', text: 'A shelf', images: [], files: [] },
      { id: 2, kind: 'assistant', model: settings.model, text: '', calls: [{ id: 'h1', name: 'helper', args: { task: 'Build the shelf' } }] },
    ]
    const handoff = { task: '41', conversation: 42, helper: models[1], startedMs: Date.now() }
    const live = (seq: number, last: { name: string; args: unknown } | null) =>
      view(projectA.id, { entries, running: true, seq, handoffs: [{ callId: 'h1', handoff, steps: seq - 1, last }] })
    mockSidecar({ 'chat.open': () => Promise.resolve(live(1, null)) }, [projectA])
    render(<StudioApp />)
    fireEvent.click(await screen.findByTestId(`recent-${projectA.id}`))
    expect(await screen.findByRole('heading', { name: 'Asking the helper' })).toBeTruthy()
    await emit({ type: 'chat', ...live(2, { name: 'write', args: { path: 'shelf.py' } }) })
    expect(screen.getByRole('heading', { name: 'Writing shelf.py' })).toBeTruthy()
    await emit({ type: 'chat', ...live(3, { name: 'run', args: { args: ['shelf.py'] } }) })
    expect(screen.getByRole('heading', { name: 'Running uv shelf.py' })).toBeTruthy()
  })

  it('keeps the last reported helper step separate from live status between calls', async () => {
    const entries = [
      { id: 1, kind: 'user', text: 'A shelf', images: [], files: [] },
      { id: 2, kind: 'assistant', model: settings.model, text: '', calls: [{ id: 'h1', name: 'helper', args: { task: 'Build the shelf' } }] },
    ]
    const handoff = { task: '41', conversation: 42, helper: models[1], startedMs: Date.now() }
    const progress = { callId: 'h1', handoff, steps: 2, last: { name: 'write', args: { path: 'shelf.py' } } }
    const live = { entries, running: true, handoffs: [progress] }
    mockSidecar({ 'chat.open': () => Promise.resolve(view(projectA.id, live)) }, [projectA])
    render(<StudioApp />)
    fireEvent.click(await screen.findByTestId(`recent-${projectA.id}`))
    const preview = within(await screen.findByRole('region', { name: 'Preview and files' }))
    // The sidecar sends the same progress after the write returns, until another call starts.
    await emit({ type: 'chat', ...view(projectA.id, { ...live, seq: 2 }) })
    expect(preview.getByRole('heading', { level: 1 }).textContent).toBe('Helper working')
    expect(preview.getByRole('heading', { level: 2, name: 'Writing shelf.py', description: 'Last reported step' })).toBeTruthy()
    expect(within(screen.getByTestId('handoff')).getByText('2 steps')).toBeTruthy()
    const done = { id: 3, kind: 'tool', callId: 'h1', name: 'helper', text: 'Ready', failed: false, handoff }
    await emit({ type: 'chat', ...view(projectA.id, { seq: 3, entries: [done], running: true }) })
    expect(preview.getByRole('heading', { level: 1 }).textContent).toBe('Building')
    expect(preview.queryByText('Last reported step')).toBeNull()
    expect(preview.queryByText('Writing shelf.py')).toBeNull()
  })

  it('shows elapsed time and the running turn’s settings until the build ends', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    const turn = { requestId: 'r1', model: settings.model, helper: models[1], engine: 'blender', thinking: 'high', tools: [], instructions: '', app: '0.2.2', startedMs: Date.now() - 59_000 }
    mockSidecar({ 'chat.open': () => Promise.resolve(view(projectA.id, { running: true, turn })) }, [projectA])
    render(<StudioApp />)
    fireEvent.click(await screen.findByTestId(`recent-${projectA.id}`))
    const summary = await screen.findByText('Show technical details')
    expect(screen.getByText('59 s so far.')).toBeTruthy()
    fireEvent.click(summary)
    act(() => vi.advanceTimersByTime(1000))
    expect(screen.getByText('1 min 0 s so far.')).toBeTruthy()
    const details = within(summary.closest('details')!)
    expect(details.getByText('Blender')).toBeTruthy()
    expect(details.getByText('Opus 5.5')).toBeTruthy()
    expect(details.getByText('Sonnet 5.5')).toBeTruthy()
    await emit({ type: 'chat', ...view(projectA.id, { seq: 2, turn }) })
    expect(screen.queryByText('Show technical details')).toBeNull()
    expect(screen.queryByText(/so far\./)).toBeNull()
  })

  it('shows Stop as the primary button with a square icon while a turn runs', async () => {
    mockSidecar({ 'chat.open': (params) => Promise.resolve(view(String(params.project), { running: true })) })
    render(<StudioApp />)
    fireEvent.click(await projectList().findByText('Project B'))
    const stop = await screen.findByRole('button', { name: 'Stop' })
    expect(stop.classList.contains('primary')).toBe(true)
    // jsdom cannot resolve the theme tokens, so the square must take the button's own text color.
    expect(stop.querySelector('svg rect')?.getAttribute('fill')).toBe('currentColor')
    expect(screen.queryByTestId('send')).toBeNull()
  })

  it("leaves a finished turn's print file to the print files bar, with no file card in the chat", async () => {
    const asked = { id: 1, kind: 'user', text: 'A clip, sliced', images: [], files: [] }
    const slice = { id: 2, kind: 'assistant', model: settings.model, text: '', calls: [{ id: 'c1', name: 'slice', args: { inputs: ['clip.stl'], output: 'print/clip.3mf' } }] }
    const sliced = { id: 3, kind: 'tool', callId: 'c1', name: 'slice', text: 'Wrote print/clip.3mf', failed: false }
    const reply = { id: 4, kind: 'assistant', model: settings.model, text: 'The clip is ready.', calls: [] }
    mockSidecar(
      { 'chat.open': (params) => Promise.resolve(view(String(params.project), { entries: [asked, slice, sliced, reply] })) },
      [projectB],
      {},
      { [projectB.id]: [{ rel: 'print/clip.3mf', size: 1000, modifiedMs: 1 }] },
    )
    render(<StudioApp />)
    fireEvent.click(await projectList().findByText('Project B'))
    await screen.findByText('The clip is ready.')
    const fileActions = { name: /^(Preview|Open in Bambu Studio|Reveal in Finder|Show in folder)$/ }
    await waitFor(() => expect(within(screen.getByTestId('print-files')).getAllByRole('button', fileActions)).not.toHaveLength(0))
    expect(within(screen.getByTestId('messages')).queryAllByRole('button', fileActions)).toHaveLength(0)
  })

  it("shows no title bar or model id line, and heads each reply with its model's mark and short name, or its id when the short list lacks it", async () => {
    const older = { provider: 'anthropic', modelId: 'claude-opus-4-5' }
    const turn = { requestId: 'r2', model: settings.model, thinking: 'high', tools: [], instructions: '', app: '0.3.0', startedMs: 1 }
    mockSidecar({ 'chat.open': (params) => Promise.resolve(view(String(params.project), {
      entries: [
        { id: 1, kind: 'user', text: 'A 2x2 grid', images: [], files: [] },
        { id: 2, kind: 'assistant', model: older, text: 'The grid is ready.', calls: [] },
        { id: 3, kind: 'user', text: 'Make it 3x3', images: [], files: [] },
        { id: 4, kind: 'assistant', model: settings.model, text: 'The 3x3 grid is ready.', calls: [] },
      ],
      turn,
    })) })
    render(<StudioApp />)
    fireEvent.click(await projectList().findByText('Project B'))
    await screen.findByText('The 3x3 grid is ready.')
    const chat = within(screen.getByRole('main', { name: 'Chat' }))
    expect(chat.queryByText('Project B')).toBeNull()
    expect(chat.queryByText('claude-opus-5-5')).toBeNull()
    const [first, second] = screen.getAllByTestId('byline')
    expect(first.textContent).toBe('claude-opus-4-5')
    expect(first.querySelector('.model-mark svg')?.getAttribute('fill')).toBe('#D97757')
    expect(first.nextElementSibling?.textContent).toBe('The grid is ready.')
    expect(second.textContent).toBe('Opus 5.5')
    expect(second.querySelector('.model-mark svg')?.getAttribute('fill')).toBe('#D97757')
    expect(second.nextElementSibling?.textContent).toBe('The 3x3 grid is ready.')
  })

  it('shows the small mark and the app name at the top of the sidebar', async () => {
    mockSidecar()
    render(<StudioApp />)
    const brand = await projectList().findByTestId('brand')
    expect(brand.textContent).toBe('Materialize 3D')
    expect(brand.querySelector('img')?.getAttribute('src')).toBe(mark)
  })

  it('groups the projects by status, with a count on each group, and hides an empty group', async () => {
    const projectC = { id: '2026-11-06-c', conversation: 4, title: 'Project C', createdMs: 0, model: { provider: 'anthropic', modelId: 'claude-opus-5-5' }, helper: null, roles: 0, engine: 'manifold' } satisfies Project
    const now = Date.now()
    mockSidecar({
      'projects.status': () => Promise.resolve({
        [projectA.id]: { running: true, printed: false, printFiles: 0, lastMs: now - 2 * 60_000 },
        [projectB.id]: { running: false, printed: false, printFiles: 2, lastMs: now - 60 * 60_000 },
        [projectC.id]: { running: false, printed: false, printFiles: 1, lastMs: now - 3 * 24 * 60 * 60_000 },
      }),
    }, [projectA, projectB, projectC])
    render(<StudioApp />)
    fireEvent.click(screen.getByRole('button', { name: 'Search designs' }))
    const working = await screen.findByTestId('group-working')
    expect(within(working).getByRole('heading').textContent?.trim()).toBe('Working1')
    expect(within(working).getByTestId(`project-${projectA.id}`).textContent).toBe('Project ABuilding parts2m')
    const ready = screen.getByTestId('group-ready')
    expect(within(ready).getByRole('heading').textContent?.trim()).toBe('Ready to print2')
    expect(within(ready).getAllByRole('listitem').map((row) => row.textContent)).toEqual([
      'Project B2 print files1h',
      'Project C1 print file3d',
    ])
    expect(screen.queryByTestId('group-printed')).toBeNull()
    expect(screen.queryByTestId('group-drafts')).toBeNull()
  })

  it('counts every project on the Projects row', async () => {
    const projectC = { id: '2026-11-06-c', conversation: 4, title: 'Project C', createdMs: 0, model: { provider: 'anthropic', modelId: 'claude-opus-5-5' }, helper: null, roles: 0, engine: 'manifold' } satisfies Project
    mockSidecar({
      'projects.status': () => Promise.resolve({ [projectA.id]: { running: true, printed: false, printFiles: 0, lastMs: Date.now() } }),
    }, [projectA, projectB, projectC])
    render(<StudioApp />)
    fireEvent.click(screen.getByRole('button', { name: 'Search designs' }))
    await screen.findByTestId('group-working')
    expect(projectList().getByTestId('projects-row').textContent?.trim()).toBe('Projects3')
  })

  /** The sidebar of three projects, one of them ready to print, with its search just opened. */
  const searching = async () => {
    const clip = { id: '2026-11-06-clip', conversation: 4, title: 'Cable clip', createdMs: 0, model: { provider: 'anthropic', modelId: 'claude-opus-5-5' }, helper: null, roles: 0, engine: 'manifold' } satisfies Project
    mockSidecar({
      'projects.status': () => Promise.resolve({ [projectA.id]: { running: false, printed: false, printFiles: 1, lastMs: Date.now() } }),
    }, [projectA, projectB, clip])
    render(<StudioApp />)
    fireEvent.click(screen.getByRole('button', { name: 'Search designs' }))
    await screen.findByTestId('group-ready')
    const titles = () => projectList().queryAllByRole('listitem').map((row) => row.querySelector('.row-title')?.textContent)
    const field = projectList().getByRole('searchbox')
    return { titles, field }
  }

  it('narrows the projects to titles that match the search', async () => {
    const { titles, field } = await searching()
    fireEvent.change(field, { target: { value: 'CLIP' } })
    expect(titles()).toEqual(['Cable clip'])
    expect(screen.queryByTestId('group-ready')).toBeNull()
    fireEvent.change(field, { target: { value: 'project' } })
    expect(titles()).toEqual(['Project A', 'Project B'])
    fireEvent.change(field, { target: { value: 'gear' } })
    expect(titles()).toEqual([])
    expect(projectList().getByText('No projects match.')).toBeTruthy()
    expect(projectList().getByTestId('projects-row').textContent?.trim()).toBe('Projects3')
    fireEvent.change(field, { target: { value: '' } })
    expect(titles()).toEqual(['Project A', 'Project B', 'Cable clip'])
  })

  it('reopens Search with one click after Escape or hiding the sidebar', async () => {
    const { field } = await searching()
    const search = screen.getByRole('button', { name: 'Search designs' })
    fireEvent.keyDown(field, { key: 'Escape' })
    expect(search.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(search)
    expect(document.activeElement).toBe(screen.getByRole('searchbox'))
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'clip' } })
    fireEvent.click(screen.getByRole('button', { name: 'Hide sidebar' }))
    expect(search.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(search)
    expect(document.activeElement).toBe(screen.getByDisplayValue('clip'))
    fireEvent.click(search)
    expect(screen.queryByRole('navigation', { name: 'Projects' })).toBeNull()
  })

  it('shows all the projects again when the search ends', async () => {
    const { titles, field } = await searching()
    fireEvent.change(field, { target: { value: 'clip' } })
    expect(titles()).toEqual(['Cable clip'])
    fireEvent.keyDown(field, { key: 'Escape' })
    expect(projectList().queryByRole('searchbox')).toBeNull()
    expect(document.activeElement).toBe(projectList().getByRole('button', { name: 'Search projects' }))
    expect(titles()).toEqual(['Project A', 'Project B', 'Cable clip'])
    fireEvent.click(projectList().getByRole('button', { name: 'Search projects' }))
    fireEvent.change(projectList().getByRole('searchbox'), { target: { value: 'clip' } })
    fireEvent.click(projectList().getByRole('button', { name: 'Search projects' }))
    expect(projectList().queryByRole('searchbox')).toBeNull()
    expect(titles()).toEqual(['Project A', 'Project B', 'Cable clip'])
  })

  it('names the chosen printer at the bottom of the sidebar once the saved state comes', async () => {
    const state = held()
    mockSidecar({ 'state.get': state.call })
    render(<StudioApp />)
    await projectList().findByTestId('engine')
    expect(projectList().queryByTestId('printer')).toBeNull()
    await state.release()
    const printer = await projectList().findByTestId('printer')
    expect(printer.textContent?.trim()).toBe('P2S')
    expect(printer.getAttribute('title')).toBe('Bambu Lab P2S 0.4 nozzle')
  })

  it('moves a project to Printed from its menu', async () => {
    let printed = false
    mockSidecar({
      'projects.status': () => Promise.resolve({ [projectB.id]: { running: false, printed, printFiles: 1, lastMs: Date.now() } }),
      'projects.markPrinted': () => {
        printed = true
        return Promise.resolve(null)
      },
    })
    render(<StudioApp />)
    fireEvent.click(screen.getByRole('button', { name: 'Search designs' }))
    const ready = await screen.findByTestId('group-ready')
    fireEvent.click(within(ready).getByRole('button', { name: 'Project B menu' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Mark as printed' }))
    expect(sidecarCalls('projects.markPrinted')).toEqual([{ project: projectB.id }])
    const done = await screen.findByTestId('group-printed')
    expect(within(done).getByText('Project B')).toBeTruthy()
    expect(screen.queryByTestId('group-ready')).toBeNull()
    expect(within(done).queryByRole('button', { name: 'Project B menu' })).toBeNull()
  })

  it("shows a phone's cut-off start with its unsent words, keeps an edit made here, and clears words that went out", async () => {
    mockSidecar({}, [projectA])
    render(<StudioApp />)
    const sidebar = projectList()
    await sidebar.findByText(projectA.title)
    const cutOff = (id: string, title: string) => {
      emit({ type: 'project', project: { ...projectB, id, title } })
      emit({ type: 'draft', project: id, draft: { text: title, attachments: [], rev: 7 } })
    }
    const wentOut = (id: string) => emit({ type: 'chat', ...view(id, { turn: { requestId: 'draft-7' } as ChatView['turn'] }) })
    cutOff('2026-12-25-hook', 'A hook')
    fireEvent.click(await sidebar.findByText('A hook'))
    await waitFor(() => expect(prompt().value).toBe('A hook'))
    wentOut('2026-12-25-hook')
    await waitFor(() => expect(prompt().value).toBe(''))
    cutOff('2026-12-25-tray', 'A tray')
    fireEvent.click(await sidebar.findByText('A tray'))
    await waitFor(() => expect(prompt().value).toBe('A tray'))
    type('A deeper tray')
    wentOut('2026-12-25-tray')
    await waitFor(() => expect(prompt().value).toBe('A deeper tray'))
  })

  it('clears a cut-off start read from the saved state once its words went out', async () => {
    mockSidecar({}, [projectA], { [projectA.id]: { text: 'A hook' } })
    render(<StudioApp />)
    fireEvent.click(await projectList().findByText(projectA.title))
    await waitFor(() => expect(prompt().value).toBe('A hook'))
    emit({ type: 'chat', ...view(projectA.id, { turn: { requestId: `draft-${draftRevs}` } as ChatView['turn'] }) })
    await waitFor(() => expect(prompt().value).toBe(''))
  })

  it('moves the row back when a phone clears a printed mark made here', async () => {
    let printed = false
    const project = { ...projectB, printed }
    mockSidecar({
      'projects.status': () => Promise.resolve({ [project.id]: { running: false, printed, printFiles: 1, lastMs: Date.now() } }),
      'projects.markPrinted': () => {
        printed = true
        emit({ type: 'project', project: { ...project, printed } })
        return Promise.resolve(null)
      },
    }, [project])
    render(<StudioApp />)
    fireEvent.click(screen.getByRole('button', { name: 'Search designs' }))
    const ready = await screen.findByTestId('group-ready')
    fireEvent.click(within(ready).getByRole('button', { name: 'Project B menu' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Mark as printed' }))
    await screen.findByTestId('group-printed')
    printed = false
    await emit({ type: 'project', project })
    expect(within(await screen.findByTestId('group-ready')).getByText(project.title)).toBeTruthy()
    expect(screen.queryByTestId('group-printed')).toBeNull()
  })

  it('reads the status again when a chat changes, so a project that starts working moves to Working', async () => {
    let running = false
    mockSidecar({ 'projects.status': () => Promise.resolve({ [projectB.id]: { running, printed: false, printFiles: 0, lastMs: Date.now() } }) })
    render(<StudioApp />)
    fireEvent.click(screen.getByRole('button', { name: 'Search designs' }))
    await screen.findByTestId('group-drafts')
    running = true
    await emit({ type: 'chat', ...view(projectB.id, { running: true, seq: 2 }) })
    expect(within(await screen.findByTestId('group-working')).getByText('Project B')).toBeTruthy()
    expect(screen.queryByTestId('group-drafts')).toBeNull()
  })

  it('hides the sidebar to a narrow rail from its panel toggle, and shows it again', async () => {
    mockSidecar()
    render(<StudioApp />)
    await projectList().findByText('Project B')
    fireEvent.click(screen.getByRole('button', { name: 'Hide sidebar' }))
    expect(projectList().queryByText('Project B')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Show sidebar' }))
    expect(projectList().getByText('Project B')).toBeTruthy()
  })

  it('flips the theme from the toggle at the bottom of the sidebar, and saves the choice', async () => {
    mockSidecar()
    render(<StudioApp />)
    const toggle = projectList().getByRole('button', { name: 'Dark mode' })
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(toggle.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(toggle)
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(toggle.getAttribute('aria-pressed')).toBe('true')
    expect(window.localStorage.getItem('materialize-3d.theme')).toBe('dark')
    fireEvent.click(toggle)
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(window.localStorage.getItem('materialize-3d.theme')).toBe('light')
  })

  it('shows the engine version the sidecar answers with', async () => {
    mockSidecar()
    render(<StudioApp />)
    fireEvent.click(screen.getByRole('button', { name: 'Search designs' }))
    expect((await screen.findByText('Engine 1.2.3')).dataset.testid).toBe('engine')
  })

  it('keeps an engine stop that arrives while its version is still on the way', async () => {
    let answerPing: (value: unknown) => void = () => {}
    mockSidecar({ 'app.ping': () => new Promise((resolve) => (answerPing = resolve)) })
    render(<StudioApp />)
    fireEvent.click(screen.getByRole('button', { name: 'Search designs' }))
    await waitFor(() => expect(sidecarCalls('app.ping')).toHaveLength(1))
    await emit({ type: 'engine', state: 'stopped', detail: 'The engine stopped.' })
    await act(async () => answerPing({ version: '1.2.3' }))
    expect(screen.getByTestId('engine').textContent).toBe('The engine stopped.')
  })

  it('keeps a pasted picture with the project it was pasted on, and Remove takes it out', async () => {
    const keeping = held()
    mockSidecar({ 'drafts.picture': (params) => keeping.call(params, () => Promise.resolve('/state/pictures/1/shot.png')) }, [projectA, projectB])
    render(<StudioApp />)
    fireEvent.click(await projectList().findByText('Project A'))
    await openRow()
    fireEvent.paste(prompt(), { clipboardData: { files: [new File(['png'], 'shot.png', { type: 'image/png' })] } })
    await waitFor(() => expect(sidecarCalls('drafts.picture')).toHaveLength(1))
    fireEvent.click(projectList().getByText('Project B'))
    await waitFor(() => expect(openTitle()).toBe('Project B'))
    await keeping.release()
    expect(screen.queryByTestId('attachments')).toBeNull()
    fireEvent.click(projectList().getByText('Project A'))
    fireEvent.click(await screen.findByLabelText('Remove shot.png'))
    expect(screen.queryByTestId('attachments')).toBeNull()
    await waitFor(() => expect(last(saves(projectA.id))).toEqual({ key: projectA.id, text: '', attachments: [] }))
  }, 10_000)

  it("keeps a slow send's failure with the project it was sent to, and sending again names the same revision", async () => {
    let failSend: (reason: string) => void = () => {}
    let tries = 0
    mockSidecar({ 'chat.send': (_, real) => (++tries === 1 ? new Promise((_, reject) => (failSend = reject)) : real()) }, [projectA, projectB])
    render(<StudioApp />)
    fireEvent.click(await projectList().findByText('Project A'))
    await openRow()
    type('A clip for my desk')
    fireEvent.click(screen.getByTestId('send'))
    await waitFor(() => expect(sends()).toHaveLength(1))
    fireEvent.click(projectList().getByText('Project B'))
    await waitFor(() => expect(openTitle()).toBe('Project B'))

    await act(async () => failSend(LOST))
    expect(screen.queryByRole('alert')).toBeNull()

    fireEvent.click(projectList().getByText('Project A'))
    expect((await screen.findByRole('alert')).textContent).toContain('The engine restarted before it answered.')
    fireEvent.click(screen.getByTestId('send'))
    await waitFor(() => expect(sends()).toHaveLength(2))
    const [first, second] = sends()
    expect(second).toEqual(first)
    expect(saves()).toHaveLength(1)
    // The send went through this time, so its failure is no longer shown.
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  }, 10_000)

  it("keeps a project made while an import retry's saved state was still on its way", async () => {
    let reads = 0
    let answerRetry: () => void = () => {}
    mockSidecar({
      'state.get': (_, real) => {
        if (++reads === 1) return real().then((state) => ({ ...(state as object), importBlocked: '/Users/me/Documents/Materialize 3D' }))
        const before = real()
        return new Promise((resolve) => (answerRetry = () => resolve(before)))
      },
      'legacy.import': () => Promise.resolve({ imported: 0, blocked: null }),
    })
    render(<StudioApp />)
    fireEvent.click(await screen.findByText('Try again'))
    await waitFor(() => expect(reads).toBe(2))
    type('A clip')
    await waitFor(() => expect((screen.getByTestId('send') as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(screen.getByTestId('send'))
    await waitFor(() => expect(openTitle()).toBe('A clip'))
    await act(async () => answerRetry())
    const sidebar = projectList()
    expect(sidebar.getByText('A clip')).toBeTruthy()
    expect(sidebar.getByText('Project B')).toBeTruthy()
  })

  it('sends a turn that waits for a sign-in to setup, and comes back to the same chat once the turn goes on', async () => {
    const waiting = { kind: 'login', provider: 'anthropic', name: 'Anthropic', fix: 'Sign in to Anthropic. The message picks up where it stopped.' }
    mockSidecar({ 'chat.open': (params) => Promise.resolve(view(String(params.project), { waiting })) }, [projectB], { [projectB.id]: { text: 'make it red' } })
    render(<StudioApp />)
    fireEvent.click(await projectList().findByText('Project B'))
    const banner = await screen.findByTestId('setup-needed')
    expect(banner.textContent).toContain('Claude needs a new login. Your chats are saved, and the message picks up where it stopped.')
    expect(prompt().placeholder).toBe('Log in to an agent to send')
    expect((screen.getByTestId('send') as HTMLButtonElement).disabled).toBe(true)
    expect(screen.queryByLabelText('API key or token')).toBeNull()

    fireEvent.click(within(banner).getByRole('button', { name: 'Fix in setup' }))
    const claude = within(await screen.findByTestId('check-claude'))
    expect(await claude.findByText('Needs login')).toBeTruthy()
    fireEvent.click(claude.getByRole('button', { name: 'Use a key' }))
    fireEvent.change(screen.getByLabelText('API key or token'), { target: { value: 'proxy-token' } })
    fireEvent.change(screen.getByLabelText('Proxy URL'), { target: { value: 'http://127.0.0.1:8317' } })
    fireEvent.click(screen.getByText('Save'))
    await waitFor(() => expect(sidecarCalls('auth.setKey')).toEqual([{ provider: 'anthropic', key: 'proxy-token', baseUrl: 'http://127.0.0.1:8317' }]))
    await emit({ type: 'login', provider: 'anthropic', step: 'done' })
    await emit({ type: 'chat', ...view(projectB.id, { seq: 2 }) })
    expect(await claude.findByText('Ready')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    await waitFor(() => expect(openTitle()).toBe('Project B'))
    expect(screen.queryByTestId('setup-needed')).toBeNull()
    expect(prompt().value).toBe('make it red')
    expect((screen.getByTestId('send') as HTMLButtonElement).disabled).toBe(false)
  }, 10_000)

  it('saves the text still waiting to be saved when the app quits, then says it is done', async () => {
    mockSidecar()
    render(<StudioApp />)
    fireEvent.click(await projectList().findByText('Project B'))
    await openRow()
    type('half a thought')
    await act(async () => listeners.flush.forEach((listener) => listener({ payload: null })))
    await waitFor(() => expect(invokeMock.mock.calls.some(([command]) => command === 'studio_flushed')).toBe(true))
    expect(saves()).toEqual([{ key: projectB.id, text: 'half a thought', attachments: [] }])
  })

  it('keeps Send off until the agent can run, names the fix, and checks again once setup is done', async () => {
    let needs: unknown[] = [{ kind: 'uv', fix: 'Install uv, then check again.' }]
    mockSidecar({ 'setup.check': () => Promise.resolve(needs) })
    render(<StudioApp />)
    fireEvent.click(await projectList().findByText('Project B'))
    expect((await screen.findByTestId('setup-needed')).textContent).toContain('uv is missing. Your chats are saved. Install it to keep working.')
    type('A clip')
    expect(prompt().placeholder).toBe('Install uv to send')
    expect((screen.getByTestId('send') as HTMLButtonElement).disabled).toBe(true)
    needs = []
    fireEvent.click(screen.getByRole('button', { name: 'Fix in setup' }))
    await screen.findByRole('heading', { name: 'Your Mac is ready' })
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    await waitFor(() => expect(screen.queryByTestId('setup-needed')).toBeNull())
    expect(prompt().value).toBe('A clip')
    expect((screen.getByTestId('send') as HTMLButtonElement).disabled).toBe(false)
  })

  it('says which sign-in the model needs, with no key form in the chat, and lets the person back out of setup', async () => {
    let needs: unknown[] = [{ kind: 'login', provider: 'anthropic', name: 'Anthropic', fix: 'Sign in to Anthropic before you send.' }]
    mockSidecar({
      'setup.check': () => Promise.resolve(needs),
      'auth.status': () => Promise.resolve([{ provider: 'anthropic', name: 'Anthropic', login: null, kinds: ['api_key', 'oauth'] }]),
      'models.list': () => Promise.resolve([]),
    })
    render(<StudioApp />)
    fireEvent.click(await projectList().findByText('Project B'))
    expect((await screen.findByTestId('setup-needed')).textContent).toContain('Claude is logged out. Your chats are saved. Log in to keep working.')
    expect(prompt().placeholder).toBe('Log in to an agent to send')
    expect((screen.getByTestId('send') as HTMLButtonElement).disabled).toBe(true)
    expect(screen.queryByLabelText('API key or token')).toBeNull()
    expect(screen.queryByTestId('model-picker')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Fix in setup' }))
    await screen.findByRole('heading', { name: 'Sign in to an agent' })
    expect((screen.getByRole('button', { name: 'Continue' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    await waitFor(() => expect(openTitle()).toBe('Project B'))
    expect(screen.getByTestId('setup-needed')).toBeTruthy()

    needs = []
    await emit({ type: 'login', provider: 'anthropic', step: 'done' })
    await waitFor(() => expect(screen.queryByTestId('setup-needed')).toBeNull())
    expect(prompt().placeholder).toBe('Reply, paste a link, or attach a file')
  })

  it('says when Bambu Studio is gone but keeps Send on, keeps saying it after Back, and stops once setup went on without it', async () => {
    const lookAfterGoingOn = 5
    let looks = 0
    let answerLastLook = () => {}
    mockSidecar({
      studio_slicer: () =>
        ++looks === lookAfterGoingOn ? new Promise((resolve) => (answerLastLook = () => resolve({ found: 'none' }))) : Promise.resolve({ found: 'none' }),
    })
    render(<StudioApp />)
    fireEvent.click(await projectList().findByText('Project B'))
    expect((await screen.findByTestId('setup-needed')).textContent).toContain('No slicer found. You can still design parts, but you won’t get print-ready 3MF files.')
    type('A clip')
    expect(prompt().placeholder).toBe('Reply, paste a link, or attach a file')
    await waitFor(() => expect((screen.getByTestId('send') as HTMLButtonElement).disabled).toBe(false))

    fireEvent.click(screen.getByRole('button', { name: 'Fix in setup' }))
    await screen.findByRole('heading', { name: 'No slicer found' })
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    await waitFor(() => expect(looks).toBe(3))
    await pause(50)
    expect(screen.getByTestId('setup-needed')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Fix in setup' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Continue without a slicer' }))
    await waitFor(() => expect(openTitle()).toBe('Project B'))
    expect(screen.queryByTestId('setup-needed')).toBeNull()
    await act(async () => answerLastLook())
    await pause(50)
    expect(screen.queryByTestId('setup-needed')).toBeNull()
  }, 10_000)

  it('stays quiet about a slicer setup went on without, even when Bambu Studio was there at launch', async () => {
    let needs: unknown[] = [{ kind: 'uv', fix: 'Install uv, then check again.' }]
    let looks = 0
    mockSidecar({
      'setup.check': () => Promise.resolve(needs),
      studio_slicer: (_, ready) => (++looks === 1 ? ready() : Promise.resolve({ found: 'none' })),
    })
    render(<StudioApp />)
    fireEvent.click(await screen.findByRole('button', { name: 'Fix in setup' }))
    needs = []
    fireEvent.click(await screen.findByRole('button', { name: 'Continue without a slicer' }))
    await screen.findByTestId('start-screen')
    await waitFor(() => expect(looks).toBe(3))
    await pause(50)
    expect(screen.queryByTestId('setup-needed')).toBeNull()
  })

  it('takes only the newest look for Bambu Studio, even when an older one answers last', async () => {
    let needs: unknown[] = [{ kind: 'uv', fix: 'Install uv, then check again.' }]
    let looks = 0
    let answerLaunchLook = () => {}
    mockSidecar({
      'setup.check': () => Promise.resolve(needs),
      studio_slicer: (_, ready) => (++looks === 1 ? new Promise((resolve) => (answerLaunchLook = () => resolve({ found: 'none' }))) : ready()),
    })
    render(<StudioApp />)
    fireEvent.click(await screen.findByRole('button', { name: 'Fix in setup' }))
    await screen.findByRole('heading', { name: 'Your Mac is ready' })
    needs = []
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    await waitFor(() => expect(looks).toBe(3))
    await waitFor(() => expect(screen.queryByTestId('setup-needed')).toBeNull())
    await act(async () => answerLaunchLook())
    await pause(50)
    expect(screen.queryByTestId('setup-needed')).toBeNull()
  })

  it('says when macOS keeps the old chats from the app, and imports them once the person allows it', async () => {
    let blocked: string | null = '/Users/me/Documents/Materialize 3D'
    mockSidecar({
      'state.get': () => Promise.resolve({ setup: { step: 'ready', done: true }, settings, projects: blocked === null ? [projectA, projectB] : [projectB], drafts: {}, importBlocked: blocked }),
      'legacy.import': () => {
        blocked = null
        return Promise.resolve({ imported: 1, blocked: null })
      },
    })
    render(<StudioApp />)
    expect((await screen.findByTestId('import-blocked')).textContent).toContain('Documents')
    fireEvent.click(screen.getByText('Try again'))
    await waitFor(() => expect(screen.queryByTestId('import-blocked')).toBeNull())
    expect(await projectList().findByText('Project A')).toBeTruthy()
  })

  it('checks again when the engine is ready, so a check that failed during a restart does not keep Send off', async () => {
    // Every check fails while the engine restarts, the one for the opened project too.
    let restarting = true
    mockSidecar({ 'setup.check': () => (restarting ? Promise.reject('The engine restarted before it answered.') : Promise.resolve([])) })
    render(<StudioApp />)
    fireEvent.click(await projectList().findByText('Project B'))
    await openRow()
    type('A clip')
    expect((screen.getByTestId('send') as HTMLButtonElement).disabled).toBe(true)
    restarting = false
    await emit({ type: 'ready', version: '1.2.3' })
    await waitFor(() => expect((screen.getByTestId('send') as HTMLButtonElement).disabled).toBe(false))
  })

  it('drops a check for a model the person already left, even when it answers after the check for the new one', async () => {
    const login = { kind: 'login', provider: 'anthropic', name: 'Anthropic', fix: 'Sign in to Anthropic before you send.' }
    const first = held()
    let checks = 0
    mockSidecar({ 'setup.check': (params, real) => (checks++ === 0 ? first.call(params, () => Promise.resolve([login])) : real()) })
    render(<StudioApp />)
    await waitFor(() => expect(screen.getByTestId('model-picker').textContent).toBe('Opus 5.5'))
    type('A clip')
    showBuildOptions()
    fireEvent.click(screen.getByTestId('model-picker'))
    fireEvent.click(within(screen.getByRole('menu', { name: 'Lead models' })).getByText('GPT 6.1 Sol'))
    await waitFor(() => expect((screen.getByTestId('send') as HTMLButtonElement).disabled).toBe(false))
    await first.release()
    await pause(50)
    expect(screen.queryByTestId('setup-needed')).toBeNull()
    expect((screen.getByTestId('send') as HTMLButtonElement).disabled).toBe(false)
  })

  it('keeps Send off until the first saved state arrives, then sends the start picture it brings back with the text typed before it', async () => {
    let answerState: () => void = () => {}
    mockSidecar(
      {
        'state.get': (_, real) => {
          const before = real()
          return new Promise((resolve) => (answerState = () => resolve(before)))
        },
      },
      [projectB],
      { new: { text: '', attachments: ['/Users/me/a.jpg'] } },
    )
    render(<StudioApp />)
    fireEvent.click(screen.getByRole('button', { name: 'Search designs' }))
    await screen.findByText('Engine 1.2.3')
    type('A clip')
    expect((screen.getByTestId('send') as HTMLButtonElement).disabled).toBe(true)
    await act(async () => answerState())
    expect(screen.getByTestId('attachments').textContent).toContain('a.jpg')
    fireEvent.click(screen.getByTestId('send'))
    await waitFor(() => expect(sends()).toHaveLength(1))
    expect(last(saves())).toEqual({ key: 'new', text: 'A clip', attachments: ['/Users/me/a.jpg'] })
    expect(sends()).toEqual([{ key: 'new', rev: draftRevs, pair: {}, engine: 'manifold' }])
  })

  it("starts the start screen's helper at the newest Astra, sends its pick with the first message only, and saves a project's own pick", async () => {
    const astra = { provider: 'openai-codex', modelId: 'gpt-6-astra', name: 'Astra', defaultHelper: true }
    mockSidecar({
      'state.get': (_, real) => real().then((state) => ({ ...(state as AppState), settings: { ...(state as AppState).settings, astra: true } })),
      'models.list': () => Promise.resolve([...models, astra]),
    })
    render(<StudioApp />)
    const helper = () => screen.getByTestId('helper-picker')
    const pick = (name: string) => {
      showBuildOptions()
      fireEvent.click(helper())
      fireEvent.click(within(screen.getByRole('menu', { name: 'Helper models' })).getByText(name))
    }
    await waitFor(() => expect(helper().textContent).toBe('Astra'))
    pick('No helper')
    expect(helper().textContent).toBe('None')
    type('A clip')
    await waitFor(() => expect((screen.getByTestId('send') as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(screen.getByTestId('send'))
    await waitFor(() => expect(sends()).toHaveLength(1))
    expect(sends()).toEqual([{ key: 'new', rev: draftRevs, pair: { helper: null }, engine: 'manifold' }])

    await waitFor(() => expect(openTitle()).toBe('A clip'))
    expect(helper().textContent).toBe('None')
    pick('Astra')
    await waitFor(() => expect(helper().textContent).toBe('Astra'))
    expect(sidecarCalls('projects.setHelper')).toEqual([{ project: made.id, model: { provider: astra.provider, modelId: astra.modelId } }])

    fireEvent.click(screen.getByTestId('new-project'))
    expect(helper().textContent).toBe('Astra')
  }, 10_000)

  it('shows the start helper as the default until the model list says which, and lets No helper be picked before it', async () => {
    mockSidecar({
      'state.get': (_, real) => real().then((state) => ({ ...(state as AppState), settings: { ...(state as AppState).settings, astra: true } })),
      'models.list': () => new Promise(() => {}),
    })
    render(<StudioApp />)
    const helper = () => screen.getByTestId('helper-picker') as HTMLButtonElement
    await waitFor(() => expect(helper().textContent).toBe('Default'))
    expect(helper().disabled).toBe(false)
    showBuildOptions()
    fireEvent.click(helper())
    fireEvent.click(within(screen.getByRole('menu', { name: 'Helper models' })).getByText('No helper'))
    expect(helper().textContent).toBe('None')
    type('A clip')
    await waitFor(() => expect((screen.getByTestId('send') as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(screen.getByTestId('send'))
    await waitFor(() => expect(sends()).toHaveLength(1))
    expect(sends()).toEqual([{ key: 'new', rev: draftRevs, pair: { helper: null }, engine: 'manifold' }])
  })

  // A start screen send carries only a role picked there, and the sidecar takes each other role from what is saved when
  // it accepts the turn: the default lead and the Astra default, whatever the window showed.
  it.each([
    { shown: 'Astra', astra: true },
    { shown: 'None', astra: false },
  ])('leaves the default helper the start screen shows to the saved setting: $shown', async ({ shown, astra }) => {
    mockSidecar({
      'state.get': (_, real) => real().then((state) => ({ ...(state as AppState), settings: { ...(state as AppState).settings, astra } })),
      'models.list': () => Promise.resolve([...models, { provider: 'openai-codex', modelId: 'gpt-6-astra', name: 'Astra', defaultHelper: true }]),
    })
    render(<StudioApp />)
    await waitFor(() => expect(screen.getByTestId('helper-picker').textContent).toBe(shown))
    type('A clip')
    await waitFor(() => expect((screen.getByTestId('send') as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(screen.getByTestId('send'))
    await waitFor(() => expect(sends()).toHaveLength(1))
    expect(sends()).toEqual([{ key: 'new', rev: draftRevs, pair: {}, engine: 'manifold' }])
  })

  // The five ways a pick and a send raced before a send carried its own roles (#373). Each now holds by construction:
  // the send carries the roles shown when Send was pressed, and never waits on a save.
  describe('a send and the role picks around it', () => {
    const sonnet = { provider: 'anthropic', modelId: 'claude-sonnet-5-5' }
    const opus = { provider: 'anthropic', modelId: 'claude-opus-5-5' }
    const pickHelper = (name: string) => {
      showBuildOptions()
      fireEvent.click(screen.getByTestId('helper-picker'))
      fireEvent.click(within(screen.getByRole('menu', { name: 'Helper models' })).getByText(name))
    }
    const openA = async () => {
      fireEvent.click(await projectList().findByText('Project A'))
      await waitFor(() => expect(openTitle()).toBe('Project A'))
    }
    const sendShown = async (text: string) => {
      type(text)
      await waitFor(() => expect((screen.getByTestId('send') as HTMLButtonElement).disabled).toBe(false))
      fireEvent.click(screen.getByTestId('send'))
    }

    it('sends from the chat where Send was pressed, while a pick in it is still saving', async () => {
      mockSidecar({ 'projects.setHelper': () => new Promise(() => {}) }, [projectA, projectB])
      render(<StudioApp />)
      await openA()
      pickHelper('Sonnet 5.5')
      await sendShown('A clip')
      fireEvent.click(projectList().getByText('Project B'))
      await waitFor(() => expect(sends()).toHaveLength(1))
      expect(sends()[0]).toMatchObject({ key: projectA.id, pair: { helper: sonnet } })
      expect(sends()[0]?.pair).toEqual({ helper: sonnet })
    })

    it('sends with the helper picked just before Send, while an earlier pick is still saving', async () => {
      mockSidecar({ 'projects.setHelper': () => new Promise(() => {}) }, [projectA, projectB])
      render(<StudioApp />)
      await openA()
      pickHelper('Sonnet 5.5')
      pickHelper('No helper')
      await sendShown('A clip')
      await waitFor(() => expect(sends()).toHaveLength(1))
      expect(sends()[0]?.pair).toEqual({ helper: null })
    })

    it('keeps the message on the roles shown at Send when that pick fails to save afterwards', async () => {
      let failPick: () => void = () => {}
      mockSidecar({ 'projects.setHelper': () => new Promise((_, reject) => (failPick = () => reject(new Error(LOST)))) }, [{ ...projectA, helper: sonnet }, projectB])
      render(<StudioApp />)
      await openA()
      pickHelper('No helper')
      await sendShown('A clip')
      await waitFor(() => expect(sends()).toHaveLength(1))
      await act(async () => failPick())
      await waitFor(() => expect(screen.getByRole('alert').textContent).toContain(LOST))
      expect(sends()[0]).toMatchObject({ pair: { helper: null } })
      // The pick that did not save gives way to the helper that stands.
      expect(screen.getByTestId('helper-picker').textContent).toBe('Sonnet 5.5')
    })

    it('sends a retry after a failed draft save with the roles shown at the retry', async () => {
      let failedOnce = false
      mockSidecar(
        {
          'projects.setHelper': () => new Promise(() => {}),
          'drafts.set': (_, real) => (failedOnce ? real() : ((failedOnce = true), Promise.reject(new Error(LOST)))),
        },
        [{ ...projectA, helper: sonnet }, projectB],
      )
      render(<StudioApp />)
      await openA()
      pickHelper('No helper')
      await sendShown('A clip')
      await waitFor(() => expect(screen.getByRole('alert').textContent).toContain(LOST))
      expect(sends()).toEqual([])
      fireEvent.click(screen.getByTestId('send'))
      await waitFor(() => expect(sends()).toHaveLength(1))
      expect(sends()[0]).toMatchObject({ pair: { helper: null } })
    })

    it('sends the newest pick when an older save of the same value lands before it (No helper, Sonnet, No helper)', async () => {
      const answers: (() => void)[] = []
      mockSidecar({ 'projects.setHelper': (_, real) => new Promise((resolve) => answers.push(() => resolve(real()))) }, [{ ...projectA, helper: sonnet }, projectB])
      render(<StudioApp />)
      await openA()
      pickHelper('No helper')
      pickHelper('Sonnet 5.5')
      pickHelper('No helper')
      await waitFor(() => expect(answers).toHaveLength(1))
      await act(async () => answers[0]())
      await waitFor(() => expect(answers).toHaveLength(2))
      await act(async () => answers[1]())
      // The last save is still on its way: the newest pick still shows, and Send carries it.
      expect(screen.getByTestId('helper-picker').textContent).toBe('None')
      await sendShown('A clip')
      await waitFor(() => expect(sends()).toHaveLength(1))
      expect(sends()[0]).toMatchObject({ pair: { helper: null } })
    }, 10_000)

    it('keeps a start screen helper picked while the first send was on its way for the next chat', async () => {
      let answerSend: () => void = () => {}
      mockSidecar({ 'chat.send': (_, real) => new Promise((resolve) => (answerSend = () => resolve(real()))) })
      render(<StudioApp />)
      const helper = () => screen.getByTestId('helper-picker')
      await waitFor(() => expect(helper().textContent).toBe('None'))
      pickHelper('No helper')
      type('A clip')
      await waitFor(() => expect((screen.getByTestId('send') as HTMLButtonElement).disabled).toBe(false))
      fireEvent.click(screen.getByTestId('send'))
      await waitFor(() => expect(sends()).toHaveLength(1))
      pickHelper('Sonnet 5.5')
      await act(async () => answerSend())
      await waitFor(() => expect(openTitle()).toBe('A clip'))
      fireEvent.click(screen.getByTestId('new-project'))
      expect(helper().textContent).toBe('Sonnet 5.5')
    })

    it('quits only once the picks made while it waits are saved too', async () => {
      const answers: (() => void)[] = []
      mockSidecar({ 'projects.setHelper': (_, real) => new Promise((resolve) => answers.push(() => resolve(real()))) }, [projectA, projectB])
      render(<StudioApp />)
      await openA()
      pickHelper('Sonnet 5.5')
      await waitFor(() => expect(answers).toHaveLength(1))
      await act(async () => listeners.flush.forEach((listener) => listener({ payload: null })))
      pickHelper('No helper')
      pickHelper('GPT 6.1 Sol')
      const flushed = () => invokeMock.mock.calls.some(([command]) => command === 'studio_flushed')
      await act(async () => answers[0]())
      await waitFor(() => expect(answers).toHaveLength(2))
      await act(async () => answers[1]())
      await waitFor(() => expect(answers).toHaveLength(3))
      await pause(50)
      expect(flushed()).toBe(false)
      await act(async () => answers[2]())
      await waitFor(() => expect(flushed()).toBe(true))
      expect(sidecarCalls('projects.setHelper').map((call) => call.model)).toEqual([sonnet, null, { provider: 'openai-codex', modelId: 'gpt-6.1-sol' }])
    }, 10_000)

    it("sends a new chat's next message on a role a paired phone saved before the start reply came", async () => {
      let answerSend: () => void = () => {}
      mockSidecar({ 'chat.send': (params, real) => (params.key === 'new' ? new Promise((resolve) => (answerSend = () => resolve(real()))) : real()) })
      render(<StudioApp />)
      await sendShown('A clip')
      await waitFor(() => expect(sends()).toHaveLength(1))
      await emit({ type: 'project', project: { ...made, helper: sonnet, roles: 1 } })
      await act(async () => answerSend())
      await waitFor(() => expect(openTitle()).toBe('A clip'))
      expect(screen.getByTestId('helper-picker').textContent).toBe('Sonnet 5.5')
      await sendShown('A lid')
      await waitFor(() => expect(sends()).toHaveLength(2))
      // The window shows the role the phone saved, and leaves it to the sidecar, which runs its saved roles.
      expect(sends()[1]).toMatchObject({ key: made.id, pair: {} })
    })

    it('quits only once the picks made while a draft save held it are saved too', async () => {
      const save = held()
      const answers: (() => void)[] = []
      mockSidecar({ 'drafts.set': save.call, 'projects.setHelper': (_, real) => new Promise((resolve) => answers.push(() => resolve(real()))) }, [projectA, projectB])
      render(<StudioApp />)
      await openA()
      type('a hook')
      await act(async () => listeners.flush.forEach((listener) => listener({ payload: null })))
      await waitFor(() => expect(saves(projectA.id).length).toBeGreaterThan(0))
      pickHelper('Sonnet 5.5')
      pickHelper('No helper')
      await save.release()
      await waitFor(() => expect(answers).toHaveLength(1))
      await act(async () => answers[0]())
      await waitFor(() => expect(answers).toHaveLength(2))
      await pause(50)
      const flushed = () => invokeMock.mock.calls.some(([command]) => command === 'studio_flushed')
      expect(flushed()).toBe(false)
      await act(async () => answers[1]())
      await waitFor(() => expect(flushed()).toBe(true))
    }, 10_000)

    it('saves text typed while a quit waits for a role save that joined while it saved the drafts', async () => {
      const draft = held()
      const answers: (() => void)[] = []
      mockSidecar({ 'drafts.set': draft.call, 'projects.setHelper': (_, real) => new Promise((resolve) => answers.push(() => resolve(real()))) }, [projectA, projectB])
      render(<StudioApp />)
      await openA()
      type('a hook')
      await act(async () => listeners.flush.forEach((listener) => listener({ payload: null })))
      await waitFor(() => expect(saves(projectA.id).length).toBeGreaterThan(0))
      pickHelper('Sonnet 5.5')
      await draft.release()
      await waitFor(() => expect(answers).toHaveLength(1))
      type('a hook and a lid')
      await act(async () => answers[0]())
      await pause(50)
      // The text typed while the quit waited is saved before the window says it may close.
      const order = invokeMock.mock.calls.flatMap(([command, args]) =>
        command === 'studio_flushed' ? ['flushed'] : command === 'sidecar' && args.method === 'drafts.set' && args.params.text === 'a hook and a lid' ? ['saved'] : [],
      )
      expect(order).toEqual(['saved'])
      await draft.release()
      await waitFor(() => expect(invokeMock.mock.calls.some(([command]) => command === 'studio_flushed')).toBe(true))
    })

    it('calls a quit off when a role pick fails to save while the quit saves the drafts', async () => {
      const draft = held()
      let failPick: () => void = () => {}
      mockSidecar({ 'drafts.set': draft.call, 'projects.setHelper': () => new Promise((_, reject) => (failPick = () => reject(new Error(LOST)))) }, [projectA, projectB])
      render(<StudioApp />)
      await openA()
      type('a hook')
      await act(async () => listeners.flush.forEach((listener) => listener({ payload: null })))
      await waitFor(() => expect(saves(projectA.id).length).toBeGreaterThan(0))
      pickHelper('Sonnet 5.5')
      await waitFor(() => expect(sidecarCalls('projects.setHelper')).toHaveLength(1))
      await act(async () => failPick())
      await draft.release()
      const said = (command: string) => invokeMock.mock.calls.some(([name]) => name === command)
      await waitFor(() => expect(said('studio_flush_failed')).toBe(true))
      expect(said('studio_flushed')).toBe(false)
    })

    it('calls a quit off when a role pick it waits for fails to save', async () => {
      let failPick: () => void = () => {}
      mockSidecar({ 'projects.setHelper': () => new Promise((_, reject) => (failPick = () => reject(new Error(LOST)))) }, [projectA, projectB])
      render(<StudioApp />)
      await openA()
      pickHelper('Sonnet 5.5')
      await waitFor(() => expect(sidecarCalls('projects.setHelper')).toHaveLength(1))
      await act(async () => listeners.flush.forEach((listener) => listener({ payload: null })))
      await act(async () => failPick())
      const said = (command: string) => invokeMock.mock.calls.some(([name]) => name === command)
      await waitFor(() => expect(said('studio_flush_failed')).toBe(true))
      expect(said('studio_flushed')).toBe(false)
    })

    it('sends on a role a paired phone saved while the saved state read at launch was on its way', async () => {
      let answerState: () => void = () => {}
      let reads = 0
      mockSidecar({ 'state.get': (_, real) => (++reads === 1 ? new Promise((resolve) => (answerState = () => resolve(real()))) : real()) }, [projectA, projectB])
      render(<StudioApp />)
      await waitFor(() => expect(reads).toBe(1))
      await emit({ type: 'project', project: { ...projectA, helper: sonnet, roles: 1 } })
      await act(async () => answerState())
      await openA()
      expect(screen.getByTestId('helper-picker').textContent).toBe('Sonnet 5.5')
      await sendShown('A clip')
      await waitFor(() => expect(sends()).toHaveLength(1))
      // The window shows the saved role, and leaves it to the sidecar, which runs its saved roles.
      expect(sends()[0]).toEqual(expect.objectContaining({ key: projectA.id, pair: {} }))
    })

    // A chat's roles reach the window three ways, a saved state read, a project event, and a send's reply, in any order.
    // Whatever way each of three saves came, and in whatever order, the chat ends on the newest.
    const updates = [
      { roles: 1, helper: sonnet, shown: 'Sonnet 5.5' },
      { roles: 2, helper: { provider: 'openai-codex', modelId: 'gpt-6.1-sol' }, shown: 'GPT 6.1 Sol' },
      { roles: 3, helper: opus, shown: 'Opus 5.5' },
    ]
    const orders = <T,>(items: T[]): T[][] => (items.length <= 1 ? [items] : items.flatMap((item, i) => orders([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [item, ...rest])))
    const sources = ['read', 'event', 'reply'] as const
    it.each(
      orders([0, 1, 2]).flatMap((saves) =>
        orders([...sources]).map((arrival) => ({
          name: `${sources.map((source, i) => `${source} ${updates[saves[i] ?? 0]?.roles}`).join(', ')}; arrive ${arrival.join(', ')}`,
          carried: Object.fromEntries(sources.map((source, i) => [source, updates[saves[i] ?? 0]])),
          arrival,
        })),
      ),
    )('ends on the newest roles: $name', async ({ carried, arrival }) => {
      const at = (source: (typeof sources)[number]) => ({ ...projectA, ...carried[source] })
      let reads = 0
      let answerRead: () => void = () => {}
      let answerReply: () => void = () => {}
      mockSidecar(
        {
          'state.get': (_, real) => {
            reads += 1
            if (reads === 1) return real().then((state) => ({ ...(state as AppState), importBlocked: '/Users/me/Documents/Materialize 3D' }))
            if (reads > 2) return real()
            return new Promise((resolve) => (answerRead = () => resolve(real().then((state) => ({ ...(state as AppState), projects: [at('read'), projectB] })))))
          },
          'legacy.import': () => Promise.resolve({ imported: 0, blocked: null }),
          'chat.send': () => new Promise((resolve) => (answerReply = () => resolve({ project: at('reply') }))),
        },
        [projectA, projectB],
      )
      render(<StudioApp />)
      await openA()
      await sendShown('A clip')
      await waitFor(() => expect(sends()).toHaveLength(1))
      fireEvent.click(await screen.findByText('Try again'))
      await waitFor(() => expect(reads).toBe(2))
      const deliver = { read: () => answerRead(), reply: () => answerReply(), event: () => listeners.sidecar.forEach((listener) => listener({ payload: { type: 'project', project: at('event') } })) }
      for (const source of arrival) {
        await act(async () => deliver[source]())
        await pause(0)
      }
      await waitFor(() => expect(screen.getByTestId('helper-picker').textContent).toBe('Opus 5.5'))
    }, 10_000)

    it('leaves a role saved just before the engine stopped, whose event never came, to the sidecar', async () => {
      const store = mockSidecar({}, [projectA, projectB])
      render(<StudioApp />)
      await openA()
      // A phone saved Sonnet, and the engine stopped before it said so.
      store.projects = store.projects.map((p) => (p.id === projectA.id ? { ...p, helper: sonnet, roles: 1 } : p))
      await emit({ type: 'engine', state: 'restarting' })
      await emit({ type: 'ready', version: '1.2.3' })
      await sendShown('A clip')
      await waitFor(() => expect(sends()).toHaveLength(1))
      // The window carries no role it did not pick, so the sidecar runs the helper it saved.
      expect(sends()[0]).toEqual(expect.objectContaining({ key: projectA.id, pair: {} }))
    })

    it("reads the projects' status no more when a send's reply brings the chat back unchanged", async () => {
      mockSidecar({}, [projectA, projectB])
      render(<StudioApp />)
      await openA()
      await pause(50)
      const before = sidecarCalls('projects.status').length
      await sendShown('A clip')
      await waitFor(() => expect(sends()).toHaveLength(1))
      await pause(50)
      expect(sidecarCalls('projects.status')).toHaveLength(before)
    })

    // A chat send carries a pick whose save the window has not heard back from, and nothing for the other roles, which
    // the sidecar runs as saved. So a saved role the window missed, from a phone or a lost event, never goes out stale,
    // whatever the engine did: no restart, a click Rust holds before ready, a recovery read still out, or one that failed.
    const restarts = ['none', 'click before ready', 'read still out', 'read failed'] as const
    it.each([false, true].flatMap((picked) => [false, true].flatMap((changed) => restarts.map((restart) => ({ picked, changed, restart })))))(
      'carries only a pending pick: picked $picked, saved elsewhere $changed, restart $restart',
      async ({ picked, changed, restart }) => {
        let reads = 0
        const store = mockSidecar(
          {
            'projects.setHelper': () => new Promise(() => {}),
            'state.get': (_, real) => {
              reads += 1
              if (reads === 1 || restart === 'none') return real()
              return restart === 'read failed' ? Promise.reject(new Error(LOST)) : new Promise(() => {})
            },
          },
          [projectA, projectB],
        )
        render(<StudioApp />)
        await openA()
        if (picked) pickHelper('Sonnet 5.5')
        // A phone saved a helper, and its event never came.
        if (changed) store.projects = store.projects.map((p) => (p.id === projectA.id ? { ...p, helper: { provider: 'openai-codex', modelId: 'gpt-6.1-sol' }, roles: 1 } : p))
        if (restart !== 'none') await emit({ type: 'engine', state: 'restarting' })
        if (restart === 'read still out' || restart === 'read failed') await emit({ type: 'ready', version: '1.2.3' })
        await sendShown('A clip')
        await waitFor(() => expect(sends()).toHaveLength(1))
        expect(sends()[0]?.pair).toEqual(picked ? { helper: sonnet } : {})
      },
    )

    it('leaves a default lead saved just before the engine stopped, whose reply never came, to the sidecar', async () => {
      mockSidecar({ 'settings.set': (_, real) => real().then(() => Promise.reject(new Error(LOST))) })
      render(<StudioApp />)
      await waitFor(() => expect(screen.getByTestId('model-picker').textContent).toBe('Opus 5.5'))
      showBuildOptions()
      fireEvent.click(screen.getByTestId('model-picker'))
      fireEvent.click(within(screen.getByRole('menu', { name: 'Lead models' })).getByText('Sonnet 5.5'))
      await waitFor(() => expect(screen.getByRole('alert').textContent).toContain(LOST))
      await emit({ type: 'engine', state: 'restarting' })
      await emit({ type: 'ready', version: '1.2.3' })
      await sendShown('A clip')
      await waitFor(() => expect(sends()).toHaveLength(1))
      // The lead whose save lost its answer is not a pick the window still holds, so the sidecar's saved default leads.
      expect(sends()[0]).toEqual(expect.objectContaining({ key: 'new', pair: {} }))
    }, 10_000)

    it('shows and sends a saved pick when its save answers before its project event comes', async () => {
      const store = mockSidecar(
        {
          // The save lands and answers, and its event is still on its way.
          'projects.setHelper': (params) => {
            store.projects = store.projects.map((p) => (p.id === params.project ? { ...p, helper: params.model as typeof sonnet, roles: p.roles + 1 } : p))
            return Promise.resolve(store.projects.find((p) => p.id === params.project))
          },
        },
        [projectA, projectB],
      )
      render(<StudioApp />)
      await openA()
      pickHelper('Sonnet 5.5')
      await waitFor(() => expect(sidecarCalls('projects.setHelper')).toHaveLength(1))
      await pause(50)
      expect(screen.getByTestId('helper-picker').textContent).toBe('Sonnet 5.5')
      await sendShown('A clip')
      await waitFor(() => expect(sends()).toHaveLength(1))
      expect(sends()[0]?.pair).toEqual({})
    }, 10_000)

    it('runs a message on the roles saved before Send, and the next one on a pick made right after it', async () => {
      // The sidecar takes a role the send leaves out from what is saved when it accepts the turn, which it does only when
      // the send's answer goes out. This one records the helper each turn ran.
      const turns: (typeof sonnet | null)[] = []
      let accept: () => void = () => {}
      const store = mockSidecar(
        {
          'chat.send': (params, real) =>
            new Promise((resolve) => {
              accept = () => {
                const pair = params.pair as { helper?: typeof sonnet | null }
                turns.push(pair.helper === undefined ? (store.projects.find((p) => p.id === params.key)?.helper ?? null) : pair.helper)
                resolve(real())
              }
            }),
        },
        [projectA, projectB],
      )
      render(<StudioApp />)
      await openA()
      await sendShown('A clip')
      await waitFor(() => expect(sends()).toHaveLength(1))
      pickHelper('Sonnet 5.5')
      await pause(50)
      await act(async () => accept())
      await waitFor(() => expect(sidecarCalls('projects.setHelper')).toHaveLength(1))
      await waitFor(() => expect(screen.getByTestId('helper-picker').textContent).toBe('Sonnet 5.5'))
      await sendShown('A lid')
      await waitFor(() => expect(sends()).toHaveLength(2))
      await act(async () => accept())
      expect(turns).toEqual([null, sonnet])
    }, 10_000)

    it('lets a chat clear a retired helper with No helper when the model list is not there', async () => {
      const astra = { provider: 'openai-codex', modelId: 'gpt-6-astra' }
      const retired = { kind: 'model', fix: 'Astra was retired. Pick another helper, or none.', retired: { role: 'helper', model: astra, replacement: null } }
      let fixed = false
      mockSidecar(
        {
          'models.list': () => Promise.reject(new Error(LOST)),
          'setup.check': () => Promise.resolve(fixed ? [] : [retired]),
          'projects.setHelper': (params, real) => ((fixed = params.model === null), real()),
        },
        [{ ...projectA, helper: astra }, projectB],
      )
      render(<StudioApp />)
      await openA()
      const helper = await screen.findByTestId('helper-picker')
      fireEvent.click(helper)
      fireEvent.click(within(screen.getByRole('menu', { name: 'Helper models' })).getByText('No helper'))
      await waitFor(() => expect(sidecarCalls('projects.setHelper')).toEqual([{ project: projectA.id, model: null }]))
      type('A clip')
      await waitFor(() => expect((screen.getByTestId('send') as HTMLButtonElement).disabled).toBe(false))
    })

    it('leaves a message already on its way alone when a role is picked after Send', async () => {
      mockSidecar({ 'chat.send': () => new Promise(() => {}) }, [projectA, projectB])
      render(<StudioApp />)
      await openA()
      await sendShown('A clip')
      await waitFor(() => expect(sends()).toHaveLength(1))
      pickHelper('Sonnet 5.5')
      // The pick shows at once, and its save waits for the send's answer, so the sidecar never takes it for this turn.
      expect(screen.getByTestId('helper-picker').textContent).toBe('Sonnet 5.5')
      await pause(50)
      expect(sidecarCalls('projects.setHelper')).toHaveLength(0)
      expect(sends()[0]?.pair).toEqual({})
    })
  })

  it('never brings back a sent start picture from a saved state that was read before the send', async () => {
    let reads = 0
    let answerLate: () => void = () => {}
    mockSidecar(
      {
        'state.get': (_, real) => {
          // macOS keeps the old chats from the app at first, so the window offers to import them again.
          if (++reads === 1) return real().then((state) => ({ ...(state as object), importBlocked: '/Users/me/Documents/Materialize 3D' }))
          if (reads !== 2) return real()
          // The state the import retry reads now, answered only after the send went through.
          const before = real()
          return new Promise((resolve) => (answerLate = () => resolve(before)))
        },
        'legacy.import': () => Promise.resolve({ imported: 0, blocked: null }),
      },
      [projectB],
      { new: { text: '', attachments: ['/Users/me/pic.jpg'] } },
    )
    render(<StudioApp />)
    await waitFor(() => expect(screen.getByTestId('attachments').textContent).toContain('pic.jpg'))
    fireEvent.click(await screen.findByText('Try again'))
    await waitFor(() => expect(reads).toBe(2))
    fireEvent.click(screen.getByTestId('send'))
    await waitFor(() => expect(openTitle()).toBe('A clip'))
    await act(async () => answerLate())
    fireEvent.click(screen.getByTestId('new-project'))
    expect(screen.queryByTestId('attachments')).toBeNull()
  })

  it('keeps the app open and says why when a draft still cannot be saved at a quit', async () => {
    mockSidecar(
      { 'drafts.set': (params, real) => (params.key === projectA.id ? Promise.reject('The engine stopped.') : real()) },
      [projectA, projectB],
    )
    render(<StudioApp />)
    fireEvent.click(await projectList().findByText('Project A'))
    await waitFor(() => expect(openTitle()).toBe('Project A'))
    // The quit tries the save again after each 3 s pause, so the clock is faked from here on.
    vi.useFakeTimers()
    type('a hook')
    await act(async () => listeners.flush.forEach((listener) => listener({ payload: null })))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3 * 3000)
    })
    const said = (command: string) => invokeMock.mock.calls.some(([name]) => name === command)
    expect(said('studio_flush_failed')).toBe(true)
    expect(said('studio_flushed')).toBe(false)
    expect(screen.getByRole('alert').textContent).toContain('could not be saved')
  })

  it('tells Rust at once that it is saving when a quit asks, so Rust holds the quit until the window is done', async () => {
    const save = held()
    mockSidecar({ 'drafts.set': save.call })
    render(<StudioApp />)
    fireEvent.click(await projectList().findByText('Project B'))
    await openRow()
    type('half a thought')
    await act(async () => listeners.flush.forEach((listener) => listener({ payload: null })))
    const said = (command: string) => invokeMock.mock.calls.some(([name]) => name === command)
    expect(said('studio_flush_started')).toBe(true)
    expect(said('studio_flushed')).toBe(false)
    await save.release()
    await waitFor(() => expect(said('studio_flushed')).toBe(true))
  })

  it('reads the saved state again when the engine comes back, if the first read failed', async () => {
    let reads = 0
    mockSidecar({ 'state.get': (_, real) => (++reads === 1 ? Promise.reject('The engine stopped.') : real()) }, [projectA, projectB])
    render(<StudioApp />)
    await waitFor(() => expect(reads).toBe(1))
    expect(projectList().queryByText('Project A')).toBeNull()
    await emit({ type: 'ready', version: '1.2.3' })
    expect(await projectList().findByText('Project A')).toBeTruthy()
  })

  it('reads the open chat again when the engine starts again, so a turn that ended before the crash shows as ended', async () => {
    let opens = 0
    mockSidecar({
      'chat.open': (params) => {
        opens += 1
        return Promise.resolve(view(String(params.project), opens === 1 ? { running: true, seq: 1 } : { running: false, seq: 5 }))
      },
    })
    render(<StudioApp />)
    fireEvent.click(await projectList().findByText('Project B'))
    await screen.findByTestId('working')
    await emit({ type: 'engine', state: 'restarting' })
    await emit({ type: 'ready', version: '1.2.3' })
    await waitFor(() => expect(screen.queryByTestId('working')).toBeNull())
    expect(sidecarCalls('chat.open')).toHaveLength(2)
  })

  it.each(['load error', 'unrelated error'])('recovers from an engine reload failure with a current %s', async (shownError) => {
    const recovery = held()
    let opens = 0
    let checkFails = false
    mockSidecar({
      // The check that the second engine start asks for fails, for an error that has nothing to do with the chat.
      'setup.check': (_, real) => (checkFails ? Promise.reject('The check failed.') : real()),
      'chat.open': (params) => {
        const project = String(params.project)
        switch (++opens) {
          case 1:
            return Promise.resolve(view(project, { entries: [{ id: 1, kind: 'assistant', model: settings.model, text: 'The chat is open.', calls: [] }] }))
          case 2:
            return Promise.reject('The chat could not be loaded.')
          case 3:
            return recovery.call(params, () => Promise.resolve(view(project, {
              entries: [{ id: 2, kind: 'assistant', model: settings.model, text: 'The recovered clip is ready.', calls: [] }], seq: 3,
            })))
          default:
            return Promise.reject('An extra chat load started.')
        }
      },
    })
    render(<StudioApp />)
    const sidebar = projectList()
    fireEvent.click(await sidebar.findByText('Project B'))
    await screen.findByText('The chat is open.')
    await emit({ type: 'ready', version: '1.2.3' })
    expect((await screen.findByRole('alert')).textContent).toContain('The chat could not be loaded.')
    checkFails = shownError === 'unrelated error'
    await emit({ type: 'ready', version: '1.2.3' })

    await recovery.release()
    expect(await screen.findByText('The recovered clip is ready.')).toBeTruthy()
    if (shownError === 'load error') expect(screen.queryByRole('alert')).toBeNull()
    else expect(screen.getByRole('alert').textContent).toContain('The check failed.')
    fireEvent.click(sidebar.getByText('Project B'))
    expect(sidecarCalls('chat.open')).toHaveLength(3)
  })

  it('shows the code a device sign-in asks for, with its page', async () => {
    mockSidecar()
    render(<StudioApp />)
    await projectList().findByText('Project B')
    await emit({ type: 'login', provider: 'openai-codex', step: 'open', url: 'https://auth.openai.com/codex/device', code: 'ABCD-1234' })
    const ask = screen.getByTestId('sign-in')
    expect(ask.textContent).toContain('ABCD-1234')
    expect(ask.textContent).toContain('https://auth.openai.com/codex/device')
    await emit({ type: 'login', provider: 'openai-codex', step: 'done' })
    expect(screen.queryByTestId('sign-in')).toBeNull()
  })

  it('answers what a sign-in asks in the window: a choice by its id, and typed text', async () => {
    mockSidecar()
    render(<StudioApp />)
    await projectList().findByText('Project B')
    await emit({ type: 'login', provider: 'anthropic', step: 'ask', kind: 'select', message: 'Which account?', options: [{ id: 'max', label: 'Claude Max' }] })
    fireEvent.click(screen.getByText('Claude Max'))
    await emit({ type: 'login', provider: 'anthropic', step: 'ask', kind: 'manual_code', message: 'Paste the code' })
    fireEvent.change(screen.getByLabelText('Paste the code'), { target: { value: 'code#state' } })
    fireEvent.click(screen.getByText('Answer'))
    await waitFor(() =>
      expect(sidecarCalls('auth.answer')).toEqual([
        { provider: 'anthropic', text: 'max' },
        { provider: 'anthropic', text: 'code#state' },
      ]),
    )
    expect(screen.queryByTestId('sign-in')).toBeNull()
  })

  it('opens Build options without losing the draft and returns focus on Escape', async () => {
    mockSidecar()
    render(<StudioApp />)
    type('A clip')
    const options = screen.getByRole('button', { name: 'Build options', expanded: false })
    expect(screen.queryByRole('radiogroup', { name: 'Engine' })).toBeNull()
    fireEvent.click(options)
    expect(screen.getByRole('radiogroup', { name: 'Engine' })).toBeTruthy()
    const lead = await screen.findByRole('button', { name: 'Lead: Opus 5.5' })
    expect(screen.getByRole('button', { name: /^Helper:/ })).toBeTruthy()
    fireEvent.click(lead)
    const choice = screen.getByRole('menuitemradio', { name: 'Sonnet 5.5' })
    choice.focus()
    fireEvent.keyDown(choice, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    expect(options.getAttribute('aria-expanded')).toBe('true')
    expect(document.activeElement).toBe(lead)
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    expect(options.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(options)
    expect(prompt().value).toBe('A clip')
  })

  it('shows Model ready on both Start and Designs for the same unsliced part', async () => {
    const status = { running: false, printed: false, printFiles: 0, parts: 1, lastMs: 10 }
    mockSidecar({ 'projects.status': () => Promise.resolve({ [projectA.id]: status }) }, [projectA], {}, {
      [projectA.id]: [{ rel: 'part.stl', size: 12, modifiedMs: 10 }],
    })
    render(<StudioApp />)
    const recent = await screen.findByTestId(`recent-${projectA.id}`)
    await waitFor(() => expect(recent.textContent).toContain('Model ready'))
    fireEvent.click(screen.getByRole('button', { name: 'Designs' }))
    expect(screen.getByTitle(projectA.title).textContent).toContain('Model ready')
  })

  it('filters real design states, shows only agent previews and carries the draft back to Start', async () => {
    const status = { running: false, printed: false, printFiles: 0, parts: 1, lastMs: 10 }
    mockSidecar({
      'projects.status': () => Promise.resolve({
        [projectA.id]: status,
        [projectB.id]: { ...status, printFiles: 1 },
      }),
    }, [projectA, projectB], {}, {
      [projectA.id]: [{ rel: 'build/preview.png', size: 1, modifiedMs: 2 }, { rel: 'refs/photo.png', size: 1, modifiedMs: 3 }],
    })
    render(<StudioApp />)
    type('A clip')
    fireEvent.click(screen.getByRole('button', { name: 'Designs' }))
    const list = within(screen.getByRole('region', { name: 'Designs' }))
    const model = await list.findByRole('button', { name: 'Model ready 1' })
    expect(list.getByRole('button', { name: 'All 2' }).getAttribute('aria-pressed')).toBe('true')
    expect(list.getByRole('button', { name: 'Ready to print 1' })).toBeTruthy()
    expect(list.getByTitle(projectB.title).textContent).toContain('1 part · 1 print file')
    fireEvent.click(model)
    expect(list.queryByTitle(projectB.title)).toBeNull()
    await waitFor(() => expect(list.getByTitle(projectA.title).querySelector('img')?.getAttribute('src')).toBe(`m3dfile://${projectA.id}/build/preview.png?v=2`))
    expect(prompt().value).toBe('A clip')
    type('A desk clip')
    fireEvent.click(list.getByRole('button', { name: 'Room for one more. Start a new design. New project' }))
    expect(screen.getByTestId('start-screen')).toBeTruthy()
    expect(prompt().value).toBe('A desk clip')
  })

  it('keeps the new preview when a read from before a status change finishes last', async () => {
    let running = false
    mockSidecar({
      'projects.status': () => Promise.resolve({ [projectB.id]: { running, printed: false, printFiles: 0, parts: 1, lastMs: 1 } }),
    }, [projectB])
    render(<StudioApp />)
    await waitFor(() => expect(screen.getByTestId(`recent-${projectB.id}`).textContent).toContain('draft'))
    const invoke = invokeMock.getMockImplementation()!
    const reads: ((files: ProjectFile[]) => void)[] = []
    invokeMock.mockImplementation((command: string, args: { project?: string }) =>
      command === 'studio_files' ? new Promise((resolve) => reads.push(resolve)) : invoke(command, args),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Designs' }))
    await waitFor(() => expect(reads).toHaveLength(1))
    running = true
    await emit({ type: 'chat', ...view(projectB.id, { running, seq: 2 }) })
    await waitFor(() => expect(reads).toHaveLength(2))
    const picture = () => screen.getByTitle(projectB.title).querySelector('img')?.getAttribute('src')
    await act(async () => reads[1]([{ rel: 'new.png', size: 1, modifiedMs: 2 }]))
    expect(picture()).toBe(`m3dfile://${projectB.id}/new.png?v=2`)
    await act(async () => reads[0]([{ rel: 'old.png', size: 1, modifiedMs: 1 }]))
    expect(picture()).toBe(`m3dfile://${projectB.id}/new.png?v=2`)
  })

  it('opens the existing filter from the top bar and returns to the draft', async () => {
    mockSidecar({}, [projectA, projectB])
    render(<StudioApp />)
    type('A clip')
    fireEvent.click(screen.getByRole('button', { name: 'Search designs' }))
    const field = screen.getByRole('searchbox')
    expect(document.activeElement).toBe(field)
    fireEvent.change(field, { target: { value: 'Project B' } })
    expect(await projectList().findByText('Project B')).toBeTruthy()
    expect(projectList().queryByText('Project A')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Designs' }))
    expect(screen.queryByRole('navigation', { name: 'Projects' })).toBeNull()
    expect(prompt().value).toBe('A clip')
  })

  it('fills the prompt from a suggestion, and offers the newest projects with their newest render and their status', async () => {
    const projectC = { id: '2026-11-06-c', conversation: 4, title: 'Project C', createdMs: 0, model: { provider: 'anthropic', modelId: 'claude-opus-5-5' }, helper: null, roles: 0, engine: 'manifold' } satisfies Project
    const projectD = { id: '2026-11-06-d', conversation: 5, title: 'Project D', createdMs: 0, model: { provider: 'anthropic', modelId: 'claude-opus-5-5' }, helper: null, roles: 0, engine: 'manifold' } satisfies Project
    const status = (lastMs: number, more: object = {}) => ({ running: false, printed: false, printFiles: 0, lastMs, ...more })
    mockSidecar(
      {
        'projects.status': () =>
          Promise.resolve({ [projectA.id]: status(50, { printFiles: 1 }), [projectB.id]: status(40, { running: true }), [projectC.id]: status(30), [projectD.id]: status(20) }),
      },
      [projectD, projectC, projectB, projectA],
      {},
      {
        [projectA.id]: [
          { rel: 'render-old.png', size: 1, modifiedMs: 1 },
          { rel: 'parts/render-new.png', size: 1, modifiedMs: 3 },
          // The person's own photo is newer, but it is not a render.
          { rel: 'refs/draft-1/photo.png', size: 1, modifiedMs: 9 },
        ],
      },
    )
    render(<StudioApp />)
    fireEvent.click(screen.getByRole('button', { name: 'A desk organizer' }))
    expect(prompt().value).toBe('A desk organizer')

    const recent = await screen.findByTestId('recent')
    await waitFor(() =>
      expect(within(recent).getAllByRole('button').map((chip) => chip.textContent)).toEqual(['Project A3MF ready', 'Project Bworking']),
    )
    await waitFor(() => expect(within(recent).getByTestId(`recent-${projectA.id}`).querySelector('img')?.getAttribute('src')).toBe(`m3dfile://${projectA.id}/parts/render-new.png?v=3`))
    expect(within(recent).getByTestId(`recent-${projectB.id}`).querySelector('img')).toBeNull()
    fireEvent.click(within(recent).getByTestId(`recent-${projectA.id}`))
    await waitFor(() => expect(openTitle()).toBe('Project A'))
  })

  it("shows the render a recent project's background turn wrote once the turn ends, while the start screen stays open", async () => {
    let finished = false
    const files: Record<string, ProjectFile[]> = { [projectB.id]: [{ rel: 'old.png', size: 1, modifiedMs: 1 }] }
    mockSidecar(
      {
        'projects.status': () =>
          Promise.resolve({ [projectB.id]: { running: !finished, printed: false, printFiles: 0, lastMs: finished ? 45 : 40 } }),
      },
      [projectB],
      {},
      files,
    )
    render(<StudioApp />)
    const thumbnail = () => screen.getByTestId(`recent-${projectB.id}`).querySelector('img')?.getAttribute('src')
    await waitFor(() => expect(thumbnail()).toBe(`m3dfile://${projectB.id}/old.png?v=1`))
    files[projectB.id] = [...files[projectB.id], { rel: 'new.png', size: 1, modifiedMs: 2 }]
    finished = true
    await emit({ type: 'chat', ...view(projectB.id, { running: false, seq: 2 }) })
    await waitFor(() => expect(thumbnail()).toBe(`m3dfile://${projectB.id}/new.png?v=2`))
    expect(screen.getByTestId('start-screen')).toBeTruthy()
  })

  it("shows a recent project as building from the sidebar's own chat state, which a late status read does not undo", async () => {
    mockSidecar({ 'projects.status': () => Promise.resolve({ [projectB.id]: { running: false, printed: false, printFiles: 1, lastMs: 5 } }) })
    render(<StudioApp />)
    const chip = () => screen.getByTestId(`recent-${projectB.id}`).textContent
    await waitFor(() => expect(chip()).toBe('Project B3MF ready'))
    await emit({ type: 'chat', ...view(projectB.id, { running: true, seq: 5 }) })
    await waitFor(() => expect(chip()).toBe('Project Bworking'))
    await pause(50)
    expect(chip()).toBe('Project Bworking')
  })

  it('attaches any dropped file, and sends a PDF and an STL beside a picture', async () => {
    mockSidecar()
    render(<StudioApp />)
    await projectList().findByText('Project B')
    expect(screen.getByTestId('attach').textContent).toBe('Attach')
    expect(screen.getByText('Photo, PDF, 3MF, STL')).toBeTruthy()
    const files = ['/Users/me/bracket.pdf', '/Users/me/bracket.stl', '/Users/me/photo.jpg']
    await drop(files)
    expect(within(screen.getByTestId('attachments')).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['bracket.pdf×', 'bracket.stl×', 'photo.jpg×'])
    expect(screen.queryByRole('alert')).toBeNull()
    type('Make this')
    await waitFor(() => expect(screen.getByTestId('send').hasAttribute('disabled')).toBe(false))
    fireEvent.click(screen.getByTestId('send'))
    await waitFor(() => expect(sends()).toHaveLength(1))
    expect(last(saves())).toEqual({ key: 'new', text: 'Make this', attachments: files })
    expect(sends()).toEqual([{ key: 'new', rev: draftRevs, pair: {}, engine: 'manifold' }])
  })

  it("lists the signed-in providers' models with their marks, and keeps each project's pick", async () => {
    const store = mockSidecar({}, [projectA, projectB])
    render(<StudioApp />)
    const picked = () => screen.getByTestId('model-picker').textContent
    await waitFor(() => expect(picked()).toBe('Opus 5.5'))

    fireEvent.click(await projectList().findByText('Project A'))
    await waitFor(() => expect(openTitle()).toBe('Project A'))
    fireEvent.click(screen.getByTestId('model-picker'))
    const items = within(screen.getByRole('menu', { name: 'Lead models' })).getAllByRole('menuitemradio')
    expect(items.map((item) => [item.textContent, item.getAttribute('aria-checked')])).toEqual([
      ['Opus 5.5', 'true'],
      ['Sonnet 5.5', 'false'],
      ['GPT 6.1 Sol', 'false'],
    ])
    // The Claude mark in its own color, and the OpenAI mark in the text color.
    expect(items.map((item) => item.querySelector('.model-mark svg')?.getAttribute('fill'))).toEqual(['#D97757', '#D97757', 'currentColor'])
    fireEvent.click(items[2])
    await waitFor(() => expect(sidecarCalls('projects.setLead')).toEqual([{ project: projectA.id, model: { provider: 'openai-codex', modelId: 'gpt-6.1-sol' } }]))
    await waitFor(() => expect(picked()).toBe('GPT 6.1 Sol'))
    // Send waits for the sign-in of the project's own model, so the check asks about this project.
    await waitFor(() => expect(last(sidecarCalls('setup.check'))).toEqual({ project: projectA.id }))

    fireEvent.click(projectList().getByText('Project B'))
    await waitFor(() => expect(openTitle()).toBe('Project B'))
    expect(picked()).toBe('Opus 5.5')
    fireEvent.click(projectList().getByText('Project A'))
    await waitFor(() => expect(openTitle()).toBe('Project A'))
    expect(picked()).toBe('GPT 6.1 Sol')

    // On the start screen, a pick is the model the next project starts with.
    fireEvent.click(screen.getByTestId('new-project'))
    showBuildOptions()
    fireEvent.click(screen.getByTestId('model-picker'))
    fireEvent.click(within(screen.getByRole('menu', { name: 'Lead models' })).getByText('Sonnet 5.5'))
    await waitFor(() => expect(picked()).toBe('Sonnet 5.5'))
    expect(sidecarCalls('settings.set')).toEqual([{ model: { provider: 'anthropic', modelId: 'claude-sonnet-5-5' } }])
    expect(store.model).toEqual({ provider: 'anthropic', modelId: 'claude-sonnet-5-5' })
  }, 20_000)

  it('shows a lead a paired phone chose for the open project', async () => {
    mockSidecar({}, [projectA, projectB])
    render(<StudioApp />)
    const picked = () => screen.getByTestId('model-picker').textContent
    fireEvent.click(await projectList().findByText('Project A'))
    await waitFor(() => expect(openTitle()).toBe('Project A'))
    await waitFor(() => expect(picked()).toBe('Opus 5.5'))

    const checks = sidecarCalls('setup.check').length
    emit({ type: 'project', project: { ...projectA, model: { provider: 'openai-codex', modelId: 'gpt-6.1-sol' }, roles: 1 } })
    await waitFor(() => expect(picked()).toBe('GPT 6.1 Sol'))
    // What the next send needs is checked again for the new lead, so Send does not wait on the old one's sign-in.
    await waitFor(() => expect(sidecarCalls('setup.check').length).toBeGreaterThan(checks))
  })

  it("keeps a helper a paired phone saved after a desktop pick, when the desktop pick's reply comes late", async () => {
    let answerPick: () => void = () => {}
    // The save lands at once, and its reply waits.
    mockSidecar({ 'projects.setHelper': (_, real) => real().then((value) => new Promise((resolve) => (answerPick = () => resolve(value)))) }, [projectA, projectB])
    render(<StudioApp />)
    const helper = () => screen.getByTestId('helper-picker')
    fireEvent.click(await projectList().findByText('Project A'))
    await waitFor(() => expect(openTitle()).toBe('Project A'))
    fireEvent.click(helper())
    fireEvent.click(within(screen.getByRole('menu', { name: 'Helper models' })).getByText('Sonnet 5.5'))
    await waitFor(() => expect(helper().textContent).toBe('Sonnet 5.5'))
    // The phone clears the helper, and only then does the desktop hear the reply to its own pick.
    // The desktop pick saved as revision 1, so the phone's change is revision 2.
    emit({ type: 'project', project: { ...projectA, helper: null, roles: 2 } })
    // The desktop's own pick shows until its save answers. Then the saved helper shows, which the phone changed.
    await act(async () => answerPick())
    expect(helper().textContent).toBe('None')
  })

  it("shows the chosen model's short name and mark before any sign-in", async () => {
    mockSidecar({ 'models.list': () => Promise.resolve([]) })
    render(<StudioApp />)
    const button = screen.getByTestId('model-picker')
    await waitFor(() => expect(button.textContent).toBe('Opus 5.5'))
    expect(button.querySelector('.model-mark svg')?.getAttribute('fill')).toBe('#D97757')
  })

  it('shows a saved model the short list does not name by its id and its maker\'s mark, and offers the short list', async () => {
    mockSidecar({}, [{ ...projectA, model: { provider: 'anthropic', modelId: 'claude-opus-4-8' } }])
    render(<StudioApp />)
    fireEvent.click(await projectList().findByText('Project A'))
    const button = screen.getByTestId('model-picker')
    await waitFor(() => expect(button.textContent).toBe('claude-opus-4-8'))
    expect(button.querySelector('.model-mark svg')?.getAttribute('fill')).toBe('#D97757')
    fireEvent.click(button)
    const items = within(screen.getByRole('menu', { name: 'Lead models' })).getAllByRole('menuitemradio')
    expect(items.map((item) => [item.textContent, item.getAttribute('aria-checked')])).toEqual([
      ['Opus 5.5', 'false'],
      ['Sonnet 5.5', 'false'],
      ['GPT 6.1 Sol', 'false'],
    ])
  })
})
