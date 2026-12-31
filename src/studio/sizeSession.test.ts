import { describe, expect, it, vi } from 'vitest'
import type { AppliedSizes, Size, Sizes } from '../../sidecar/src/protocol'
import {
  createSizeSession,
  describeStale,
  fitsSize,
  formatRebuildChecks,
  parseTypedSize,
  stepSize,
  type SizeContextInput,
} from './sizeSession'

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

const thickness: Size = {
  id: 'wall',
  label: 'Wall thickness',
  path: ['wall'],
  unit: 'mm',
  min: 1.5,
  max: 6.0,
  step: 0.5,
  value: 3.0,
}

const baseContext = (overrides: Partial<SizeContextInput> = {}): SizeContextInput => ({
  project: 'p-hook',
  hasModel: true,
  running: false,
  engineDown: false,
  engineReadyTick: 0,
  tab: 'model',
  filesFingerprint: 'hook.stl:1:100|params.json:1:50|sizes.json:1:50',
  ...overrides,
})

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const flushMicrotasks = async () => {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

describe('size validation, stepping, and formatting', () => {
  it('validates ranges and decimal steps accurately without float drift', () => {
    expect(fitsSize(opening, 20)).toBe(true)
    expect(fitsSize(opening, 60)).toBe(true)
    expect(fitsSize(opening, 19)).toBe(false)
    expect(fitsSize(opening, 61)).toBe(false)
    expect(fitsSize(opening, 36.5)).toBe(false)

    const fine = { min: 1.0, max: 3.0, step: 0.1 }
    expect(fitsSize(fine, 1.3)).toBe(true)
    expect(fitsSize(fine, 2.7)).toBe(true)
    expect(fitsSize(fine, 1.35)).toBe(false)
  })

  it('steps cleanly within bounds and recovers from an off-step initial value', () => {
    expect(stepSize(opening, 20, -1)).toBe(20)
    expect(stepSize(opening, 60, 1)).toBe(60)
    expect(stepSize(thickness, 3.0, 1)).toBe(3.5)
    expect(stepSize(thickness, 3.0, -1)).toBe(2.5)
    // Off-step initial value (e.g. 36.4 with step 1) snaps to next valid grid point in the chosen direction.
    expect(stepSize(opening, 36.4, 1)).toBe(37)
    expect(stepSize(opening, 36.4, -1)).toBe(36)
  })

  it('parses typed values with or without mm suffix and refuses out-of-range, off-step, or non-numeric input', () => {
    expect(parseTypedSize(opening, '38')).toEqual({ ok: true, value: 38 })
    expect(parseTypedSize(opening, ' 38 mm ')).toEqual({ ok: true, value: 38 })
    expect(parseTypedSize(thickness, '3.5mm')).toEqual({ ok: true, value: 3.5 })

    const low = parseTypedSize(opening, '12')
    expect(low.ok).toBe(false)
    if (!low.ok) expect(low.reason).toContain('between 20 and 60 mm')

    const offStep = parseTypedSize(opening, '36.5')
    expect(offStep.ok).toBe(false)
    if (!offStep.ok) expect(offStep.reason).toContain('steps of 1 mm')

    expect(parseTypedSize(thickness, '3,5 mm')).toEqual({ ok: true, value: 3.5 })
    expect(parseTypedSize({ ...thickness, max: 2000 }, '1,500').ok).toBe(false)

    const bad = parseTypedSize(opening, 'wide')
    expect(bad.ok).toBe(false)
  })

  it('formats real rebuild checks and stale output summaries', () => {
    expect(
      formatRebuildChecks([
        'hook  WT yes  NM ok  genus 0  size 92.00 x 54.00 x 74.00  bbox (0,0,0)..(92,54,74)  vol 1000',
        'check ok: 1 parts, no unplanned overlap above 1e-6 mm3',
        'fit opening clears 30 mm headband',
      ]),
    ).toEqual(['One solid, closed part', 'Checked size 92 × 54 × 74 mm', 'Opening clears 30 mm headband'])

    expect(describeStale(['print'])).toBe('The print file is now out of date.')
    expect(describeStale(['print', 'guide'])).toBe('The print file and guide are now out of date.')
    expect(describeStale(['print', 'guide', 'drawing'])).toBe('The print file, guide, and drawing are now out of date.')
  })
})

describe('createSizeSession', () => {
  it('previews immediately while dragging without rebuilding per pixel, then rebuilds once on release', async () => {
    const applySizes = vi.fn(async (): Promise<AppliedSizes> => ({
      ok: true,
      sizes: [{ ...opening, value: 38, points: [[-19, 0, 4], [19, 0, 4]] }, thickness],
      files: [{ rel: 'hook.stl', size: 120, modifiedMs: 2 }],
      checks: ['check ok: 1 parts, no unplanned overlap above 1e-6 mm3'],
      stale: ['print'],
    }))
    const onRefreshFiles = vi.fn()
    const session = createSizeSession({
      getSizes: vi.fn(async (): Promise<Sizes> => ({ sizes: [opening, thickness] })),
      applySizes,
      onRefreshFiles,
    })

    session.setContext(baseContext())
    await flushMicrotasks()
    expect(session.getState().availability.status).toBe('ready')

    session.openSingle('opening')
    session.beginDrag('opening')
    session.previewValue('opening', 37)
    session.previewValue('opening', 38)
    session.previewValue('opening', 39)
    session.previewValue('opening', 38)

    expect(session.getState().draft.opening).toBe(38)
    expect(session.getState().committed.opening).toBe(36)
    expect(applySizes).not.toHaveBeenCalled()

    session.endDrag()
    expect(session.getState().rebuilding).toBe(true)
    expect(applySizes).toHaveBeenCalledTimes(1)
    expect(applySizes).toHaveBeenCalledWith('p-hook', { opening: 38 })

    await flushMicrotasks()
    expect(session.getState().rebuilding).toBe(false)
    expect(session.getState().committed.opening).toBe(38)
    expect(session.getState().checks).toEqual(['One solid, closed part'])
    expect(session.getState().stale).toEqual(['print'])
    expect(onRefreshFiles).toHaveBeenCalledTimes(1)
  })

  it('collapses rapid nudges into one rebuild and serializes two quick changes made while a build is in flight', async () => {
    vi.useFakeTimers()
    try {
      const first = deferred<AppliedSizes>()
      const second = deferred<AppliedSizes>()
      const applySizes = vi
        .fn()
        .mockReturnValueOnce(first.promise)
        .mockReturnValueOnce(second.promise)
      const session = createSizeSession({
        getSizes: vi.fn(async (): Promise<Sizes> => ({ sizes: [opening, thickness] })),
        applySizes,
        onRefreshFiles: vi.fn(),
        debounceMs: 300,
      })

      session.setContext(baseContext())
      await flushMicrotasks()
      session.openAll()

      // Rapid clicks within debounce collapse into one call.
      session.nudgeValue('opening', 37)
      vi.advanceTimersByTime(100)
      session.nudgeValue('opening', 38)
      expect(applySizes).not.toHaveBeenCalled()

      vi.advanceTimersByTime(300)
      expect(applySizes).toHaveBeenCalledTimes(1)
      expect(applySizes).toHaveBeenNthCalledWith(1, 'p-hook', { opening: 38 })
      expect(session.getState().rebuilding).toBe(true)

      // While first build runs, person makes a second change to 40 mm.
      session.beginDrag('opening')
      session.previewValue('opening', 40)
      session.endDrag()
      // Never overlaps sizes.apply while one is already in flight.
      expect(applySizes).toHaveBeenCalledTimes(1)
      expect(session.getState().draft.opening).toBe(40)

      first.resolve({
        ok: true,
        sizes: [{ ...opening, value: 38 }, thickness],
        files: [],
        checks: ['check ok: 1 parts, no unplanned overlap above 1e-6 mm3'],
        stale: [],
      })
      await flushMicrotasks()

      // Automatically kicks off the queued change to 40 mm.
      expect(applySizes).toHaveBeenCalledTimes(2)
      expect(applySizes).toHaveBeenNthCalledWith(2, 'p-hook', { opening: 40 })

      second.resolve({
        ok: true,
        sizes: [{ ...opening, value: 40 }, thickness],
        files: [],
        checks: ['check ok: 1 parts, no unplanned overlap above 1e-6 mm3'],
        stale: ['guide'],
      })
      await flushMicrotasks()

      expect(session.getState().rebuilding).toBe(false)
      expect(session.getState().committed.opening).toBe(40)
      expect(session.getState().draft.opening).toBe(40)
      expect(session.getState().stale).toEqual(['guide'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows the engine refusal reason, leaves old values intact, and re-syncs from disk', async () => {
    const getSizes = vi
      .fn()
      .mockResolvedValueOnce({ sizes: [opening] })
      .mockResolvedValueOnce({ sizes: [opening] })
    const applySizes = vi.fn(async (): Promise<AppliedSizes> => ({
      ok: false,
      reason: 'FAIL wall below 1.2 mm',
    }))
    const onRefreshFiles = vi.fn()
    const session = createSizeSession({ getSizes, applySizes, onRefreshFiles })

    session.setContext(baseContext())
    await flushMicrotasks()
    session.openAll()
    session.commitValueNow('opening', 58)
    await flushMicrotasks()

    expect(session.getState().rebuilding).toBe(false)
    expect(session.getState().failure).toBe('wall below 1.2 mm')
    expect(session.getState().committed.opening).toBe(36)
    expect(session.getState().draft.opening).toBe(36)
    expect(getSizes).toHaveBeenCalledTimes(2)
    expect(onRefreshFiles).toHaveBeenCalledTimes(1)
  })

  it('closes the panel and ignores late rebuild answers when a chat turn starts, then reloads sizes when it ends', async () => {
    const inFlight = deferred<AppliedSizes>()
    const getSizes = vi
      .fn()
      .mockResolvedValueOnce({ sizes: [opening] })
      .mockResolvedValueOnce({ sizes: [{ ...opening, value: 42 }] })
    const session = createSizeSession({
      getSizes,
      applySizes: vi.fn(() => inFlight.promise),
      onRefreshFiles: vi.fn(),
    })

    session.setContext(baseContext())
    await flushMicrotasks()
    session.openAll()
    session.commitValueNow('opening', 38)
    expect(session.getState().rebuilding).toBe(true)

    // Chat turn starts mid-rebuild.
    session.setContext(baseContext({ running: true }))
    expect(session.getState().panel).toEqual({ kind: 'closed' })
    expect(session.getState().rebuilding).toBe(false)

    // Late answer from the abandoned rebuild must not corrupt state.
    inFlight.resolve({
      ok: true,
      sizes: [{ ...opening, value: 38 }],
      files: [],
      checks: ['check ok: 1 parts, no unplanned overlap above 1e-6 mm3'],
      stale: ['print'],
    })
    await flushMicrotasks()
    expect(session.getState().committed.opening).toBe(36)
    expect(session.getState().stale).toEqual([])

    // Chat turn finishes -> reloads real sizes from disk.
    session.setContext(baseContext({ running: false }))
    await flushMicrotasks()
    expect(session.getState().committed.opening).toBe(42)
    expect(session.getState().draft.opening).toBe(42)
  })

  it('reloads when a file changes underneath while the panel is open', async () => {
    const getSizes = vi
      .fn()
      .mockResolvedValueOnce({ sizes: [opening] })
      .mockResolvedValueOnce({ sizes: [{ ...opening, value: 44 }] })
    const session = createSizeSession({
      getSizes,
      applySizes: vi.fn(),
      onRefreshFiles: vi.fn(),
    })

    session.setContext(baseContext())
    await flushMicrotasks()
    session.openAll()
    expect(session.getState().committed.opening).toBe(36)

    // Underlying params.json changed externally.
    session.setContext(baseContext({ filesFingerprint: 'hook.stl:2:100|params.json:2:52|sizes.json:1:50' }))
    await flushMicrotasks()
    expect(session.getState().committed.opening).toBe(44)
    expect(session.getState().draft.opening).toBe(44)
    expect(session.getState().externalNotice).toContain('design files changed')
  })

  it('handles leaving mid-build: switching tabs keeps file refresh for the project, switching projects drops late results', async () => {
    const tabBuild = deferred<AppliedSizes>()
    const onRefreshFiles = vi.fn()
    const session = createSizeSession({
      getSizes: vi.fn(async (p): Promise<Sizes> => ({ sizes: [{ ...opening, value: p === 'p-hook' ? 36 : 25 }] })),
      applySizes: vi.fn(() => tabBuild.promise),
      onRefreshFiles,
    })

    session.setContext(baseContext())
    await flushMicrotasks()
    session.openAll()
    session.commitValueNow('opening', 38)

    // Leave Model tab for Files mid-build.
    session.setContext(baseContext({ tab: 'files' }))
    expect(session.getState().panel).toEqual({ kind: 'closed' })
    expect(session.getState().rebuilding).toBe(true)

    // Build finishes while on Files tab -> updates committed state & refreshes files so Files/Model stay true.
    tabBuild.resolve({
      ok: true,
      sizes: [{ ...opening, value: 38 }],
      files: [],
      checks: ['check ok: 1 parts, no unplanned overlap above 1e-6 mm3'],
      stale: [],
    })
    await flushMicrotasks()
    expect(session.getState().rebuilding).toBe(false)
    expect(session.getState().committed.opening).toBe(38)
    expect(onRefreshFiles).toHaveBeenCalledTimes(1)

    // Now start another rebuild and switch to a different project mid-build.
    const projectBuild = deferred<AppliedSizes>()
    const onBackgroundRebuilt = vi.fn()
    const session2 = createSizeSession({
      getSizes: vi.fn(async (p): Promise<Sizes> => ({ sizes: [{ ...opening, value: p === 'p-hook' ? 36 : 25 }] })),
      applySizes: vi.fn(() => projectBuild.promise),
      onRefreshFiles: vi.fn(),
      onBackgroundRebuilt,
    })
    session2.setContext(baseContext({ project: 'p-hook' }))
    await flushMicrotasks()
    session2.openAll()
    session2.commitValueNow('opening', 40)

    session2.setContext(baseContext({ project: 'p-other' }))
    await flushMicrotasks()
    expect(session2.getState().committed.opening).toBe(25)

    // Old project's rebuild resolves late -> never overwrites p-other!
    projectBuild.resolve({
      ok: true,
      sizes: [{ ...opening, value: 40 }],
      files: [],
      checks: [],
      stale: ['print'],
    })
    await flushMicrotasks()
    expect(session2.getState().project).toBe('p-other')
    expect(session2.getState().committed.opening).toBe(25)
    expect(session2.getState().stale).toEqual([])
    expect(onBackgroundRebuilt).toHaveBeenCalledTimes(1)
  })

  it('recovers cleanly from an engine restart mid-build and re-reads true disk state on ready', async () => {
    const crashed = deferred<AppliedSizes>()
    const getSizes = vi
      .fn()
      .mockResolvedValueOnce({ sizes: [opening] })
      .mockResolvedValueOnce({ sizes: [{ ...opening, value: 36 }] })
    const onRefreshFiles = vi.fn()
    const session = createSizeSession({
      getSizes,
      applySizes: vi.fn(() => crashed.promise),
      onRefreshFiles,
    })

    session.setContext(baseContext())
    await flushMicrotasks()
    session.openAll()
    session.commitValueNow('opening', 38)
    expect(session.getState().rebuilding).toBe(true)

    // Engine crashes/restarts.
    session.setContext(baseContext({ engineDown: true }))
    crashed.reject(new Error('The engine restarted before it answered. Try again.'))
    await flushMicrotasks()
    expect(session.getState().rebuilding).toBe(false)
    expect(session.getState().failure).toContain('engine restarted')
    expect(session.getState().draft.opening).toBe(36)

    // Engine comes back ready -> reloads true state & files from disk.
    session.setContext(baseContext({ engineDown: false, engineReadyTick: 1 }))
    await flushMicrotasks()
    expect(getSizes).toHaveBeenCalledTimes(2)
    expect(onRefreshFiles).toHaveBeenCalledTimes(1)
    expect(session.getState().committed.opening).toBe(36)
  })

  it('resets back to the values the panel opened with, rebuilding only if the disk values changed', async () => {
    const applySizes = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        sizes: [{ ...opening, value: 38 }],
        files: [],
        checks: ['check ok: 1 parts, no unplanned overlap above 1e-6 mm3'],
        stale: [],
      })
      .mockResolvedValueOnce({
        ok: true,
        sizes: [{ ...opening, value: 36 }],
        files: [],
        checks: ['check ok: 1 parts, no unplanned overlap above 1e-6 mm3'],
        stale: [],
      })
    const session = createSizeSession({
      getSizes: vi.fn(async (): Promise<Sizes> => ({ sizes: [opening] })),
      applySizes,
      onRefreshFiles: vi.fn(),
    })

    session.setContext(baseContext())
    await flushMicrotasks()
    session.openAll()
    expect(session.getState().baseline.opening).toBe(36)

    session.commitValueNow('opening', 38)
    await flushMicrotasks()
    expect(session.getState().committed.opening).toBe(38)

    session.reset()
    await flushMicrotasks()
    expect(applySizes).toHaveBeenLastCalledWith('p-hook', { opening: 36 })
    expect(session.getState().committed.opening).toBe(36)
    expect(session.getState().draft.opening).toBe(36)
  })
})

describe('a change made just before leaving', () => {
  /** A sidecar with real disk values: each rebuild waits to be let go, and reads answer what the disk holds. */
  async function openJig() {
    const disk: Record<string, number> = { opening: 36, wall: 3 }
    const waiting: ((refuse?: string) => Promise<void>)[] = []
    const sizes = () => [{ ...opening, value: disk.opening }, { ...thickness, value: disk.wall }]
    const applySizes = vi.fn((_project: string, values: Record<string, number>) =>
      new Promise<AppliedSizes>((resolve) => {
        waiting.push(async (refuse) => {
          if (refuse === undefined) Object.assign(disk, values)
          resolve(refuse === undefined ? { ok: true, sizes: sizes(), files: [], checks: [], stale: ['print'] } : { ok: false, reason: refuse })
          await flushMicrotasks()
        })
      }))
    const deps = { getSizes: vi.fn(async (): Promise<Sizes> => ({ sizes: sizes() })), applySizes, onRefreshFiles: vi.fn(), onBackgroundRebuilt: vi.fn(), onResized: vi.fn(), debounceMs: 60_000 }
    const session = createSizeSession(deps)
    session.setContext(baseContext())
    await flushMicrotasks()
    session.openAll()
    return { session, disk, waiting, asked: () => applySizes.mock.calls.map(([, values]) => values), ...deps }
  }

  const ways: [string, (session: ReturnType<typeof createSizeSession>) => void][] = [
    ['Done', (session) => session.close()],
    ['Save as a new version', (session) => session.markSaved()],
    ['another tab', (session) => session.setContext(baseContext({ tab: 'conversation' }))],
    ['Home', (session) => session.setContext(baseContext({ project: null }))],
  ]
  it.each(ways)('is built, not lost, when the person leaves by %s before the pause ends', async (_way, leave) => {
    const { session, disk, waiting, asked } = await openJig()
    session.nudgeValue('opening', 37)
    leave(session)
    expect(asked()).toEqual([{ opening: 37 }])
    await waiting[0]()
    expect(disk.opening).toBe(37)
  })

  it.each(ways)('is built after the rebuild under way when the person leaves by %s', async (_way, leave) => {
    const { session, disk, waiting, asked } = await openJig()
    session.commitValueNow('opening', 38)
    session.nudgeValue('opening', 40)
    leave(session)
    await waiting[0]()
    expect(asked()).toEqual([{ opening: 38 }, { opening: 40 }])
    await waiting[1]()
    expect(disk.opening).toBe(40)
    if (session.getState().project) expect(session.getState()).toMatchObject({ rebuilding: false, draft: { opening: 40 }, committed: { opening: 40 } })
  })

  it('is built before a quit, an update or going back goes on, with a newer one made meanwhile', async () => {
    const { session, disk, waiting, asked } = await openJig()
    session.commitValueNow('opening', 38)
    session.nudgeValue('opening', 40)
    let done: boolean | undefined
    void session.settle()!.then((built) => (done = built))
    await waiting[0]()
    expect(asked()).toEqual([{ opening: 38 }, { opening: 40 }])
    expect(done).toBeUndefined()
    await waiting[1]()
    await flushMicrotasks()
    expect({ done, opening: disk.opening }).toEqual({ done: true, opening: 40 })
    expect(session.settle()).toBeUndefined()
  })

  it('tells what waits for it that the last change was refused, and never waits without an engine', async () => {
    const { session, waiting } = await openJig()
    session.nudgeValue('opening', 37)
    const settled = session.settle()
    await waiting[0]('FAIL The wall is too thin.')
    expect(await settled).toBe(false)
    session.nudgeValue('opening', 38)
    session.setContext(baseContext({ engineDown: true }))
    expect(session.settle()).toBeUndefined()
    expect(session.getState()).toMatchObject({ draft: { opening: 36 }, failure: expect.stringContaining('engine stopped') })
  })

  it('says so when a message from a phone goes out before the change is built', async () => {
    const { session, asked } = await openJig()
    session.nudgeValue('opening', 37)
    session.setContext(baseContext({ running: true }))
    session.setContext(baseContext())
    await flushMicrotasks()
    expect(asked()).toEqual([])
    expect(session.getState().failure).toContain('before this change was built')
  })

  it('goes back to the size on disk, and says why, when that last change is refused', async () => {
    const { session, waiting } = await openJig()
    session.nudgeValue('opening', 37)
    session.close()
    await waiting[0]('FAIL The wall is too thin.')
    expect(session.getState()).toMatchObject({ draft: { opening: 36 }, failure: 'The wall is too thin.' })
  })

  it('counts each change that was built, also after the person left, and none that was refused', async () => {
    const { session, waiting, onResized } = await openJig()
    session.commitValueNow('opening', 38)
    await waiting[0]()
    session.commitValueNow('opening', 39)
    await waiting[1]('FAIL The wall is too thin.')
    session.commitValueNow('opening', 40)
    session.setContext(baseContext({ project: null }))
    await waiting[2]()
    expect(onResized).toHaveBeenCalledTimes(2)
  })

  it('drops a drag that was never let go', async () => {
    const { session, asked } = await openJig()
    session.beginDrag('opening')
    session.previewValue('opening', 44)
    session.close()
    expect(asked()).toEqual([])
    expect(session.getState().draft.opening).toBe(36)
  })

  it('keeps a change through a read of the disk, and takes the other sizes from it', async () => {
    const { session, disk, asked } = await openJig()
    session.nudgeValue('opening', 37)
    disk.wall = 4
    session.setContext(baseContext({ filesFingerprint: 'changed' }))
    session.refreshFromDisk()
    await flushMicrotasks()
    expect(session.getState().draft).toEqual({ opening: 37, wall: 4 })
    session.close()
    expect(asked()).toEqual([{ opening: 37 }])
  })

  it('never lets a read that began before a rebuild bring the old size back', async () => {
    const { session, waiting, getSizes } = await openJig()
    const old = deferred<Sizes>()
    getSizes.mockImplementationOnce(() => old.promise)
    session.refreshFromDisk()
    session.commitValueNow('opening', 38)
    await waiting[0]()
    old.resolve({ sizes: [opening, thickness] })
    await flushMicrotasks()
    expect(session.getState()).toMatchObject({ committed: { opening: 38 }, draft: { opening: 38 } })
  })

  it('loads the sizes again when React mounts the window a second time', async () => {
    const { session } = await openJig()
    session.dispose()
    session.setContext(baseContext())
    await flushMicrotasks()
    expect(session.getState().availability.status).toBe('ready')
  })
})
