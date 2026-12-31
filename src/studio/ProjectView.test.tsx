// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'

const { invokeMock } = vi.hoisted(() => ({
  invokeMock: vi.fn((_command: string, _args?: Record<string, unknown>) => Promise.resolve(null)),
}))
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }))
vi.mock('@tauri-apps/api/event', () => ({ listen: () => Promise.resolve(() => {}) }))
vi.mock('./ModelView', () => ({
  default: ({ url, build }: { url: string; build?: { mode: string; stage: string; rebuild: boolean; revision: number } }) => (
    <div
      data-testid="model-view"
      data-build-mode={build?.mode ?? 'none'}
      data-build-stage={build?.stage ?? 'none'}
      data-build-rebuild={String(build?.rebuild ?? false)}
      data-build-revision={String(build?.revision ?? 0)}
    >
      {url}
    </div>
  ),
}))

import type { Project } from '../../sidecar/src/protocol'
import type { ProjectFile } from './api'
import ProjectView from './ProjectView'
import { resolveProjectScreen, type ProjectTab } from './projectScreen'
import type { SetupCause } from './sendGate'
import { useTheme } from './theme'
import type { ChatItem } from './transcript'

Element.prototype.scrollIntoView = vi.fn()

afterEach(() => {
  cleanup()
  invokeMock.mockClear()
  useTheme.setState({ theme: 'light' })
})

const project: Project = {
  id: '2026-12-30-hook',
  conversation: 1,
  title: 'Under-desk headphone hook',
  createdMs: 1,
  model: { provider: 'anthropic', modelId: 'claude-opus-5-5' },
  helper: null,
  roles: 0,
  engine: 'manifold',
}

const file = (rel: string, modifiedMs: number, print?: ProjectFile['print']): ProjectFile => ({
  rel,
  size: 2048,
  modifiedMs,
  print,
})

function renderScreen({
  tab = 'model',
  files = [],
  selected = null,
  items = [],
  printed = false,
  canRequestPrint = false,
  waiting = null,
  setupCause,
  onTab = vi.fn(),
  onSelectFile = vi.fn(),
  onRequestPrint = vi.fn(),
  onFixSetup = vi.fn(),
}: {
  tab?: ProjectTab
  files?: ProjectFile[]
  selected?: string | null
  items?: ChatItem[]
  printed?: boolean
  canRequestPrint?: boolean
  waiting?: { kind: 'error'; detail: string; fix: string } | null
  setupCause?: SetupCause
  onTab?: (t: ProjectTab) => void
  onSelectFile?: (rel: string) => void
  onRequestPrint?: () => void
  onFixSetup?: () => void
} = {}) {
  const screenState = resolveProjectScreen({ tab, running: false, files, selected, printed, activity: null })
  return {
    onTab,
    onSelectFile,
    onRequestPrint,
    onFixSetup,
    ...render(
      <ProjectView
        project={project}
        screen={screenState}
        items={items}
        running={false}
        turn={null}
        waiting={waiting}
        setupCause={setupCause}
        files={files}
        canRequestPrint={canRequestPrint}
        notices={null}
        composer={<div data-testid="composer-slot" />}
        onTab={onTab}
        onSelectFile={onSelectFile}
        onRequestPrint={onRequestPrint}
        onFixSetup={onFixSetup}
        onError={() => {}}
      />,
    ),
  }
}

