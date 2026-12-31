import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import type { ProjectFile } from './api'
import {
  deriveBuildProgress,
  formatBuildElapsed,
  STAGE_HEADLINE,
  UNKNOWN_WORK_HEADLINE,
  type BuildStageKind,
} from './buildStage'
import type { Action, ChatItem, HandoffItem, StepState, ToolItem } from './transcript'

const user = (text = 'Make a hook'): ChatItem => ({ kind: 'user', text, images: [], files: [] })

const tool = (
  id: string,
  action: Action,
  summary: string,
  state: StepState = 'running',
  extra: Partial<ToolItem> = {},
): ToolItem => ({
  kind: 'tool',
  id,
  action,
  label: action === 'other' ? extra.label ?? summary : action,
  doing: extra.doing ?? action,
  summary,
  detail: summary,
  state,
  ...extra,
})

const trace = (lines: ToolItem[], running = true, id = 'tr-1'): ChatItem => ({
  kind: 'trace',
  id,
  running,
  lines,
})

const handoff = (
  id: string,
  task: string,
  state: StepState = 'running',
  doing?: string,
): HandoffItem => ({
  kind: 'handoff',
  id,
  lead: { provider: 'anthropic', modelId: 'claude-opus-5-5' },
  helper: { provider: 'openai-codex', modelId: 'gpt-6.1-sol' },
  task,
  state,
  progress: doing !== undefined ? { steps: 1, doing } : undefined,
})

const file = (rel: string, modifiedMs: number): ProjectFile => ({ rel, size: 1024, modifiedMs })

