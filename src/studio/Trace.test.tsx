import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Turn } from '../../sidecar/src/protocol'
import { ChatView } from './Chat'
import Trace, { clock } from './Trace'
import { type HandoffItem, STOPPED, type ToolItem, type TraceItem } from './transcript'

const NOW = Date.UTC(2026, 10, 9, 12, 0, 0)

const write = (id: string, more: Partial<ToolItem> = {}): ToolItem => ({
  kind: 'tool', id, action: 'write', label: 'Wrote', doing: 'Writing', summary: `${id}.py`, detail: `${id}.py`, state: 'running', ...more,
})
const slice: ToolItem = { kind: 'tool', id: 's1', action: 'slice', label: 'Sliced', doing: 'Slicing', summary: 'print/grid.3mf', detail: '{}', state: 'running' }

const trace = (lines: TraceItem['lines'], running: boolean): TraceItem => ({ kind: 'trace', id: lines[0].kind === 'tool' ? lines[0].id : 'x', lines, running })
const head = () => screen.getByTestId('trace').querySelector('button') as HTMLButtonElement
/** What a reader sees, without the white space in the icons' markup. */
const text = (element: Element | null) => element?.textContent?.replace(/\s+/g, ' ').trim()

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
  vi.setSystemTime(NOW)
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('Trace', () => {
  it('follows a new tool step inside the transcript without scrolling the draft controls away', ({ onTestFinished }) => {
    const turn: Turn = { requestId: 'r1', model: { provider: 'anthropic', modelId: 'claude-opus-5-5' }, thinking: 'high', tools: [], instructions: '', app: '0.2.2', startedMs: NOW }
    const chat = (lines: TraceItem['lines']) => (
      <ChatView items={[trace(lines, true)]} running buildTurn={turn} onError={() => {}} />
    )
    const previous = Element.prototype.scrollIntoView
    onTestFinished(() => { Element.prototype.scrollIntoView = previous })
    Element.prototype.scrollIntoView = vi.fn()
    const { rerender } = render(chat([write('grid')]))
    const messages = screen.getByTestId('messages')
    Object.defineProperty(messages, 'scrollHeight', { value: 320 })
    rerender(chat([write('grid', { state: 'done' }), slice]))
    expect(messages.scrollTop).toBe(messages.scrollHeight - messages.clientHeight)
    expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled()
  })

  it('starts open, folds to one summary line, and opens again', () => {
    render(<Trace trace={trace([write('grid', { state: 'done', result: 'ok' }), slice], true)} startedMs={NOW - 39_000} onError={() => {}} />)
    expect(text(head())).toBe('Working for 0:392 steps')
    expect(head().getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText('Wrote')).toBeTruthy()
    expect(screen.getByText('Slicing')).toBeTruthy()

    fireEvent.click(head())
    expect(head().getAttribute('aria-expanded')).toBe('false')
    // Folded, the latest step stands for the rest, with the count and the time.
    expect(text(head())).toBe('Slicing2 steps, 0:39')
    expect(screen.queryByText('Wrote')).toBeNull()
    expect(screen.queryByText('grid.py', { selector: '.step-target' })).toBeNull()

    act(() => vi.advanceTimersByTime(1000))
    expect(text(head())).toBe('Slicing2 steps, 0:40')

    fireEvent.click(head())
    expect(head().getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText('Wrote')).toBeTruthy()
    expect(screen.getByText('grid.py', { selector: '.step-target' })).toBeTruthy()
  })

  it('keeps the latest step flagged on the summary line when it failed', () => {
    render(<Trace trace={trace([write('grid', { state: 'done', result: 'ok' }), { ...slice, state: 'failed', result: 'no Bambu Studio' }], true)} startedMs={NOW - 23_000} onError={() => {}} />)
    fireEvent.click(head())
    expect(text(head())).toBe('Slicedfailed2 steps, 0:23')
  })

  it('stands for the folded trace with the step that still runs, not one that finished after it started', () => {
    const run: ToolItem = { kind: 'tool', id: 'r1', action: 'run', label: 'Ran', doing: 'Running', summary: 'uv run python build/model.py', detail: '', state: 'running' }
    render(<Trace trace={trace([run, write('grid', { state: 'done', result: 'ok' })], true)} startedMs={undefined} onError={() => {}} />)
    fireEvent.click(head())
    expect(text(head())).toBe('Running2 steps')
  })

  it('says each step in the past tense once done and in the present while it runs', () => {
    render(
      <Trace
        trace={trace([write('done', { state: 'done', result: 'ok' }), write('failed', { state: 'failed', result: 'disk full' }), write('running')], true)}
        startedMs={undefined}
        onError={() => {}}
      />,
    )
    const line = (target: string) => text(screen.getByText(target, { selector: '.step-target' }).closest('summary'))
    expect(line('done.py')).toBe('Wrotedone.py')
    expect(line('failed.py')).toBe('Wrotefailed.pyfailed')
    expect(line('running.py')).toBe('Writingrunning.py')
    expect(text(head())).toBe('Working3 steps')
  })

  it('says an ended turn worked, and one cut off part way through a step stopped, with that step in the present', () => {
    const { unmount } = render(<Trace trace={trace([write('a', { state: 'done', result: 'ok' }), write('f', { state: 'failed', result: 'disk full' })], false)} startedMs={NOW - 5000} onError={() => {}} />)
    expect(text(head())).toBe('Worked2 steps')
    unmount()
    render(<Trace trace={trace([write('a', { state: 'done', result: 'ok' }), write('b', { state: 'stopped', result: STOPPED })], false)} startedMs={undefined} onError={() => {}} />)
    expect(text(head())).toBe('Stopped2 steps')
    expect(text(screen.getByText('b.py', { selector: '.step-target' }).closest('summary'))).toBe('Writingb.pystopped')
  })

  it('keeps what the agent said between steps in its place', () => {
    render(<Trace trace={trace([write('a', { state: 'done', result: 'ok' }), { kind: 'note', text: 'Now the **print** file.' }, slice], true)} startedMs={undefined} onError={() => {}} />)
    const lines = screen.getAllByRole('listitem').map((li) => text(li.querySelector('summary') ?? li))
    expect(lines).toEqual(['Wrotea.py', 'Now the print file.', 'Slicingprint/grid.3mf'])
    expect(screen.getByText('print').tagName).toBe('STRONG')
  })

  it('says how long each finished step took, in seconds and then as a clock', () => {
    render(
      <Trace
        trace={trace([write('quick', { state: 'done', durationMs: 300 }), write('two', { state: 'done', durationMs: 2900 }), write('long', { state: 'failed', durationMs: 81_000 })], false)}
        startedMs={undefined}
        onError={() => {}}
      />,
    )
    const line = (target: string) => text(screen.getByText(target, { selector: '.step-target' }).closest('summary'))
    expect(line('quick.py')).toBe('Wrotequick.py<1s')
    expect(line('two.py')).toBe('Wrotetwo.py2s')
    expect(line('long.py')).toBe('Wrotelong.py1:21failed')
  })

  it('shows no time on a running step or on a step from an imported chat', () => {
    const imported: ToolItem = { kind: 'tool', id: 'imported-2', action: 'run', label: 'Ran', doing: 'Ran', summary: 'Build the clip', detail: 'Build the clip', state: 'done', result: 'ok' }
    render(<Trace trace={trace([imported, write('running')], true)} startedMs={undefined} onError={() => {}} />)
    const line = (target: string) => text(screen.getByText(target, { selector: '.step-target' }).closest('summary'))
    expect(line('Build the clip')).toBe('RanBuild the clip')
    expect(line('running.py')).toBe('Writingrunning.py')
  })
})

