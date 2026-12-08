/** Scores (rules section 7) and verdicts (section 9), as pure functions of the scored runs. */
import { byCode, type Engine, mulberry32, SEED } from './seed'

export const CATEGORIES = ['fit', 'organic', 'mixed'] as const
export type Category = (typeof CATEGORIES)[number]

/** Section 7's weights, by category: F, V, E. They sum to 100. */
export const WEIGHTS: Record<Category, { F: number; V: number; E: number }> = {
  fit: { F: 60, V: 25, E: 15 },
  organic: { F: 30, V: 55, E: 15 },
  mixed: { F: 45, V: 40, E: 15 },
}

export const WALL_CAP_MINUTES = 45

/** E = max(0, 1 − wall minutes / 45). */
export const efficiency = (wallMinutes: number) => Math.max(0, 1 - wallMinutes / WALL_CAP_MINUTES)

/** V = (median judge score − 1) / 9, from at least 2 judges, else null. */
export function visual(judgeScores: readonly number[]): number | null {
  if (judgeScores.length < 2) return null
  const sorted = [...judgeScores].sort((a, b) => a - b)
  const mid = sorted.length / 2
  const median = sorted.length % 2 === 1 ? (sorted[Math.floor(mid)] as number) : ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2
  return (median - 1) / 9
}

/**
 * The run score, 0 to 100. A run that failed the gate scores 0. With `V` dropped for the prompt (`'dropped'`), the score
 * is (F × wF + E × wE) × 100 / (wF + wE).
 */
export function runScore(category: Category, gate: boolean, F: number, V: number | 'dropped', E: number): number {
  if (!gate) return 0
  const w = WEIGHTS[category]
  if (V === 'dropped') return ((F * w.F + E * w.E) * 100) / (w.F + w.E)
  return F * w.F + V * w.V + E * w.E
}

/** One slot as the verdict reads it. A run that failed the gate has score 0 and F 0. */
export interface ScoredRun {
  run: number
  gate: boolean
  score: number
  F: number
}

export interface PromptRuns {
  prompt: string
  manifold: readonly ScoredRun[]
  blender: readonly ScoredRun[]
}

const mean = (values: readonly number[]) => values.reduce((a, b) => a + b, 0) / values.length

const promptD = (p: PromptRuns) => mean(p.blender.map((r) => r.score)) - mean(p.manifold.map((r) => r.score))

/** d = Blender mean − manifold3d mean, each the mean over the category's prompts of the prompt's mean over its runs. */
export const categoryD = (prompts: readonly PromptRuns[]) => mean(prompts.map(promptD))

export const RESAMPLES = 10_000

/**
 * Section 9's bootstrap, stratified by prompt: a fresh mulberry32 stream seeded 20261207. Each resample draws, for each
 * prompt in id order, 3 runs with replacement for manifold3d and then 3 for Blender, each `floor(u × 3)` picking the run
 * with that run number minus 1. The interval is the sorted values at 0-based index 250 and 9749.
 */
export function bootstrap(prompts: readonly PromptRuns[]): [number, number] {
  const next = mulberry32(SEED)
  const ordered = [...prompts].sort((a, b) => byCode(a.prompt, b.prompt))
  const byNumber = (runs: readonly ScoredRun[]) => {
    const scores = [1, 2, 3].map((n) => runs.find((r) => r.run === n)?.score)
    if (scores.some((s) => s === undefined)) throw new Error('the bootstrap needs runs 1, 2, and 3 of every prompt and engine')
    return scores as number[]
  }
  const table = ordered.map((p) => ({ manifold: byNumber(p.manifold), blender: byNumber(p.blender) }))
  const draw = (scores: number[]) => (scores[Math.floor(next() * 3)] as number)
  const values = new Float64Array(RESAMPLES)
  for (let r = 0; r < RESAMPLES; r++) {
    let sum = 0
    for (const p of table) {
      const m = (draw(p.manifold) + draw(p.manifold) + draw(p.manifold)) / 3
      const b = (draw(p.blender) + draw(p.blender) + draw(p.blender)) / 3
      sum += b - m
    }
    values[r] = sum / table.length
  }
  values.sort()
  return [values[250] as number, values[9749] as number]
}

export type KindVerdict = 'Blender better' | 'manifold3d better' | 'Even' | 'Inconclusive'

const failures = (runs: readonly ScoredRun[]) => runs.filter((r) => !r.gate).length

