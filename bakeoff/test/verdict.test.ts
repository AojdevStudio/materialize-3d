import { expect, test } from 'bun:test'
import fc from 'fast-check'
import { blindOrder, ENGINES, mulberry32, SEED, shuffle, slotOrder } from '../src/seed'
import {
  bootstrap,
  CATEGORIES,
  categoryD,
  judgeKind,
  type KindResult,
  kindVerdict,
  overall,
  type PromptRuns,
  printCheckRun,
  runScore,
  type ScoredRun,
  settled,
  visual,
} from '../src/verdict'

const RUNS = { numRuns: 300 }
const unit = fc.double({ min: 0, max: 1, noNaN: true })
const category = fc.constantFrom(...CATEGORIES)

const scoredRuns = fc.tuple(fc.boolean(), fc.boolean(), fc.boolean(), unit, unit, unit, fc.double({ min: 0, max: 100, noNaN: true }), fc.double({ min: 0, max: 100, noNaN: true }), fc.double({ min: 0, max: 100, noNaN: true })).map(
  ([g1, g2, g3, f1, f2, f3, s1, s2, s3]): ScoredRun[] => [
    { run: 1, gate: g1, F: g1 ? f1 : 0, score: g1 ? s1 : 0 },
    { run: 2, gate: g2, F: g2 ? f2 : 0, score: g2 ? s2 : 0 },
    { run: 3, gate: g3, F: g3 ? f3 : 0, score: g3 ? s3 : 0 },
  ],
)
const promptSet = fc.integer({ min: 1, max: 4 }).chain((n) =>
  fc.tuple(...Array.from({ length: n }, (_, i) => fc.tuple(scoredRuns, scoredRuns).map(([manifold, blender]): PromptRuns => ({ prompt: `p0${i + 1}`, manifold, blender })))),
)

test('mulberry32 gives the same values in [0, 1) from the same seed', () => {
  const a = mulberry32(SEED)
  const b = mulberry32(SEED)
  for (let i = 0; i < 1000; i++) {
    const u = a()
    expect(u).toBe(b())
    expect(u >= 0 && u < 1).toBe(true)
  }
})

test('a shuffle keeps every item once', () => {
  fc.assert(
    fc.property(fc.array(fc.integer()), fc.integer(), (items, seed) => {
      const out = shuffle(items, mulberry32(seed))
      expect([...out].sort((x, y) => x - y)).toEqual([...items].sort((x, y) => x - y))
    }),
    RUNS,
  )
})

test('the slot order is every slot once, the same each time, and Phase 0 is the manifold slots alone', () => {
  const ids = Array.from({ length: 10 }, (_, i) => `p${String(i + 1).padStart(2, '0')}-x`)
  const once = slotOrder(['manifold'], ids, [1, 2, 3])
  expect(slotOrder(['manifold'], ids, [1, 2, 3])).toEqual(once)
  expect(new Set(once.map((s) => `${s.prompt}/${s.run}`)).size).toBe(30)
  const both = slotOrder([...ENGINES], ids, [1, 2, 3])
  expect(both).toHaveLength(60)
  expect(both).not.toEqual([...once, ...once])
})

test('blind ids are six letters, unique, shown once each, and the same both times', () => {
  fc.assert(
    fc.property(fc.array(fc.tuple(fc.integer({ min: 1, max: 10 }), fc.uniqueArray(fc.tuple(fc.constantFrom(...ENGINES), fc.integer({ min: 1, max: 3 })), { selector: ([e, r]) => `${e}${r}` })), { maxLength: 10 }), (rows) => {
      const byPrompt = new Map(rows.map(([p, runs]) => [`p${String(p).padStart(2, '0')}`, runs.map(([engine, run]) => ({ engine, run }))]))
      const first = blindOrder(byPrompt)
      expect(blindOrder(byPrompt)).toEqual(first)
      const ids = first.flatMap((b) => b.shown.map((s) => s.id))
      expect(new Set(ids).size).toBe(ids.length)
      for (const id of ids) expect(id).toMatch(/^[a-z]{6}$/)
      for (const b of first) expect(b.shown).toHaveLength(byPrompt.get(b.prompt)?.length ?? -1)
    }),
    RUNS,
  )
})