describe('clock', () => {
  it('reads like a clock', () => {
    expect(clock(39_000)).toBe('0:39')
    expect(clock(14 * 60_000 + 5000)).toBe('14:05')
    expect(clock(3_725_000)).toBe('1:02:05')
    expect(clock(-2000)).toBe('0:00')
  })
})

describe('a handoff in the chat', () => {
  const opus = { provider: 'anthropic', modelId: 'claude-opus-5-5' }
  const astra = { provider: 'openai-codex', modelId: 'gpt-6-astra' }
  const task = 'Check that bracket.stl fits a 25 mm pole.'
  const running: HandoffItem = {
    kind: 'handoff', id: 'h1', lead: opus, helper: astra, task, state: 'running', startedMs: NOW - 42_000,
    progress: { steps: 3, doing: 'Running uv run python fit.py' },
  }
  const chat = (handoff: HandoffItem) => (
    <ChatView items={[trace([write('grid', { state: 'done', result: 'ok' })], false), handoff]} running startedMs={NOW - 60_000} onError={() => {}} />
  )
  const entry = () => screen.getByTestId('handoff')

  it('shows the task and the helper\'s progress with the trace folded, and is the only line that says the turn works', () => {
    Element.prototype.scrollIntoView = vi.fn()
    const { rerender } = render(chat(running))
    fireEvent.click(head())
    expect(head().getAttribute('aria-expanded')).toBe('false')
    expect(entry().getAttribute('data-state')).toBe('running')
    expect(text(entry())).toBe(`LeadOpus 5.5askedhelperAstra0:42Task${task}Running uv run python fit.py3 steps`)
    expect(screen.queryByTestId('working')).toBeNull()
    act(() => void vi.advanceTimersByTime(2000))
    expect(text(entry().querySelector('.trace-head'))).toBe('LeadOpus 5.5askedhelperAstra0:44')

    rerender(chat({ ...running, state: 'done', durationMs: 68_000, result: 'Fits.', progress: undefined }))
    expect(text(entry())).toBe(`LeadOpus 5.5askedhelperAstra1:08Task${task}ResultFits.`)
    rerender(chat({ ...running, state: 'failed', durationMs: 31_000, result: 'Helper Astra failed.', progress: undefined }))
    expect(entry().getAttribute('data-state')).toBe('failed')
    expect(text(entry().querySelector('.handoff-result'))).toBe('failedHelper Astra failed.')
  })

  it('shows each of two turns\' handoffs when a provider gave both calls the same id', () => {
    Element.prototype.scrollIntoView = vi.fn()
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const done = (helper: typeof opus, result: string): HandoffItem => ({ ...running, helper, state: 'done', result, progress: undefined })
    render(<ChatView items={[done(astra, 'Fits.'), done(opus, 'Fits too.')]} running={false} startedMs={undefined} onError={() => {}} />)
    expect(screen.getAllByTestId('handoff').map((e) => text(e.querySelector('.handoff-result')))).toEqual(['ResultFits.', 'ResultFits too.'])
    expect(errors.mock.calls.filter(([message]) => String(message).includes('same key'))).toEqual([])
    errors.mockRestore()
  })
})
