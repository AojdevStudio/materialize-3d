// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { emit, invokeMock, mockSidecar, projectA, projectB, resetSidecar, sidecarCalls, tauriCore, tauriEvent, tauriWebview, view } from './sidecarMock'
import type { AppliedSizes, Project, Size, Sizes } from '../../sidecar/src/protocol'
import type { ProjectFile } from './api'

vi.mock('@tauri-apps/api/core', () => tauriCore())
vi.mock('@tauri-apps/api/event', () => tauriEvent())
vi.mock('@tauri-apps/api/webview', () => tauriWebview())
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: vi.fn() }))
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn() }))
vi.mock('./ModelView', () => ({
  default: ({ url, sizeOverlay }: { url: string; sizeOverlay?: { sizes: Size[]; draft: Record<string, number>; activeId: string | null; panelMode: string; rebuilding: boolean; onPickSize: (id: string) => void } }) => (
    <div data-testid="model-view" data-url={url} data-panel-mode={sizeOverlay?.panelMode ?? 'none'}>
      {sizeOverlay?.sizes
        .filter((s) => s.points)
        .map((s) => (
          <button
            key={s.id}
            type="button"
            data-testid={`size-pill-${s.id}`}
            data-active={sizeOverlay.activeId === s.id ? 'true' : 'false'}
            onClick={() => sizeOverlay.onPickSize(s.id)}
          >
            {sizeOverlay.draft[s.id] ?? s.value} mm
          </button>
        ))}
      {sizeOverlay?.rebuilding && <span data-testid="size-stage-working">Rebuilding</span>}
    </div>
  ),
}))

import StudioApp from './StudioApp'
import { ADD_SIZES_PROMPT } from './sizeSession'

Element.prototype.scrollIntoView = vi.fn()

afterEach(() => {
  cleanup()
  resetSidecar()
  vi.useRealTimers()
})

const opening: Size = {
  id: 'opening',
  label: 'Opening',
  path: ['opening'],
  unit: 'mm',
  min: 20,
  max: 60,
  step: 1,
  points: [
    [-18, 0, 4],
    [18, 0, 4],
  ],
  value: 36,
}

const depth: Size = {
  id: 'depth',
  label: 'Hook depth',
  path: ['depth'],
  unit: 'mm',
  min: 25,
  max: 70,
  step: 0.5,
  value: 40,
}

const hookProject: Project = { ...projectA, title: 'Under-desk headphone hook' }
const blenderProject: Project = { ...projectB, title: 'Sculpted figurine', engine: 'blender' }

const hookFiles: ProjectFile[] = [
  { rel: 'hook.stl', size: 4096, modifiedMs: 10 },
  { rel: 'params.json', size: 120, modifiedMs: 9 },
  { rel: 'sizes.json', size: 220, modifiedMs: 9 },
]

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

async function openHook() {
  render(<StudioApp />)
  const card = await screen.findByTestId(`recent-${hookProject.id}`)
  fireEvent.click(card)
  await screen.findByTestId('project-screen')
}