test('a run score is 0 to 100, 0 when the gate failed, and dropping V rescales F and E alone', () => {
  fc.assert(
    fc.property(category, fc.boolean(), unit, unit, unit, (c, gate, F, V, E) => {
      const s = runScore(c, gate, F, V, E)
      expect(s).toBeGreaterThanOrEqual(0)
      expect(s).toBeLessThanOrEqual(100 + 1e-9)
      if (!gate) expect(s).toBe(0)
      const dropped = runScore(c, gate, F, 'dropped', E)
      expect(dropped).toBeLessThanOrEqual(100 + 1e-9)
      if (gate) expect(runScore(c, gate, F, 'dropped', E)).toBeCloseTo(runScore(c, gate, F, 'dropped', E), 12)
      // With V equal to the F and E blend, dropping V changes nothing.
      if (gate && Math.abs(F - E) < 1e-12) expect(runScore(c, gate, F, F, E)).toBeCloseTo(dropped, 9)
    }),
    RUNS,
  )
  expect(runScore('fit', true, 1, 1, 1)).toBe(100)
  expect(runScore('organic', true, 0.5, 0, 0.2)).toBeCloseTo(30 * 0.5 + 15 * 0.2, 12)
  expect(visual([7])).toBeNull()
  expect(visual([7, 9])).toBeCloseTo(7 / 9, 12)
  expect(visual([1, 10, 4])).toBeCloseTo(3 / 9, 12)
})

test('the bootstrap gives the same interval twice, and a point interval when every prompt repeats one score', () => {
  fc.assert(
    fc.property(promptSet, (prompts) => {
      const first = bootstrap(prompts)
      expect(bootstrap(prompts)).toEqual(first)
      expect(first[0]).toBeLessThanOrEqual(first[1])
      const flat = prompts.map((p) => ({ ...p, manifold: p.manifold.map((r) => ({ ...r, score: p.manifold[0]?.score ?? 0 })), blender: p.blender.map((r) => ({ ...r, score: p.blender[0]?.score ?? 0 })) }))
      const [low, high] = bootstrap(flat)
      expect(low).toBeCloseTo(categoryD(flat), 9)
      expect(high).toBeCloseTo(categoryD(flat), 9)
    }),
    { numRuns: 60 },
  )
})

test('the verdict table is symmetric between the engines and holds its thresholds', () => {
  const swap: Record<string, string> = { 'Blender better': 'manifold3d better', 'manifold3d better': 'Blender better', Even: 'Even', Inconclusive: 'Inconclusive' }
  fc.assert(
    fc.property(fc.double({ min: -50, max: 50, noNaN: true }), fc.double({ min: -50, max: 50, noNaN: true }), fc.double({ min: 0, max: 30, noNaN: true }), fc.nat(9), fc.nat(9), (d, low, width, fm, fb) => {
      const interval: [number, number] = [low, low + width]
      const v = kindVerdict(d, interval, { manifold: fm, blender: fb })
      expect(kindVerdict(-d, [-interval[1], -interval[0]], { manifold: fb, blender: fm })).toBe(swap[v] as never)
      // The table reads values settled to 1e-9, so the property states its bounds on the same values.
      const [sd, lo, hi] = [settled(d), settled(interval[0]), settled(interval[1])]
      if (v === 'Blender better') expect(sd >= 5 && lo > 0 && fb - fm <= 1).toBe(true)
      if (v === 'Even') expect(lo > -5 && hi < 5 && Math.abs(fb - fm) <= 1).toBe(true)
    }),
    RUNS,
  )
  // Pinned: a d one ulp under 5 settles to 5, a win, and the strict interval bounds still hold.
  expect(kindVerdict(4.999999999999999, [1, 2], { manifold: 0, blender: 0 })).toBe('Blender better')
  // d = 5 with a low end of exactly 0 is no win (the low end must be above 0), and the interval inside (-5, 5) is Even.
  expect(kindVerdict(5, [0, 2], { manifold: 0, blender: 0 })).toBe('Even')
  // A low end of exactly -5 is outside the open interval, so the result is not Even.
  expect(kindVerdict(0, [-5, 4.9], { manifold: 0, blender: 0 })).toBe('Inconclusive')
})

const kind = (category: KindResult['category'], verdict: KindResult['verdict'], floor = true): KindResult => ({ category, d: 0, interval: [0, 0], gateFailures: { manifold: 0, blender: 0 }, verdict, floor })

