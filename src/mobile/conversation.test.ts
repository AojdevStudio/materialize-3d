import fc from 'fast-check'
import { expect, it } from 'vitest'
import type { ChatItem, HandoffItem, NoteItem, ToolItem, TraceItem } from '../studio/transcript'
import { conversation, type Step } from './conversation'

const model = { provider: 'test', modelId: 'sample' }
const state = fc.constantFrom('running', 'done', 'stopped', 'failed')
const tool: fc.Arbitrary<ToolItem> = fc.record({
  kind: fc.constant('tool'), id: fc.string(), state, action: fc.constantFrom('write', 'run', 'slice', 'read', 'helper', 'other'),
  detail: fc.string(), result: fc.string(), summary: fc.string(), label: fc.string(), doing: fc.string(),
})
const handoff: fc.Arbitrary<HandoffItem> = fc.record({
  kind: fc.constant('handoff'), id: fc.string(), state, lead: fc.constant(model), helper: fc.constant(model), task: fc.string(), result: fc.string(),
})
const note: fc.Arbitrary<NoteItem> = fc.record({ kind: fc.constant('note'), text: fc.string() })
const trace: fc.Arbitrary<TraceItem> = fc.tuple(tool, fc.array(fc.oneof(tool, note))).map(([first, rest]) => ({
  kind: 'trace', id: first.id, running: false, lines: [first, ...rest],
}))
const turn = fc.record({
  question: fc.string(), answers: fc.array(fc.string()), work: fc.array(fc.oneof(trace, handoff)),
})

it('keeps every message, call, handoff and note in order and groups only adjacent like steps in one turn', () => {
  fc.assert(fc.property(fc.array(turn), (sent) => {
    const items = sent.flatMap(({ question, answers, work }): ChatItem[] => [
      { kind: 'user', text: question, images: [], files: [] }, { kind: 'byline', model }, ...work,
      ...answers.map((text) => ({ kind: 'text' as const, text })),
    ])
    const shown = conversation(items)
    expect(shown.map((t) => t.user?.text)).toEqual(sent.map((t) => t.question))
    for (const [i, { answers, steps }] of shown.entries()) {
      expect(answers).toEqual(sent[i].answers)
      const original = sent[i].work.flatMap((item): (ToolItem | HandoffItem | NoteItem)[] => item.kind === 'trace' ? item.lines : [item])
      expect(steps.flatMap((step) => [...step.calls, ...step.notes])).toEqual(original)
      expect(steps.filter((step) => step.calls.length === 0)).toEqual([])
      const same = (a: Pick<Step, 'action' | 'state'>, b: Pick<Step, 'action' | 'state'>) => a.action === b.action && a.state === b.state
      const strays = steps.flatMap((step) => step.calls.filter((call) => !same({ action: call.kind === 'handoff' ? 'helper' : call.action, state: call.state }, step)))
      expect(strays, 'calls unlike their step').toEqual([])
      const apart = steps.filter((step, j) => j > 0 && steps[j - 1].notes.length === 0 && same(steps[j - 1], step))
      expect(apart, 'like steps left apart').toEqual([])
    }
  }), { numRuns: 200 })
}, 20_000)
