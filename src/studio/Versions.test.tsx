import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatEntry, Project, Size, VersionSummary, VersionsView } from '../../sidecar/src/protocol'
import type { CameraSync } from './ModelView'
import { compareVersions, defaultComparePair, latestAnswerVersion, versionSubtitle } from './versionDiff'

const invokeMock = vi.fn()
const listenMock = vi.fn(async () => () => {})

vi.mock('@tauri-apps/api/core', () => ({ invoke: (...args: unknown[]) => invokeMock(...args) }))
vi.mock('@tauri-apps/api/event', () => ({ listen: () => listenMock(), emit: vi.fn() }))
vi.mock('@tauri-apps/api/webview', () => ({
  getCurrentWebview: () => ({ onDragDropEvent: vi.fn(async () => () => {}) }),
}))
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: vi.fn(async () => {}) }))
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn(async () => null) }))

const mountedViews = new Map<string, { url: string; sync?: CameraSync }>()
const receivedSyncPoses: { url: string; theta: number; phi: number; radiusRatio: number }[] = []

vi.mock('./ModelView', () => ({
  default: ({ url, sync }: { url: string; sync?: CameraSync }) => {
    const id = `${url}-${Math.random().toString(36).slice(2, 7)}`
    mountedViews.set(url, { url, sync })
    if (sync) {
      sync.subscribe((pose) => {
        receivedSyncPoses.push({ url, ...pose })
      })
    }
    return (
      <div
        data-testid="model-view"
        data-url={url}
        data-view-id={id}
        onClick={() => sync?.onCamera({ theta: 1.25, phi: 0.9, radiusRatio: 1.1 })}
      />
    )
  },
}))

vi.mock('./FileBody', () => ({ default: () => <div data-testid="file-body" /> }))

import StudioApp from './StudioApp'

const lead = { provider: 'anthropic', modelId: 'claude-opus-5-5' }
const hookProject: Project = {
  id: '2026-12-30-hook',
  conversation: 1,
  title: 'Your hook is ready',
  createdMs: 1000,
  model: lead,
  helper: null,
  roles: 0,
  engine: 'manifold',
}

const makeVersion = (overrides: Partial<VersionSummary> & { number: number }): VersionSummary => ({
  createdMs: 1000 * overrides.number,
  source: 'turn',
  label: `Version ${overrides.number} label`,
  modelRel: 'hook.stl',
  previewRel: 'build/preview.png',
  hasPrint: false,
  printOutdated: false,
  sizes: [{ id: 'opening', label: 'Opening', value: 36, unit: 'mm', path: ['hook', 'opening'] }],
  checks: ['check ok: 1 parts, no unplanned overlap above 1e-6 mm3'],
  fingerprint: `fp-${overrides.number}`,
  ...overrides,
})