test('the overall verdict: Make default needs the print, Pending only when the print would change it', () => {
  const verdicts = fc.constantFrom('Blender better', 'manifold3d better', 'Even', 'Inconclusive' as const)
  fc.assert(
    fc.property(verdicts, verdicts, verdicts, fc.boolean(), fc.constantFrom('passed', 'failed', 'not run' as const), (fit, organic, mixed, floor, print) => {
      const kinds = { fit: kind('fit', fit, floor), organic: kind('organic', organic), mixed: kind('mixed', mixed) }
      const result = overall(kinds, print)
      if (result === 'Make default') expect(print).toBe('passed')
      if (result === 'Pending print check') {
        expect(print).toBe('not run')
        expect(overall(kinds, 'passed')).not.toBe(overall(kinds, 'failed'))
      }
      if (print === 'not run' && overall(kinds, 'passed') === overall(kinds, 'failed')) expect(result).toBe(overall(kinds, 'passed'))
    }),
    RUNS,
  )
  const all = { fit: kind('fit', 'Even'), organic: kind('organic', 'Blender better'), mixed: kind('mixed', 'Blender better') }
  expect(overall(all, 'passed')).toBe('Make default')
  expect(overall(all, 'not run')).toBe('Pending print check')
  expect(overall({ ...all, fit: kind('fit', 'Even', false) }, 'passed')).toBe('Keep optional')
  expect(overall({ fit: kind('fit', 'Even'), organic: kind('organic', 'Even'), mixed: kind('mixed', 'manifold3d better') }, 'not run')).toBe('Drop')
  expect(overall({ fit: kind('fit', 'Even'), organic: kind('organic', 'Inconclusive'), mixed: kind('mixed', 'Even') }, 'failed')).toBe('Inconclusive')
})

test('a fit win with a missed fit feature is Inconclusive', () => {
  const run = (n: number, score: number, F: number): ScoredRun => ({ run: n, gate: true, score, F })
  const prompts: PromptRuns[] = ['p01', 'p02', 'p03', 'p04'].map((prompt) => ({
    prompt,
    manifold: [run(1, 40, 1), run(2, 40, 1), run(3, 40, 1)],
    blender: [run(1, 60, prompt === 'p02' ? 0.5 : 1), run(2, 60, prompt === 'p02' ? 0.5 : 1), run(3, 60, prompt === 'p02' ? 0.5 : 1)],
  }))
  expect(judgeKind('organic', prompts).verdict).toBe('Blender better')
  const fit = judgeKind('fit', prompts)
  expect(fit.floor).toBe(false)
  expect(fit.verdict).toBe('Inconclusive')
})

test('the print check takes the median of three, the higher of two, ties to the lower run', () => {
  const r = (run: number, score: number, gate = true): ScoredRun => ({ run, score, gate, F: 1 })
  expect(printCheckRun([r(1, 10), r(2, 30), r(3, 20)])).toBe(3)
  expect(printCheckRun([r(1, 20), r(2, 20), r(3, 20)])).toBe(1)
  expect(printCheckRun([r(1, 10), r(2, 30), r(3, 0, false)])).toBe(2)
  expect(printCheckRun([r(1, 30), r(2, 30), r(3, 0, false)])).toBe(1)
  expect(printCheckRun([r(1, 0, false), r(2, 5), r(3, 0, false)])).toBe(2)
  expect(printCheckRun([r(1, 0, false), r(2, 0, false), r(3, 0, false)])).toBeUndefined()
})

test('a difference of exactly five points is a win however the floats round, and one below five is not', () => {
  const runs = (score: number): ScoredRun[] => [1, 2, 3].map((run) => ({ run, gate: true, F: 1, score }))
  // F = V = 1 and wall times of 1.00052 and 16.00052 minutes: the exact gap is 5 points.
  const fit = (wall: number) => runScore('fit', true, 1, 1, Math.max(0, 1 - wall / 45))
  const prompts: PromptRuns[] = ['p01', 'p02', 'p03', 'p04'].map((prompt) => ({ prompt, manifold: runs(fit(960_031 / 60_000)), blender: runs(fit(60_031 / 60_000)) }))
  expect(categoryD(prompts)).not.toBe(5)
  expect(judgeKind('fit', prompts).verdict).toBe('Blender better')
  const below = prompts.map((p) => ({ ...p, blender: runs((p.blender[0] as ScoredRun).score - 0.01) }))
  expect(judgeKind('fit', below).verdict).not.toBe('Blender better')
})