describe('deriveBuildProgress', () => {
  it('progresses monotonically through every real stage from start to print file', () => {
    const checkOk = 'hook  WT yes  NM ok  genus 0  size 92.00 x 54.00 x 74.00\ncheck ok: 1 parts, no unplanned overlap'

    const snapshots: [ChatItem[], ProjectFile[], BuildStageKind, string][] = [
      [[user()], [], 'getting-started', 'Getting started'],
      [[user(), trace([tool('c1', 'read', 'refs/desk.jpg', 'running')])], [], 'getting-started', 'Getting started'],
      [[user(), trace([tool('c1', 'write', 'params.json', 'running')])], [], 'outline', 'Drawing the outline'],
      [
        [user(), trace([tool('c1', 'write', 'params.json', 'done'), tool('c2', 'write', 'build/model.py', 'running')])],
        [],
        'outline',
        'Drawing the outline',
      ],
      [
        [
          user(),
          trace([
            tool('c1', 'write', 'params.json', 'done'),
            tool('c2', 'write', 'build/model.py', 'done'),
            tool('c3', 'run', 'uv run python build/model.py', 'running'),
          ]),
        ],
        [file('hook.stl', 10)],
        'shaping',
        'Shaping the part',
      ],
      [
        [
          user(),
          trace([
            tool('c1', 'write', 'params.json', 'done'),
            tool('c2', 'write', 'build/model.py', 'done'),
            tool('c3', 'run', 'uv run python build/model.py', 'done', { result: checkOk }),
            tool('c4', 'read', 'build/preview.png', 'running'),
          ]),
        ],
        [file('hook.stl', 10)],
        'checking',
        'Checking the sizes',
      ],
      [
        [
          user(),
          trace([
            tool('c1', 'write', 'params.json', 'done'),
            tool('c2', 'write', 'build/model.py', 'done'),
            tool('c3', 'run', 'uv run python build/model.py', 'done', { result: checkOk }),
            tool('c4', 'read', 'build/preview.png', 'done'),
            tool('c5', 'write', 'build/guide.py', 'running'),
          ]),
        ],
        [file('hook.stl', 10)],
        'writing-guide',
        'Writing your guide',
      ],
      [
        [
          user(),
          trace([
            tool('c1', 'write', 'params.json', 'done'),
            tool('c2', 'write', 'build/model.py', 'done'),
            tool('c3', 'run', 'uv run python build/model.py', 'done', { result: checkOk }),
            tool('c4', 'read', 'build/preview.png', 'done'),
            tool('c5', 'write', 'build/guide.py', 'done'),
            tool('c6', 'slice', 'print/hook.3mf', 'running'),
          ]),
        ],
        [file('hook.stl', 10), file('guide.html', 12)],
        'print-file',
        'Making the print file',
      ],
    ]

    let prevProgress = 0
    for (const [items, files, expectedKind, expectedHeadline] of snapshots) {
      const result = deriveBuildProgress(items, files, { running: true })
      expect(result.stage.kind).toBe(expectedKind)
      expect(result.headline).toBe(expectedHeadline)
      expect(result.progress).toBeGreaterThanOrEqual(prevProgress)
      expect(result.progress).toBeLessThan(1)
      expect(result.headline).not.toMatch(/left|remaining|eta|%/i)
      prevProgress = result.progress
    }

    // Completed steps are ticked accurately at print-file stage.
    const last = deriveBuildProgress(snapshots[snapshots.length - 1][0], snapshots[snapshots.length - 1][1], { running: true })
    expect(last.steps.map((s) => [s.id, s.state])).toEqual([
      ['sizes', 'done'],
      ['outline', 'done'],
      ['shaping', 'done'],
      ['checking', 'done'],
      ['writing-guide', 'done'],
      ['print-file', 'now'],
    ])
  })

  it('gives an honest general headline for unknown work without moving the bar backwards', () => {
    const unknownOnly = deriveBuildProgress([user(), trace([tool('c1', 'other', '', 'running', { label: 'custom_probe' })])], [], { running: true })
    expect(unknownOnly.stage.kind).toBe('getting-started')
    expect(unknownOnly.headline).toBe(UNKNOWN_WORK_HEADLINE)
    expect(unknownOnly.unknownWork).toBe(true)

    const afterShaping = deriveBuildProgress(
      [
        user(),
        trace([
          tool('c1', 'run', 'uv run python build/model.py', 'done'),
          tool('c2', 'other', '', 'running', { label: 'custom_probe' }),
        ]),
      ],
      [],
      { running: true },
    )
    expect(afterShaping.stage.kind).toBe('shaping')
    expect(afterShaping.headline).toBe(UNKNOWN_WORK_HEADLINE)
    expect(afterShaping.progress).toBeGreaterThan(unknownOnly.progress)
  })

  it('handles out-of-order and repeated events without running backwards or duplicating steps', () => {
    // Out-of-order: checking completes before an earlier write finishes, then repeated edits arrive.
    const seq1 = [
      user(),
      trace([
        tool('c1', 'write', 'params.json', 'running'),
        tool('c2', 'run', 'uv run python build/model.py', 'done'),
        tool('c3', 'read', 'build/preview.png', 'done'),
      ]),
    ]
    const r1 = deriveBuildProgress(seq1, [], { running: true })
    expect(r1.stage.kind).toBe('checking')

    // Repeated events of earlier stage (revising model.py and params.json multiple times).
    const seq2 = [
      user(),
      trace([
        tool('c1', 'write', 'params.json', 'done'),
        tool('c2', 'run', 'uv run python build/model.py', 'done'),
        tool('c3', 'read', 'build/preview.png', 'done'),
        tool('c4', 'write', 'params.json', 'running'),
        tool('c5', 'write', 'build/model.py', 'running'),
        tool('c5', 'write', 'build/model.py', 'done'), // duplicate id with updated state
      ]),
    ]
    const r2 = deriveBuildProgress(seq2, [], { running: true })
    expect(r2.stage.kind).toBe('checking')
    expect(r2.progress).toBe(r1.progress)
    expect(r2.steps.filter((s) => s.id === 'outline')).toHaveLength(1)
  })

  it('maps Blender tools and helper handoffs honestly', () => {
    const blender = deriveBuildProgress(
      [
        user(),
        trace([
          tool('b1', 'other', '', 'done', { label: 'object' }),
          tool('b2', 'other', '', 'done', { label: 'rebuild' }),
          tool('b3', 'other', '', 'running', { label: 'measure' }),
        ]),
      ],
      [],
      { running: true },
    )
    expect(blender.stage.kind).toBe('checking')
    expect(blender.steps.find((s) => s.id === 'shaping')?.state).toBe('done')
    expect(blender.steps.find((s) => s.id === 'checking')?.state).toBe('now')

    const withHelper = deriveBuildProgress(
      [user(), handoff('h1', 'Check screw hole wall thickness', 'running', 'Reading build/preview.png')],
      [],
      { running: true },
    )
    expect(withHelper.stage.kind).toBe('checking')
    expect(withHelper.helperStep).toBe('Reading build/preview.png')
  })

  it('shows only print-file step on a print-file-only turn and ignores prior turns', () => {
    const items: ChatItem[] = [
      user('Make a hook'),
      trace([tool('old1', 'write', 'params.json', 'done'), tool('old2', 'run', 'uv run python build/model.py', 'done')], false, 'tr-old'),
      user('Make the print file.'),
      trace([tool('c1', 'slice', 'print/hook.3mf', 'running')], true, 'tr-new'),
    ]
    const result = deriveBuildProgress(items, [file('hook.stl', 5)], {
      running: true,
      hadModelBeforeTurn: true,
      initialModelModifiedMs: 5,
    })
    expect(result.stage.kind).toBe('print-file')
    expect(result.steps.map((s) => [s.id, s.state])).toEqual([['print-file', 'now']])
  })

  it('never marks a failed or stopped step as done, nor a stopped turn as whole', () => {
    const items: ChatItem[] = [
      user(),
      trace([
        tool('c1', 'write', 'params.json', 'done'),
        tool('c2', 'run', 'uv run python build/model.py', 'stopped'),
      ], false),
    ]
    const result = deriveBuildProgress(items, [], { running: false })
    expect(result.steps.find((s) => s.id === 'sizes')?.state).toBe('done')
    expect(result.steps.find((s) => s.id === 'shaping')?.state).not.toBe('done')
    expect(result.progress).toBeLessThan(1)
  })

  it('names the work happening now when the agent goes back to the model, while the bar stays', () => {
    const steps = [tool('c1', 'write', 'params.json', 'done'), tool('c2', 'run', 'uv run python build/model.py', 'done'), tool('c3', 'write', 'build/guide.py', 'done')]
    const guide = deriveBuildProgress([user(), trace(steps)], [], { running: true })
    expect(guide.headline).toBe('Writing your guide')
    const back = deriveBuildProgress([user(), trace([...steps, tool('c4', 'run', 'uv run python build/model.py', 'running')])], [], { running: true })
    expect(back.headline).toBe('Shaping the part')
    expect(back.progress).toBe(guide.progress)
  })

  it('keeps progress monotonically non-decreasing for any sequence of events (property test)', () => {
    const stepArb = fc.record({
      id: fc.constantFrom('a', 'b', 'c', 'd', 'e', 'f'),
      action: fc.constantFrom<Action>('read', 'write', 'run', 'slice', 'other'),
      summary: fc.constantFrom(
        'refs/photo.jpg',
        'params.json',
        'build/model.py',
        'uv run python build/model.py',
        'build/preview.png',
        'build/guide.py',
        'print/part.3mf',
        'unknown.bin',
      ),
      label: fc.constantFrom('object', 'rebuild', 'measure', 'mystery_tool'),
      state: fc.constantFrom<StepState>('running', 'done', 'failed', 'stopped'),
    })

    fc.assert(
      fc.property(fc.array(stepArb, { minLength: 0, maxLength: 16 }), (rawSteps) => {
        let prev = 0
        const acc: ToolItem[] = []
        for (const raw of rawSteps) {
          acc.push(tool(raw.id, raw.action, raw.summary, raw.state, { label: raw.label }))
          const out = deriveBuildProgress([user(), trace([...acc], true)], [], { running: true })
          expect(out.progress).toBeGreaterThanOrEqual(prev)
          expect(out.progress).toBeGreaterThan(0)
          expect(out.progress).toBeLessThan(1)
          expect(Object.keys(STAGE_HEADLINE)).toContain(out.stage.kind)
          prev = out.progress
        }
      }),
      { numRuns: 200 },
    )
  })
})

describe('formatBuildElapsed', () => {
  it('formats seconds, minutes+seconds, and hours+minutes without claiming time left', () => {
    expect(formatBuildElapsed(0)).toBe('0 s')
    expect(formatBuildElapsed(42_900)).toBe('42 s')
    expect(formatBuildElapsed(73_000)).toBe('1 min 13 s')
    expect(formatBuildElapsed(3_725_000)).toBe('1 h 2 min')
  })
})