describe('versionDiff pure helpers', () => {
  it('computes human size differences with directional deltas from sizes.json', () => {
    const v2 = makeVersion({ number: 2, label: 'Holds one pair', sizes: [{ id: 'opening', label: 'Opening', value: 36, unit: 'mm', path: ['hook', 'opening'] }] })
    const v3 = makeVersion({ number: 3, label: 'Holds two pairs', sizes: [{ id: 'opening', label: 'Opening', value: 50, unit: 'mm', path: ['hook', 'opening'] }] })
    const diff = compareVersions(v2, v3)
    expect(diff.leftHeadline).toBe('36 mm opening')
    expect(diff.rightHeadline).toBe('50 mm opening')
    expect(diff.delta).toBe('14 mm wider')
    expect(diff.leftDetail).toBe('Holds one pair')
    expect(diff.rightDetail).toContain('Holds two pairs')
  })

  it('falls back to params.json numeric diffs when sizes.json is absent, and to what was asked when no size changed', () => {
    const p1 = makeVersion({ number: 1, sizes: [], params: { hook: { depth_mm: 40 } }, label: 'First try' })
    const p2 = makeVersion({ number: 2, sizes: [], params: { hook: { depth_mm: 48 } }, label: 'Deeper hook' })
    const paramDiff = compareVersions(p1, p2)
    expect(paramDiff.leftHeadline).toBe('40 mm depth')
    expect(paramDiff.rightHeadline).toBe('48 mm depth')
    expect(paramDiff.delta).toBe('8 mm deeper')

    const noSizes1 = makeVersion({ number: 1, sizes: [], params: undefined, label: 'Round corners' })
    const noSizes2 = makeVersion({ number: 2, sizes: [], params: undefined, label: 'Add ribs on back' })
    const textDiff = compareVersions(noSizes1, noSizes2)
    expect(textDiff.leftHeadline).toBe('Version 1')
    expect(textDiff.rightHeadline).toBe('Version 2')
    expect(textDiff.delta).toBeUndefined()
    expect(textDiff.leftDetail).toBe('Round corners')
    expect(textDiff.rightDetail).toContain('Add ribs on back')
  })

  it('names a number that is no adjustable size beside the sizes, and no number twice', () => {
    const left = makeVersion({ number: 3, sizes: [{ id: 'opening', label: 'Opening', value: 38, unit: 'mm', path: ['hook', 'opening'] }], params: { hook: { opening: 38 }, plate: { thickness: 8 } } })
    const right = makeVersion({ number: 4, sizes: [{ id: 'opening', label: 'Opening', value: 40, unit: 'mm', path: ['hook', 'opening'] }], params: { hook: { opening: 40 }, plate: { thickness: 6 } } })
    expect(compareVersions(left, right).changes.map(({ label, from, to }) => [label, from, to])).toEqual([['Opening', 38, 40], ['Thickness', 8, 6]])
    expect(compareVersions(left, right).rightDetail).toContain('Thickness 8 → 6 mm')
  })

  it('names a number that moved just as a size did', () => {
    const at = (number: number, opening: number, thickness: number) =>
      makeVersion({ number, sizes: [{ id: 'opening', label: 'Opening', value: opening, unit: 'mm', path: ['hook', 'opening'] }], params: { hook: { opening }, plate: { thickness } } })
    expect(compareVersions(at(3, 38, 38), at(4, 40, 40)).changes.map(({ label }) => label)).toEqual(['Opening', 'Thickness'])
  })

  it('handles older v1 manifests whose saved sizes omit path without crashing', () => {
    const legacy = (number: number, opening: number, thickness: number) =>
      makeVersion({
        number,
        sizes: [
          { id: 'opening', label: 'Opening', value: opening, unit: 'mm' },
          { id: 'drop', label: 'Saddle depth below plate', value: 45, unit: 'mm' },
        ],
        params: { hook: { opening, drop: 45 }, plate: { thickness } },
      })
    const v1 = legacy(1, 36, 6)
    const v2 = legacy(2, 38, 6)
    const v3 = legacy(3, 38, 8)
    expect(versionSubtitle(v2, v1)).toBe('38 mm opening')
    expect(compareVersions(v1, v2).changes.map(({ label, from, to }) => [label, from, to])).toEqual([['Opening', 36, 38]])
    expect(compareVersions(v2, v3).changes.map(({ label, from, to }) => [label, from, to])).toEqual([['Thickness', 6, 8]])
  })

  it('picks sensible compare pairs, subtitles, and answer versions', () => {
    const v1 = makeVersion({ number: 1, assistantEntryId: 2, label: 'First try', sizes: [{ id: 'opening', label: 'Opening', value: 28, unit: 'mm', path: ['hook', 'opening'] }] })
    const v2 = makeVersion({ number: 2, assistantEntryId: 4, label: 'Fits the headband', sizes: [{ id: 'opening', label: 'Opening', value: 36, unit: 'mm', path: ['hook', 'opening'] }] })
    const v3 = makeVersion({ number: 3, assistantEntryId: 6, label: 'Two pairs', sizes: [{ id: 'opening', label: 'Opening', value: 50, unit: 'mm', path: ['hook', 'opening'] }] })
    expect(defaultComparePair([v1], 1)).toBeNull()
    expect(defaultComparePair([v1, v2, v3], 3)).toEqual({ left: v2, right: v3 })
    expect(defaultComparePair([v1, v2, v3], 1)).toEqual({ left: v3, right: v1 })
    expect(versionSubtitle(v2, v1)).toBe('36 mm opening')
    const entries: ChatEntry[] = [
      { id: 1, kind: 'user', text: 'Hook', images: [], files: [] },
      { id: 2, kind: 'assistant', text: 'Built v1', calls: [], model: lead },
      { id: 3, kind: 'user', text: '36 mm', images: [], files: [] },
      { id: 4, kind: 'assistant', text: 'Built v2', calls: [], model: lead },
    ]
    expect(latestAnswerVersion([v1, v2], entries)?.number).toBe(2)
  })
})