describe('Jig screens (frames 10 and 11) in StudioApp', () => {
  it('opens Frame 11 from Adjust the sizes, edits by typing and slider, validates ranges, shows checks + stale outputs, offers Make new print file, and resets to opened values', async () => {
    let modelVersion = 10
    let disk = [opening, depth]
    const applyResults: AppliedSizes[] = [
      {
        ok: true,
        sizes: [{ ...opening, value: 38, points: [[-19, 0, 4], [19, 0, 4]] }, depth],
        files: [{ rel: 'hook.stl', size: 4200, modifiedMs: 20 }],
        checks: [
          'hook  WT yes  NM ok  genus 0  size 92.00 x 54.00 x 74.00  bbox (0,0,0)..(92,54,74)  vol 42180',
          'check ok: 1 parts, no unplanned overlap above 1e-6 mm3',
          'fit 30 mm headband fits with 8 mm to spare',
        ],
        stale: ['print', 'guide'],
      },
      {
        ok: true,
        sizes: [opening, depth],
        files: [{ rel: 'hook.stl', size: 4096, modifiedMs: 30 }],
        checks: ['check ok: 1 parts, no unplanned overlap above 1e-6 mm3'],
        stale: [],
      },
    ]

    mockSidecar(
      {
        'sizes.get': async () => ({ sizes: disk }) satisfies Sizes,
        'sizes.apply': async () => {
          modelVersion += 10
          const applied = applyResults.shift()!
          if (applied.ok) disk = applied.sizes
          return applied
        },
        'chat.open': async () => view(hookProject.id),
      },
      [hookProject],
      {},
      { [hookProject.id]: hookFiles },
    )
    // Make studio_files reflect updated modifiedMs on refresh
    const origImpl = invokeMock.getMockImplementation()!
    invokeMock.mockImplementation((cmd: string, args: { method: string; params: Record<string, unknown>; project?: string }) => {
      if (cmd === 'studio_files' && args.project === hookProject.id) {
        return Promise.resolve([
          { rel: 'hook.stl', size: 4096, modifiedMs: modelVersion },
          { rel: 'params.json', size: 120, modifiedMs: modelVersion },
          { rel: 'sizes.json', size: 220, modifiedMs: modelVersion },
        ])
      }
      return origImpl(cmd, args)
    })

    await openHook()
    const adjustBtn = await screen.findByRole('button', { name: 'Adjust the sizes' })
    fireEvent.click(adjustBtn)

    const panel = await screen.findByTestId('all-sizes-panel')
    expect(within(panel).getByText(/with no AI/i)).toBeTruthy()
    const saveVersionBtn = screen.getByRole('button', { name: 'Save as a new version' }) as HTMLButtonElement
    expect(saveVersionBtn.disabled).toBe(true)

    // Typing an out-of-range value refuses inline without calling the engine.
    const openingInput = within(panel).getByLabelText('Opening in mm')
    fireEvent.change(openingInput, { target: { value: '99' } })
    fireEvent.keyDown(openingInput, { key: 'Enter' })
    expect(within(panel).getByRole('alert').textContent).toContain('between 20 and 60 mm')
    expect(sidecarCalls('sizes.apply')).toHaveLength(0)

    // Typing an off-step value refuses inline too.
    fireEvent.change(openingInput, { target: { value: '37.5' } })
    fireEvent.keyDown(openingInput, { key: 'Enter' })
    expect(within(panel).getByRole('alert').textContent).toContain('steps of 1 mm')
    expect(sidecarCalls('sizes.apply')).toHaveLength(0)

    // Typing a valid value (38) rebuilds locally with no AI, shows checks + stale outputs, and updates model URL.
    fireEvent.change(openingInput, { target: { value: '38' } })
    fireEvent.keyDown(openingInput, { key: 'Enter' })

    await waitFor(() => expect(sidecarCalls('sizes.apply')).toEqual([{ project: hookProject.id, values: { opening: 38 } }]))
    expect(await within(panel).findByText('One solid, closed part')).toBeTruthy()
    expect(within(panel).getByText('30 mm headband fits with 8 mm to spare')).toBeTruthy()
    expect(within(panel).getByTestId('size-stale').textContent).toContain('print file and guide are now out of date')
    expect(within(panel).getByRole('button', { name: 'Make new print file' })).toBeTruthy()
    await waitFor(() => expect(screen.getByTestId('model-view').getAttribute('data-url')).toContain('?v=20'))

    // Reset restores the values the panel opened with (36 mm).
    fireEvent.click(screen.getByRole('button', { name: 'Reset' }))
    await waitFor(() => expect(sidecarCalls('sizes.apply')).toHaveLength(2))
    expect(sidecarCalls('sizes.apply')[1]).toEqual({ project: hookProject.id, values: { opening: 36 } })
    await waitFor(() => expect((within(panel).getByLabelText('Opening in mm') as HTMLInputElement).value).toBe('36'))

    // Close closes the panel back to the finished screen.
    fireEvent.click(within(panel).getByRole('button', { name: 'Close' }))
    expect(screen.queryByTestId('all-sizes-panel')).toBeNull()
  })

  it('opens Frame 10 when touching a measurement pill on the part, previews while dragging without per-pixel rebuilds, and rebuilds once on release', async () => {
    const build = deferred<AppliedSizes>()
    mockSidecar(
      {
        'sizes.get': async () => ({ sizes: [opening, depth] }) satisfies Sizes,
        'sizes.apply': () => build.promise,
        'chat.open': async () => view(hookProject.id),
      },
      [hookProject],
      {},
      { [hookProject.id]: hookFiles },
    )

    await openHook()
    const pill = await screen.findByTestId('size-pill-opening')
    fireEvent.click(pill)

    const single = await screen.findByTestId('single-size-panel')
    expect(within(single).getByText(/No AI needed/i)).toBeTruthy()
    expect(within(single).getByText('Was 36 mm')).toBeTruthy()

    const slider = within(single).getByRole('slider', { name: 'Opening' })
    fireEvent.pointerDown(slider)
    fireEvent.change(slider, { target: { value: '37' } })
    fireEvent.change(slider, { target: { value: '38' } })
    fireEvent.change(slider, { target: { value: '40' } })
    fireEvent.change(slider, { target: { value: '38' } })

    // Live preview updates pill & shows not built yet, with zero engine calls during drag.
    expect(screen.getByTestId('size-pill-opening').textContent).toBe('38 mm')
    expect(within(single).getByText(/Not built yet/i)).toBeTruthy()
    expect(sidecarCalls('sizes.apply')).toHaveLength(0)

    // Releasing pointer triggers ONE rebuild.
    fireEvent.pointerUp(window)
    await waitFor(() => expect(sidecarCalls('sizes.apply')).toEqual([{ project: hookProject.id, values: { opening: 38 } }]))
    expect(screen.getByTestId('size-stage-working')).toBeTruthy()

    await act(async () => {
      build.resolve({
        ok: true,
        sizes: [{ ...opening, value: 38, points: [[-19, 0, 4], [19, 0, 4]] }, depth],
        files: [],
        checks: ['check ok: 1 parts, no unplanned overlap above 1e-6 mm3'],
        stale: [],
      })
    })
    await waitFor(() => expect(screen.queryByTestId('size-stage-working')).toBeNull())
    expect(within(single).getByText('One solid, closed part')).toBeTruthy()

    // "All sizes" switches cleanly to Frame 11.
    fireEvent.click(within(single).getByRole('button', { name: 'All sizes' }))
    expect(await screen.findByTestId('all-sizes-panel')).toBeTruthy()
  })

  it('shows the engine refusal reason while keeping the old part when a rebuild is refused', async () => {
    mockSidecar(
      {
        'sizes.get': async () => ({ sizes: [opening] }) satisfies Sizes,
        'sizes.apply': async () => ({ ok: false, reason: 'FAIL opening hits the screw hole' }) satisfies AppliedSizes,
        'chat.open': async () => view(hookProject.id),
      },
      [hookProject],
      {},
      { [hookProject.id]: hookFiles },
    )

    await openHook()
    fireEvent.click(await screen.findByRole('button', { name: 'Adjust the sizes' }))
    const panel = await screen.findByTestId('all-sizes-panel')
    const input = within(panel).getByLabelText('Opening in mm')
    fireEvent.change(input, { target: { value: '58' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    const err = await within(panel).findByTestId('size-error')
    expect(err.textContent).toContain('opening hits the screw hole')
    expect(err.textContent).toContain('previous part is still shown')
    // Input reverts to the old built value (36) that is still on disk.
    await waitFor(() => expect((input as HTMLInputElement).value).toBe('36'))
  })

  it('offers a user-sent AI draft when a manifold design has no sizes, and shows the plain reason for Blender designs', async () => {
    mockSidecar(
      {
        'sizes.get': async ({ project }) =>
          project === blenderProject.id
            ? { sizes: [], reason: 'Blender designs do not support adjustable sizes yet.' }
            : { sizes: [], reason: 'This design has no adjustable sizes.' },
        'chat.open': async ({ project }) => view(String(project)),
      },
      [hookProject, blenderProject],
      {},
      {
        [hookProject.id]: [{ rel: 'hook.stl', size: 4096, modifiedMs: 10 }],
        [blenderProject.id]: [{ rel: 'figurine.stl', size: 4096, modifiedMs: 10 }],
      },
    )

    await openHook()
    expect(screen.queryByRole('button', { name: 'Adjust the sizes' })).toBeNull()
    const unavailable = await screen.findByTestId('sizes-unavailable')
    expect(unavailable.textContent).toContain('This uses AI')

    fireEvent.click(within(unavailable).getByRole('button', { name: 'Ask for adjustable sizes' }))
    // Fills the reply box for the person to send themselves — never auto-sends.
    const box = screen.getByPlaceholderText('Ask for a change…') as HTMLTextAreaElement
    expect(box.value).toBe(ADD_SIZES_PROMPT)
    expect(sidecarCalls('chat.send')).toHaveLength(0)

    // Switch to the Blender project -> shows plain reason and no AI draft button.
    fireEvent.click(screen.getByRole('button', { name: 'Home' }))
    fireEvent.click(await screen.findByTestId(`recent-${blenderProject.id}`))
    await screen.findByTestId('project-screen')
    const blenderNote = await screen.findByTestId('sizes-unavailable')
    expect(blenderNote.textContent).toContain('Blender designs do not support adjustable sizes yet.')
    expect(within(blenderNote).queryByRole('button')).toBeNull()
  })

  it('ends in a true picture when leaving mid-build or when the engine restarts mid-build', async () => {
    const build = deferred<AppliedSizes>()
    let diskOpening = 36
    mockSidecar(
      {
        'sizes.get': async () => ({ sizes: [{ ...opening, value: diskOpening }] }) satisfies Sizes,
        'sizes.apply': () => build.promise,
        'chat.open': async ({ project }) => view(String(project)),
      },
      [hookProject, blenderProject],
      {},
      {
        [hookProject.id]: hookFiles,
        [blenderProject.id]: [{ rel: 'other.stl', size: 1024, modifiedMs: 5 }],
      },
    )

    await openHook()
    fireEvent.click(await screen.findByRole('button', { name: 'Adjust the sizes' }))
    const panel = await screen.findByTestId('all-sizes-panel')
    const input = within(panel).getByLabelText('Opening in mm')
    fireEvent.change(input, { target: { value: '38' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(screen.getByTestId('size-stage-working')).toBeTruthy())

    // Engine restarts mid-build.
    emit({ type: 'engine', state: 'restarting', detail: 'restarting' })
    await act(async () => {
      build.reject(new Error('The engine restarted before it answered. Try again.'))
    })
    await waitFor(() => expect(screen.queryByTestId('size-stage-working')).toBeNull())
    expect(within(panel).getByTestId('size-error').textContent).toContain('engine restarted')

    // Engine returns ready with true disk value (38 if atomic swap won before crash).
    diskOpening = 38
    emit({ type: 'ready', version: '0.4.0' })
    await waitFor(() => expect((within(panel).getByLabelText('Opening in mm') as HTMLInputElement).value).toBe('38'))
  })

  it('still allows local size adjustments when signed out of AI providers', async () => {
    mockSidecar(
      {
        'setup.check': async () => [{ kind: 'login', provider: 'anthropic', name: 'Anthropic', fix: 'Sign in to Anthropic.' }],
        'auth.status': async () => [{ provider: 'anthropic', name: 'Anthropic', login: null, kinds: ['api_key', 'oauth'] }],
        'sizes.get': async () => ({ sizes: [opening] }) satisfies Sizes,
        'sizes.apply': async () => ({
          ok: true,
          sizes: [{ ...opening, value: 38 }],
          files: [],
          checks: ['check ok: 1 parts, no unplanned overlap above 1e-6 mm3'],
          stale: [],
        }),
        'chat.open': async () => view(hookProject.id),
      },
      [hookProject],
      {},
      { [hookProject.id]: hookFiles },
    )

    await openHook()
    expect(await screen.findByText('You’re signed out of Claude')).toBeTruthy()
    fireEvent.click(await screen.findByRole('button', { name: 'Adjust the sizes' }))
    const panel = await screen.findByTestId('all-sizes-panel')
    const input = within(panel).getByLabelText('Opening in mm')
    fireEvent.change(input, { target: { value: '38' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    await waitFor(() => expect(sidecarCalls('sizes.apply')).toEqual([{ project: hookProject.id, values: { opening: 38 } }]))
    expect(await within(panel).findByText('One solid, closed part')).toBeTruthy()
  })

  it('stops repeating the chat’s old sizes once a size changed here, also after the app opened again', async () => {
    const entries = [{ id: 2, kind: 'assistant', text: 'It holds a headband up to 36 mm wide.', calls: [], model: hookProject.model }]
    for (const resized of [false, true]) {
      mockSidecar(
        {
          'sizes.get': async () => ({ sizes: [opening, depth], ...(resized ? { resized: true as const } : {}) }) satisfies Sizes,
          'chat.open': async () => ({ ...view(hookProject.id), entries }),
        },
        [hookProject],
        {},
        { [hookProject.id]: hookFiles },
      )
      await openHook()
      await screen.findByRole('button', { name: 'Adjust the sizes' })
      const said = document.querySelector('.stage-subtitle')?.textContent
      if (resized) expect(said).toBe('You changed its sizes on this Mac since the last message.')
      else expect(said).not.toContain('You changed its sizes')
      cleanup()
      resetSidecar()
    }
  })
})
