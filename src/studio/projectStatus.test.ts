import fc from 'fast-check'
import { expect, it } from 'vitest'
import type { ProjectStatus } from '../../sidecar/src/protocol'
import { projectStatus } from './projectStatus'

type Statuses = Record<string, ProjectStatus>

const row = (running: boolean, change: Partial<ProjectStatus> = {}): ProjectStatus => ({ running, printed: false, printFiles: 0, parts: 0, lastMs: 1, ...change })

/** The project status, whose reads wait until the test answers them, with what it showed and what failed. */
function harness() {
  const reads: { answer: (status: Statuses) => Promise<void>; refuse: (message: string) => Promise<void> }[] = []
  const shown: Statuses[] = []
  const failed: string[] = []
  const status = projectStatus({
    read: () =>
      new Promise((resolve, reject) => {
        // A read's answer lands after the awaits in the loop that took it.
        const settle = async (run: () => void) => {
          run()
          await new Promise((wait) => setImmediate(wait))
        }
        reads.push({ answer: (s) => settle(() => resolve(s)), refuse: (message) => settle(() => reject(message)) })
      }),
    show: (s) => shown.push(s),
    fail: (message) => failed.push(message),
  })
  const running = (project: string) => shown[shown.length - 1]?.[project]?.running
  return { status, reads, shown, failed, running }
}

it('reads one at a time, and runs one more read for every ask made while one is out', async () => {
  const { status, reads, shown } = harness()
  status.refresh()
  status.refresh()
  status.refresh()
  expect(reads).toHaveLength(1)
  await reads[0].answer({ clip: row(false) })
  expect(reads).toHaveLength(2)
  await reads[1].answer({ clip: row(false, { printFiles: 1 }) })
  expect(reads).toHaveLength(2)
  expect(shown[shown.length - 1]).toEqual({ clip: row(false, { printFiles: 1 }) })
})

it('moves a row at once on a turn that starts or ends, and reads again only then', async () => {
  const { status, reads, running } = harness()
  status.refresh()
  await reads[0].answer({ clip: row(false) })

  status.heard({ project: 'clip', running: true, seq: 2 })
  expect(running('clip')).toBe(true)
  expect(reads).toHaveLength(2)
  await reads[1].answer({ clip: row(true) })

  // A transcript line that leaves the turn running reads nothing.
  status.heard({ project: 'clip', running: true, seq: 3 })
  expect(reads).toHaveLength(2)

  status.heard({ project: 'clip', running: false, seq: 4 })
  expect(running('clip')).toBe(false)
  expect(reads).toHaveLength(3)
})

it('ignores a chat state older than the one it has, so a late start cannot undo an end', async () => {
  const { status, reads, running } = harness()
  status.refresh()
  await reads[0].answer({ clip: row(false) })
  // The first state heard for a project reads once, for what this engine run says.
  status.heard({ project: 'clip', running: false, seq: 10 })
  expect(reads).toHaveLength(2)
  status.heard({ project: 'clip', running: false, seq: 30 })
  status.heard({ project: 'clip', running: true, seq: 20 })
  status.heard({ project: 'clip', running: true, seq: 30 })
  expect(running('clip')).toBe(false)
  expect(reads).toHaveLength(2)
})

it.each(['returns', 'fails'] as const)('lands a turn that ends while the read for its start is still out, when that read %s', async (outcome) => {
  const { status, reads, shown, running, failed } = harness()
  status.refresh()
  await reads[0].answer({ clip: row(false) })
  status.heard({ project: 'clip', running: true, seq: 2 })
  status.heard({ project: 'clip', running: false, seq: 3 })
  expect(reads).toHaveLength(2)
  // The read for the start says the turn runs, but the end came after it.
  if (outcome === 'returns') await reads[1].answer({ clip: row(true) })
  else await reads[1].refuse('status read failed')
  expect(running('clip')).toBe(false)
  await reads[2].answer({ clip: row(false, { printFiles: 1 }) })
  // The read after the end brings the print file the turn wrote, so the project moves to Ready to print.
  expect(shown[shown.length - 1]).toEqual({ clip: row(false, { printFiles: 1 }) })
  expect(failed).toEqual(outcome === 'returns' ? [] : ['status read failed'])
})