describe('Versions UI integration (frames 08, 09, 11, 12)', () => {
  beforeEach(() => {
    invokeMock.mockReset()
    mountedViews.clear()
    receivedSyncPoses.length = 0
    Element.prototype.scrollIntoView = () => {}
    localStorage.setItem('materialize-3d.usage', 'off')
  })

  afterEach(() => {
    cleanup()
  })

  function setupMock(initialVersions: VersionsView, options?: { sizes?: Size[]; entries?: ChatEntry[]; files?: { rel: string; size: number; modifiedMs: number }[] }) {
    let versionsState = initialVersions
    let currentOpening = options?.sizes?.[0]?.value ?? 36
    let filesState = options?.files ?? [
      { rel: 'hook.stl', size: 12000, modifiedMs: 5000 },
      { rel: 'params.json', size: 120, modifiedMs: 5000 },
      { rel: 'sizes.json', size: 240, modifiedMs: 5000 },
    ]
    const calls: { method: string; params: Record<string, unknown> }[] = []

    const makeSizes = (val: number): Size[] => [
      { id: 'opening', label: 'Opening', path: ['opening'], unit: 'mm', min: 20, max: 60, step: 1, value: val },
    ]

    invokeMock.mockImplementation(async (cmd: string, args: { method?: string; params?: Record<string, unknown>; project?: string } = {}) => {
      if (cmd === 'update_check') return { status: 'upToDate', currentVersion: '0.4.0' }
      if (cmd === 'studio_slicer') return { found: 'ready', version: '02.09.02.65' }
      if (cmd === 'studio_files') return filesState
      if (cmd !== 'sidecar') return null
      const method = args.method ?? ''
      const params = args.params ?? {}
      calls.push({ method, params })
      if (method === 'app.ping') return { version: '0.4.0' }
      if (method === 'state.get') {
        return {
          setup: { step: 'ready', done: true },
          settings: {
            model: lead,
            thinking: 'high',
            astra: false,
            printer: { machine: 'Bambu Lab P2S 0.4 nozzle', process: '0.20mm Standard @BBL P2S', filament: 'Bambu PETG Basic @BBL P2S' },
          },
          projects: [hookProject],
          drafts: {},
          importBlocked: null,
        }
      }
      if (method === 'projects.status') {
        return { [hookProject.id]: { running: false, printed: false, parts: 1, printFiles: 0, lastMs: 5000 } }
      }
      if (method === 'setup.check') return []
      if (method === 'models.list') return [{ ...lead, name: 'Claude Opus 5.5', description: 'Lead' }]
      if (method === 'chat.open') {
        return {
          project: hookProject.id,
          entries: options?.entries ?? [
            { id: 1, kind: 'user', text: 'Make an under-desk hook', images: [], files: [] },
            { id: 2, kind: 'assistant', text: 'Your hook is ready with a 36 mm opening.', calls: [], model: lead },
          ],
          running: false,
          waiting: null,
          turn: null,
          work: null,
          handoffs: [],
          seq: 1,
        }
      }
      if (method === 'sizes.get') return { sizes: makeSizes(currentOpening) }
      if (method === 'sizes.apply') {
        const nextVal = Number((params.values as Record<string, number>).opening ?? currentOpening)
        currentOpening = nextVal
        filesState = filesState.map((f) => ({ ...f, modifiedMs: f.modifiedMs + 5000 }))
        versionsState = { ...versionsState, unsaved: true }
        return {
          ok: true,
          sizes: makeSizes(currentOpening),
          files: [{ rel: 'hook.stl', size: 12000, modifiedMs: filesState[0]!.modifiedMs }],
          checks: ['check ok: 1 parts, no unplanned overlap above 1e-6 mm3'],
          stale: [],
        }
      }
      if (method === 'versions.list') return versionsState
      if (method === 'versions.save') {
        const nextNum = versionsState.versions.length + 1
        const created = makeVersion({
          number: nextNum,
          source: 'sizes',
          label: `Opening, 36 to ${currentOpening} mm`,
          sizes: [{ id: 'opening', label: 'Opening', value: currentOpening, unit: 'mm', path: ['hook', 'opening'] }],
        })
        versionsState = {
          project: hookProject.id,
          versions: [...versionsState.versions, created],
          current: nextNum,
          unsaved: false,
        }
        return { ok: true, created: true, version: created, view: versionsState }
      }
      if (method === 'versions.restore') {
        const targetNum = Number(params.version)
        const target = versionsState.versions.find((v) => v.number === targetNum)!
        currentOpening = target.sizes[0]?.value ?? 36
        versionsState = { ...versionsState, current: targetNum, unsaved: false }
        filesState = filesState.map((f) => ({ ...f, modifiedMs: targetNum * 1000 }))
        return { ok: true, restored: target, view: versionsState }
      }
      return null
    })

    return { calls }
  }

  it('hides Versions button with 1 version, then shows it after Save as a new version in frame 11', async () => {
    const v1 = makeVersion({ number: 1, assistantEntryId: 2, label: 'Under-desk hook', sizes: [{ id: 'opening', label: 'Opening', value: 36, unit: 'mm', path: ['hook', 'opening'] }] })
    const { calls } = setupMock({ project: hookProject.id, versions: [v1], current: 1, unsaved: false })

    render(<StudioApp />)
    fireEvent.click(await screen.findByTestId(`recent-${hookProject.id}`))
    await screen.findByTestId('project-screen')

    // Frame 08: Version 1 shown on bottom-left; Versions button hidden in title bar because count < 2.
    expect((await screen.findByTestId('version-line')).textContent).toContain('Version 1')
    expect(screen.queryByTestId('versions-button')).toBeNull()

    // Open Frame 11 (Adjust the sizes), change 36 -> 38, click Save as a new version.
    fireEvent.click(await screen.findByRole('button', { name: 'Adjust the sizes' }))
    const panel = await screen.findByTestId('all-sizes-panel')
    const saveBtn = screen.getByTestId('save-new-version') as HTMLButtonElement
    expect(saveBtn.disabled).toBe(true)

    const input = within(panel).getByLabelText('Opening in mm')
    fireEvent.change(input, { target: { value: '38' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    await waitFor(() => expect(saveBtn.disabled).toBe(false))
    fireEvent.click(saveBtn)

    await waitFor(() => expect(calls.some((c) => c.method === 'versions.save')).toBe(true))
    await waitFor(() => expect(screen.queryByTestId('all-sizes-panel')).toBeNull())
    expect((await screen.findByTestId('version-line')).textContent).toContain('Version 2')
    expect(await screen.findByTestId('versions-button')).toBeTruthy()
  })

  it('opens Compare (frame 12) with 2 synced 3D views, switches cards, restores a version, and closes cleanly', async () => {
    const v1 = makeVersion({ number: 1, label: 'First try, 28 mm', sizes: [{ id: 'opening', label: 'Opening', value: 28, unit: 'mm', path: ['hook', 'opening'] }] })
    const v2 = makeVersion({ number: 2, assistantEntryId: 2, label: 'Holds one pair', sizes: [{ id: 'opening', label: 'Opening', value: 36, unit: 'mm', path: ['hook', 'opening'] }] })
    const v3 = makeVersion({
      number: 3,
      assistantEntryId: 4,
      prompt: 'Make it wide enough for two pairs',
      label: 'Holds two pairs',
      sizes: [{ id: 'opening', label: 'Opening', value: 50, unit: 'mm', path: ['hook', 'opening'] }],
    })
    const { calls } = setupMock(
      { project: hookProject.id, versions: [v1, v2, v3], current: 3, unsaved: false },
      {
        sizes: [{ id: 'opening', label: 'Opening', path: ['opening'], unit: 'mm', min: 20, max: 60, step: 1, value: 50 }],
        entries: [
          { id: 1, kind: 'user', text: 'Make a 36 mm hook', images: [], files: [] },
          { id: 2, kind: 'assistant', text: 'Built 36 mm hook.', calls: [], model: lead },
          { id: 3, kind: 'user', text: 'Make it wide enough for two pairs', images: [], files: [] },
          { id: 4, kind: 'assistant', text: 'Widened to 50 mm.', calls: [], model: lead },
        ],
      },
    )

    render(<StudioApp />)
    fireEvent.click(await screen.findByTestId(`recent-${hookProject.id}`))
    await screen.findByTestId('project-screen')

    // Frame 09: Conversation tab shows which version the answer made.
    fireEvent.click(screen.getByTestId('conversation-tab'))
    expect((await screen.findByTestId('conversation-version')).textContent).toContain('Version 3')
    expect(screen.getByTestId('conversation-version').textContent).toContain('Made by this answer')

    // Open Compare (frame 12) from the Versions title bar button.
    fireEvent.click(await screen.findByTestId('versions-button'))
    await screen.findByTestId('compare-screen')

    // Strictly 2 ModelViews mounted at once (the stage view unmounted when Compare opened).
    const modelViews = screen.getAllByTestId('model-view')
    expect(modelViews).toHaveLength(2)
    expect(screen.getByTestId('compare-left').textContent).toContain('36 mm opening')
    expect(screen.getByTestId('compare-right').textContent).toContain('50 mm opening')
    expect(screen.getByTestId('compare-right').textContent).toContain('14 mm wider')

    // Turning the left 3D view synchronizes the camera pose to the right 3D view.
    fireEvent.click(within(screen.getByTestId('compare-left')).getByTestId('model-view'))
    expect(receivedSyncPoses.some((p) => p.url.includes('saved=3') && p.theta === 1.25)).toBe(true)

    // Clicking Version 1 in the bottom strip updates the left side to compare v1 vs v3.
    fireEvent.click(screen.getByTestId('version-card-1'))
    expect(screen.getByTestId('compare-left').textContent).toContain('28 mm opening')
    expect(screen.getByTestId('compare-right').textContent).toContain('22 mm wider')

    // Escape closes Compare and releases both compare 3D views (only 1 normal ModelView remains).
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByTestId('compare-screen')).toBeNull())
    expect(screen.getAllByTestId('model-view')).toHaveLength(1)

    // Reopen Compare and click "Go back to version 2".
    fireEvent.click(screen.getByTestId('versions-button'))
    await screen.findByTestId('compare-screen')
    fireEvent.click(screen.getByTestId('restore-version-2'))
    await waitFor(() => expect(calls.some((c) => c.method === 'versions.restore' && c.params.version === 2)).toBe(true))
    await waitFor(() => expect(screen.queryByTestId('compare-screen')).toBeNull())
  })

  const twoAnswers: ChatEntry[] = [
    { id: 1, kind: 'user', text: 'Make a 36 mm hook', images: [], files: [] },
    { id: 2, kind: 'assistant', text: 'Built 36 mm hook.', calls: [], model: lead },
    { id: 3, kind: 'user', text: 'Make it wide enough for two pairs', images: [], files: [] },
    { id: 4, kind: 'assistant', text: 'Widened to 50 mm.', calls: [], model: lead },
  ]
  const pair = () => [
    makeVersion({ number: 1, assistantEntryId: 2, label: 'First', sizes: [{ id: 'opening', label: 'Opening', value: 36, unit: 'mm', path: ['hook', 'opening'] }] }),
    makeVersion({ number: 2, assistantEntryId: 4, label: 'Two pairs', sizes: [{ id: 'opening', label: 'Opening', value: 50, unit: 'mm', path: ['hook', 'opening'] }] }),
  ]

  it('shows the live part in Conversation after going back, and offers no print of it beside another version', async () => {
    setupMock({ project: hookProject.id, versions: pair(), current: 1, unsaved: false }, { entries: twoAnswers })
    render(<StudioApp />)
    fireEvent.click(await screen.findByTestId(`recent-${hookProject.id}`))
    await screen.findByTestId('project-screen')
    fireEvent.click(await screen.findByTestId('conversation-tab'))

    const stage = within(await screen.findByRole('region', { name: 'Model preview' }))
    await waitFor(() => expect(stage.getByTestId('conversation-version').textContent).toBe('Version 1The current version'))
    expect(stage.getByTestId('model-view').getAttribute('data-url')).not.toContain('saved=')
    expect(await stage.findByRole('button', { name: 'Make print file' })).toBeTruthy()

    fireEvent.click(await screen.findByRole('button', { name: 'Made Version 2' }))
    expect(stage.getByTestId('model-view').getAttribute('data-url')).toContain('saved=2')
    expect(stage.queryByRole('button', { name: 'Make print file' })).toBeNull()
    fireEvent.click(stage.getByRole('button', { name: 'Show the current part' }))
    expect(stage.getByTestId('model-view').getAttribute('data-url')).not.toContain('saved=')
  })

  it('compares the live part, called edited, when it changed since the current version was saved', async () => {
    setupMock(
      { project: hookProject.id, versions: pair(), current: 2, unsaved: true },
      { entries: twoAnswers, sizes: [{ id: 'opening', label: 'Opening', path: ['opening'], unit: 'mm', min: 20, max: 60, step: 1, value: 54 }] },
    )
    render(<StudioApp />)
    fireEvent.click(await screen.findByTestId(`recent-${hookProject.id}`))
    await screen.findByRole('button', { name: 'Adjust the sizes' })
    fireEvent.click(await screen.findByTestId('versions-button'))
    const right = within(await screen.findByTestId('compare-right'))
    expect(right.getByText('Version 2, edited')).toBeTruthy()
    expect(right.getByText('54 mm opening')).toBeTruthy()
    expect(right.getByText('18 mm wider')).toBeTruthy()
    expect(right.getByTestId('model-view').getAttribute('data-url')).not.toContain('saved=')
    expect(within(screen.getByTestId('compare-left')).getByTestId('model-view').getAttribute('data-url')).toContain('saved=1')
  })

  it('builds a size change that still waits before it goes back, so none lands on the old version', async () => {
    const { calls } = setupMock(
      { project: hookProject.id, versions: pair(), current: 2, unsaved: false },
      { entries: twoAnswers, sizes: [{ id: 'opening', label: 'Opening', path: ['hook', 'opening'], unit: 'mm', min: 20, max: 60, step: 1, value: 50 }] },
    )
    render(<StudioApp />)
    fireEvent.click(await screen.findByTestId(`recent-${hookProject.id}`))
    fireEvent.click(await screen.findByRole('button', { name: 'Adjust the sizes' }))
    fireEvent.click(within(await screen.findByTestId('all-sizes-panel')).getByRole('button', { name: 'Larger Opening' }))
    fireEvent.click(screen.getByTestId('versions-button'))
    fireEvent.click(await screen.findByTestId('restore-version-1'))
    await waitFor(() => expect(screen.queryByTestId('compare-screen')).toBeNull())
    await new Promise((resolve) => setTimeout(resolve, 500))
    expect(calls.filter(({ method }) => method === 'sizes.apply' || method === 'versions.restore').map(({ method }) => method)).toEqual(['sizes.apply', 'versions.restore'])
  })
})