/** The category verdict table of section 9, without the fit floor. */
/**
 * Scores are sums and means of floats, so a value the rules put exactly on a threshold can come out a few ulps off it.
 * Every value a threshold reads is rounded to 1e-9 first, far below any score difference the runs can make, and the
 * table's inclusive and strict bounds then hold as written.
 */
export const settled = (x: number) => Math.round(x * 1e9) / 1e9

export function kindVerdict(rawD: number, [rawLow, rawHigh]: [number, number], gateFailures: Record<Engine, number>): KindVerdict {
  const [d, low, high] = [settled(rawD), settled(rawLow), settled(rawHigh)]
  const { manifold, blender } = gateFailures
  if (d >= 5 && low > 0 && blender - manifold <= 1) return 'Blender better'
  if (d <= -5 && high < 0 && manifold - blender <= 1) return 'manifold3d better'
  if (low > -5 && high < 5 && Math.abs(blender - manifold) <= 1) return 'Even'
  return 'Inconclusive'
}

/** Fit floor: on each fit prompt, Blender's mean F is at least manifold3d's minus 0.05. */
export const fitFloor = (prompts: readonly PromptRuns[]) =>
  prompts.every((p) => settled(mean(p.blender.map((r) => r.F))) >= settled(mean(p.manifold.map((r) => r.F)) - 0.05))

export interface KindResult {
  category: Category
  d: number
  interval: [number, number]
  gateFailures: Record<Engine, number>
  verdict: KindVerdict
  /** Fit only: whether the floor held. Other kinds have no floor. */
  floor: boolean
}

export function judgeKind(category: Category, prompts: readonly PromptRuns[]): KindResult {
  const d = categoryD(prompts)
  const interval = bootstrap(prompts)
  const gateFailures = {
    manifold: prompts.reduce((n, p) => n + failures(p.manifold), 0),
    blender: prompts.reduce((n, p) => n + failures(p.blender), 0),
  }
  let verdict = kindVerdict(d, interval, gateFailures)
  const floor = category === 'fit' ? fitFloor(prompts) : true
  if (verdict === 'Blender better' && !floor) verdict = 'Inconclusive'
  return { category, d, interval, gateFailures, verdict, floor }
}

export type PrintCheck = 'passed' | 'failed' | 'not run'
export type KindDefault = 'Blender' | 'manifold3d' | 'Pending'
export type Overall = 'Make default' | 'Pending print check' | 'Keep optional' | 'Drop' | 'Inconclusive'

/** The default engine for one kind. Fit goes to Blender only after its print check passes. */
export function kindDefault(kind: KindResult, print: PrintCheck): KindDefault {
  if (kind.verdict !== 'Blender better') return 'manifold3d'
  if (kind.category !== 'fit') return 'Blender'
  return print === 'passed' ? 'Blender' : print === 'failed' ? 'manifold3d' : 'Pending'
}

function overallGiven(kinds: Record<Category, KindResult>, print: 'passed' | 'failed'): Overall {
  const { fit, organic, mixed } = kinds
  const fitOk = fit.floor && (fit.verdict === 'Blender better' || fit.verdict === 'Even')
  const mixedOk = mixed.verdict === 'Blender better' || mixed.verdict === 'Even'
  if (organic.verdict === 'Blender better' && fitOk && mixedOk && print === 'passed') return 'Make default'
  const blenderKinds = CATEGORIES.filter((c) => kindDefault(kinds[c], print) === 'Blender').length
  if (blenderKinds > 0) return 'Keep optional'
  return CATEGORIES.some((c) => kinds[c].verdict === 'Inconclusive') ? 'Inconclusive' : 'Drop'
}

/** The overall verdict. Pending print check is checked first: the print check has not run and its result would change it. */
export function overall(kinds: Record<Category, KindResult>, print: PrintCheck): Overall {
  if (print !== 'not run') return overallGiven(kinds, print)
  const ifPassed = overallGiven(kinds, 'passed')
  const ifFailed = overallGiven(kinds, 'failed')
  return ifPassed === ifFailed ? ifPassed : 'Pending print check'
}

/** The engine picked for the print check: the gate-passing run with the median score of 3, the higher of 2, or the one;
 * ties go to the lower run number. Undefined when no run passed. */
export function printCheckRun(runs: readonly ScoredRun[]): number | undefined {
  const passed = runs.filter((r) => r.gate).sort((a, b) => b.score - a.score || a.run - b.run)
  if (passed.length === 3) {
    // The median score; among runs tied on it, the lower run number.
    const median = (passed[1] as ScoredRun).score
    return Math.min(...passed.filter((r) => r.score === median).map((r) => r.run))
  }
  return passed[0]?.run
}