it('drops the chat states of an engine that started again, and reads anew', async () => {
  const { status, reads, running } = harness()
  status.refresh()
  await reads[0].answer({ clip: row(false) })
  status.heard({ project: 'clip', running: true, seq: 2 })
  await reads[1].answer({ clip: row(true) })

  status.engineStarted()
  // The old run's events no longer count, so the row shows the last read until the new read lands.
  expect(reads).toHaveLength(3)
  await reads[2].answer({ clip: row(false) })
  expect(running('clip')).toBe(false)

  // The new run counts its seq from the start, so its first turn moves the row.
  status.heard({ project: 'clip', running: true, seq: 1 })
  expect(running('clip')).toBe(true)
})

it('keeps a turn that starts while the read after an engine restart is still out in Working', async () => {
  const { status, reads, running } = harness()
  status.refresh()
  await reads[0].answer({ clip: row(true) })
  status.engineStarted()
  status.heard({ project: 'clip', running: true, seq: 1 })
  await reads[1].answer({ clip: row(false) })
  expect(running('clip')).toBe(true)
})

it.each(['returns', 'fails'] as const)('takes no answer after close, when the read %s', async (outcome) => {
  const { status, reads, shown, failed } = harness()
  status.refresh()
  status.close()
  if (outcome === 'returns') await reads[0].answer({ clip: row(false) })
  else await reads[0].refuse('the engine restarted')
  expect(shown).toEqual([])
  expect(failed).toEqual([])
})

/** The same seed every run, so a failure here fails the same way on every machine and in CI. */
const SEED = 20261207

type Step =
  | { kind: 'event'; project: string; running: boolean; seq: number }
  | { kind: 'restart' }
  | { kind: 'refresh' }
  | { kind: 'answer'; read: Statuses }
  | { kind: 'refuse' }

const projects = ['clip', 'knob']
const statuses = fc.record(Object.fromEntries(projects.map((p) => [p, fc.boolean().map((running) => row(running))])))
const step: fc.Arbitrary<Step> = fc.oneof(
  { arbitrary: fc.record({ kind: fc.constant('event' as const), project: fc.constantFrom(...projects), running: fc.boolean(), seq: fc.integer({ min: 1, max: 8 }) }), weight: 4 },
  { arbitrary: fc.constant({ kind: 'restart' as const }), weight: 1 },
  { arbitrary: fc.constant({ kind: 'refresh' as const }), weight: 1 },
  { arbitrary: statuses.map((read) => ({ kind: 'answer' as const, read })), weight: 3 },
  { arbitrary: fc.constant({ kind: 'refuse' as const }), weight: 1 },
)

it('shows the newest chat state of this engine run over any read, in any order, with one read out at most', async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(step, { maxLength: 30 }), async (steps) => {
      const { status, reads, shown, running } = harness()
      let answered = 0
      let landed: Statuses | null = null
      let runs: Record<string, { running: boolean; seq: number }> = {}
      /** Whether a read was asked for while one was out, so one more must start when it ends. */
      let queued = false
      const ask = () => {
        if (reads.length - answered === 1) queued = true
      }
      // The out read ends. A read asked for meanwhile starts at once, and none starts otherwise.
      const ended = () => {
        expect(reads.length - answered).toBe(queued ? 1 : 0)
        queued = false
      }
      ask()
      status.refresh()
      for (const s of steps) {
        switch (s.kind) {
          case 'event': {
            const before = runs[s.project]
            if (before === undefined || s.seq > before.seq) {
              runs = { ...runs, [s.project]: { running: s.running, seq: s.seq } }
              if (before?.running !== s.running) ask()
            }
            status.heard(s)
            break
          }
          case 'restart':
            runs = {}
            ask()
            status.engineStarted()
            break
          case 'refresh':
            ask()
            status.refresh()
            break
          case 'answer':
            if (answered === reads.length) break
            landed = s.read
            await reads[answered++].answer(s.read)
            ended()
            break
          case 'refuse':
            if (answered === reads.length) break
            await reads[answered++].refuse('status read failed')
            ended()
            break
        }
        // Reads run one at a time.
        expect(reads.length - answered).toBeLessThanOrEqual(1)
        // A project shows once a read lists it, and runs as this engine run's newest event said, else as the read said.
        if (landed === null) continue
        for (const p of projects) expect(running(p)).toBe(runs[p]?.running ?? landed[p].running)
      }
      // A read asked for is never lost, and the reads never stick: once each is answered, the next ask reads at once.
      while (answered < reads.length) await reads[answered++].answer({})
      status.refresh()
      expect(reads.length - answered).toBe(1)
      await reads[answered].answer({})
      expect(shown[shown.length - 1]).toEqual({})
    }),
    { seed: SEED, numRuns: 300 },
  )
}, 10_000)