describe('ProjectView', () => {
  it('shows the real print details from the 3MF, switches between multiple print files, opens in Bambu Studio, and marks as printed', () => {
    const revB = file('print/hook-b.3mf', 1, {
      printer: 'Bambu Lab P2S',
      filaments: ['PETG Basic'],
      layerHeightMm: 0.2,
      printSeconds: 5700,
      filamentGrams: 45,
    })
    const revC = file('print/hook-c.3mf', 2, {
      printer: 'Bambu Lab P2S',
      filaments: ['PLA Basic'],
      layerHeightMm: 0.16,
      printSeconds: 4200,
      filamentGrams: 31,
    })

    renderScreen({ tab: 'model', files: [file('hook.stl', 1), revB, revC] })
    expect(screen.getByRole('heading', { name: '2 print files ready' })).toBeTruthy()
    expect(screen.getByText('1 h 10 min')).toBeTruthy()
    expect(screen.getByText('31 g')).toBeTruthy()
    expect(screen.getByText('PLA Basic')).toBeTruthy()
    expect(screen.getByText('0.16 mm')).toBeTruthy()

    fireEvent.change(screen.getByLabelText('Print file'), { target: { value: 'print/hook-b.3mf' } })
    expect(screen.getByText('1 h 35 min')).toBeTruthy()
    expect(screen.getByText('45 g')).toBeTruthy()
    expect(screen.getByText('PETG Basic')).toBeTruthy()
    expect(screen.getByText('0.20 mm')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Open in Bambu Studio' }))
    fireEvent.click(screen.getByRole('button', { name: 'Mark as printed' }))
    expect(invokeMock.mock.calls).toEqual([
      ['studio_open_in_bambu', { project: project.id, rel: 'print/hook-b.3mf' }],
      ['sidecar', { method: 'projects.markPrinted', params: { project: project.id } }],
    ])
  })

  it('shows Printed in place of Mark as printed once printed', () => {
    renderScreen({ tab: 'model', files: [file('print/hook.3mf', 1)], printed: true })
    expect(screen.queryByRole('button', { name: 'Mark as printed' })).toBeNull()
    expect(screen.getByTestId('printed-badge').textContent).toContain('Printed')
  })

  it('shows one print file by its full name with no menu', () => {
    const rel = `print/${'under-desk-hook-'.repeat(8)}rev-c.3mf`
    renderScreen({ files: [file('hook.stl', 1), file(rel, 2)] })
    expect(screen.queryByLabelText('Print file')).toBeNull()
    expect(screen.getAllByTitle(rel).find((element) => element.tagName === 'P')?.textContent).toBe(rel.slice('print/'.length))
  })

  it('still says the print file is out of date while signed out, with the way to log in under it', () => {
    renderScreen({
      files: [file('print/hook.3mf', 1), file('hook.stl', 60_000)],
      setupCause: { kind: 'login', provider: 'anthropic', name: 'Claude' } as SetupCause,
    })
    expect(screen.getByRole('heading', { name: 'Print file out of date' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Open the old file' })).toBeTruthy()
    expect(screen.getByRole('button', { name: /^Log in to/ })).toBeTruthy()
  })

  it('groups project files and exposes Reveal and Open in its own window for previewable files', () => {
    const files = [
      file('hook.stl', 1),
      file('print/hook.3mf', 2),
      file('drawing.png', 3),
      file('guide.html', 4),
      file('params.json', 5),
      file('build/model.py', 6),
    ]
    const { onSelectFile } = renderScreen({ tab: 'files', files, selected: 'guide.html' })
    const list = within(screen.getByTestId('files-list'))
    expect(list.getByRole('heading', { name: 'Model and print' })).toBeTruthy()
    expect(list.getByRole('heading', { name: 'Drawing and guide' })).toBeTruthy()
    expect(list.getByRole('heading', { name: 'How it was made' })).toBeTruthy()

    fireEvent.click(list.getByText('params.json'))
    expect(onSelectFile).toHaveBeenCalledWith('params.json')

    fireEvent.click(screen.getByRole('button', { name: /^(Reveal in Finder|Show in folder)$/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Open in its own window' }))
    expect(invokeMock.mock.calls).toEqual([
      ['studio_reveal', { project: project.id, rel: 'guide.html' }],
      ['studio_pop_out', { project: project.id, rel: 'guide.html', version: 4 }],
    ])
  })

  it('opens a guide in the app theme and posts theme updates without reloading the frame', () => {
    act(() => useTheme.setState({ theme: 'dark' }))
    renderScreen({ tab: 'guide', files: [file('guide.html', 4)] })
    const frame = screen.getByTestId('html-preview') as HTMLIFrameElement
    const opened = frame.getAttribute('src')
    expect(opened).toMatch(/\/guide\.html\?v=4&theme=dark$/)
    const post = vi.spyOn(frame.contentWindow!, 'postMessage')
    act(() => useTheme.getState().toggle())
    expect(post).toHaveBeenCalledWith({ type: 'm3d:theme', theme: 'light' }, '*')
    expect(frame.getAttribute('src')).toBe(opened)
  })

  it('shows stopped build with Try again and See work log switching to Conversation', () => {
    const { onTab } = renderScreen({
      tab: 'model',
      files: [file('hook.stl', 1)],
      waiting: { kind: 'error', detail: 'The build script exited with code 1.', fix: 'Try again' },
    })
    expect(screen.getByRole('heading', { name: 'The build stopped' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'See work log' }))
    expect(onTab).toHaveBeenCalledWith('conversation')
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(invokeMock).toHaveBeenCalledWith('sidecar', { method: 'chat.retry', params: { project: project.id } })
  })

  it('renders only real checks recorded by the build and never renders dead Adjust the sizes or Versions controls', () => {
    renderScreen({
      tab: 'model',
      files: [file('hook.stl', 1)],
      canRequestPrint: true,
      items: [
        { kind: 'user', text: 'Make a hook', images: [], files: [] },
        {
          kind: 'trace',
          id: 't1',
          running: false,
          lines: [
            {
              kind: 'tool',
              id: 'c1',
              action: 'run',
              label: 'Ran',
              doing: 'Running',
              summary: 'uv run python build/model.py',
              detail: '',
              state: 'done',
              result: 'hook  WT yes  NM ok  genus 0  size 92.00 x 54.00 x 40.00  bbox (0,0,0)..(92,54,40)  vol 1000\ncheck ok: 1 parts, no unplanned overlap above 1e-6 mm3',
            },
          ],
        },
        { kind: 'text', text: 'It screws under your desk and holds a 36 mm headband.' },
      ],
    })
    expect(screen.getByText('It screws under your desk and holds a 36 mm headband.')).toBeTruthy()
    expect(screen.getByText('One solid, closed part')).toBeTruthy()
    expect(screen.getByText('Checked size 92 × 54 × 40 mm')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Make print file' })).toBeTruthy()
    expect(screen.queryByText(/Adjust the sizes/i)).toBeNull()
    expect(screen.queryByText(/Versions/i)).toBeNull()
  })

  it('calls a print file out of date once the part changed after it, and does not lead with opening it', () => {
    renderScreen({ files: [file('print/hook.3mf', 10_000), file('hook.stl', 60_000)] })
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Print file out of date')
    expect(screen.queryByRole('button', { name: 'Open in Bambu Studio' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Open the old file' }).className).not.toContain('primary')
    cleanup()
    // Files of one build land a moment apart, in any order.
    renderScreen({ files: [file('print/hook.3mf', 59_000), file('hook.stl', 60_000)] })
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Print file ready')
    cleanup()
    renderScreen({ tab: 'conversation', files: [file('print/hook.3mf', 10_000), file('hook.stl', 60_000)] })
    expect(screen.queryByRole('button', { name: 'Open in Bambu Studio' })).toBeNull()
  })

  it('says a guide is older than the part it shows', () => {
    renderScreen({ tab: 'guide', files: [file('guide.html', 10_000), file('hook.stl', 60_000)] })
    expect(screen.getByRole('status').textContent).toContain('The part changed after this guide was written')
    cleanup()
    renderScreen({ tab: 'guide', files: [file('guide.html', 61_000), file('hook.stl', 60_000)] })
    expect(screen.queryByText(/The part changed after this guide/)).toBeNull()
  })

  it('shows the neutral drafting placeholder before a model exists, then transitions to the real mesh, bumps revision on mid-build updates, and freezes on stop', () => {
    const onTab = vi.fn()
    const onStop = vi.fn()
    const turn = {
      requestId: 'r1',
      model: project.model,
      thinking: 'high' as const,
      tools: ['write', 'run'],
      instructions: '',
      app: '0.4.0',
      startedMs: Date.now() - 73_000,
    }
    const itemsOutline: ChatItem[] = [
      { kind: 'user', text: 'Make a hook', images: [], files: [] },
      {
        kind: 'trace',
        id: 't1',
        running: true,
        lines: [
          { kind: 'tool', id: 'c1', action: 'write', label: 'Wrote', doing: 'Writing', summary: 'params.json', detail: '', state: 'done' },
          { kind: 'tool', id: 'c2', action: 'write', label: 'Wrote', doing: 'Writing', summary: 'build/model.py', detail: '', state: 'running' },
        ],
      },
    ]

    const { rerender } = render(
      <ProjectView
        project={project}
        screen={resolveProjectScreen({ tab: 'model', running: true, files: [], selected: null, printed: false, activity: null })}
        items={itemsOutline}
        running={true}
        turn={turn}
        waiting={null}
        setupCause={undefined}
        files={[]}
        canRequestPrint={false}
        notices={null}
        composer={<div data-testid="composer-slot" />}
        onTab={onTab}
        onSelectFile={() => {}}
        onRequestPrint={() => {}}
        onStop={onStop}
        onFixSetup={() => {}}
        onError={() => {}}
      />,
    )

    expect(screen.getByTestId('build-placeholder')).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Drawing the outline' })).toBeTruthy()
    expect(screen.getByRole('progressbar', { name: 'Build progress' }).getAttribute('aria-valuenow')).toBe('24')
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
    expect(onStop).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Show work log' }))
    expect(onTab).toHaveBeenCalledWith('conversation')

    const hookV1 = file('hook.stl', 10)
    const itemsShaping: ChatItem[] = [
      { kind: 'user', text: 'Make a hook', images: [], files: [] },
      {
        kind: 'trace',
        id: 't1',
        running: true,
        lines: [
          { kind: 'tool', id: 'c1', action: 'write', label: 'Wrote', doing: 'Writing', summary: 'params.json', detail: '', state: 'done' },
          { kind: 'tool', id: 'c2', action: 'write', label: 'Wrote', doing: 'Writing', summary: 'build/model.py', detail: '', state: 'done' },
          { kind: 'tool', id: 'c3', action: 'run', label: 'Ran', doing: 'Running', summary: 'uv run python build/model.py', detail: '', state: 'running' },
        ],
      },
    ]
    rerender(
      <ProjectView
        project={project}
        screen={resolveProjectScreen({ tab: 'model', running: true, files: [hookV1], selected: null, printed: false, activity: null })}
        items={itemsShaping}
        running={true}
        turn={turn}
        waiting={null}
        setupCause={undefined}
        files={[hookV1]}
        canRequestPrint={false}
        notices={null}
        composer={<div data-testid="composer-slot" />}
        onTab={onTab}
        onSelectFile={() => {}}
        onRequestPrint={() => {}}
        onStop={onStop}
        onFixSetup={() => {}}
        onError={() => {}}
      />,
    )
    expect(screen.queryByTestId('build-placeholder')).toBeNull()
    expect(screen.getByTestId('model-view').getAttribute('data-build-mode')).toBe('building')
    expect(screen.getByTestId('model-view').getAttribute('data-build-stage')).toBe('shaping')
    expect(screen.getByTestId('model-view').getAttribute('data-build-revision')).toBe('0')

    const hookV2 = file('hook.stl', 20)
    rerender(
      <ProjectView
        project={project}
        screen={resolveProjectScreen({ tab: 'model', running: true, files: [hookV2], selected: null, printed: false, activity: null })}
        items={itemsShaping}
        running={true}
        turn={turn}
        waiting={null}
        setupCause={undefined}
        files={[hookV2]}
        canRequestPrint={false}
        notices={null}
        composer={<div data-testid="composer-slot" />}
        onTab={onTab}
        onSelectFile={() => {}}
        onRequestPrint={() => {}}
        onStop={onStop}
        onFixSetup={() => {}}
        onError={() => {}}
      />,
    )
    expect(screen.getByTestId('model-view').getAttribute('data-build-revision')).toBe('1')

    rerender(
      <ProjectView
        project={project}
        screen={resolveProjectScreen({ tab: 'model', running: false, files: [hookV2], selected: null, printed: false, activity: null })}
        items={itemsShaping}
        running={false}
        turn={null}
        waiting={{ kind: 'error', detail: 'The build stopped early.', fix: 'Try again' }}
        setupCause={undefined}
        files={[hookV2]}
        canRequestPrint={false}
        notices={null}
        composer={<div data-testid="composer-slot" />}
        onTab={onTab}
        onSelectFile={() => {}}
        onRequestPrint={() => {}}
        onStop={onStop}
        onFixSetup={() => {}}
        onError={() => {}}
      />,
    )
    expect(screen.getByTestId('model-view').getAttribute('data-build-mode')).toBe('frozen')
    expect(screen.getByRole('heading', { name: 'The build stopped' })).toBeTruthy()
  })
})
