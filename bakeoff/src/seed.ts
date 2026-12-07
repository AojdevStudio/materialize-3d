/** The bake-off's one seeded generator and what the rules build from it: the slot order (section 11), the blind ids
 * and order (section 8), and the bootstrap draws (section 9). */

/** The seed every stream in the rules starts from. */
export const SEED = 20261207

/** mulberry32: a generator of values u in [0, 1). */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Fisher-Yates as section 11 says: for i from the last index down to 1, swap i with floor(u × (i + 1)). */
export function shuffle<T>(items: readonly T[], next: () => number): T[] {
  const out = [...items]
  for (let i = out.length - 1; i >= 1; i--) {
    const j = Math.floor(next() * (i + 1))
    const swap = out[i] as T
    out[i] = out[j] as T
    out[j] = swap
  }
  return out
}

export const ENGINES = ['manifold', 'blender'] as const
export type Engine = (typeof ENGINES)[number]

export interface Slot {
  engine: Engine
  prompt: string
  run: number
}

/** Plain code-unit order, the same on every machine and locale. */
export const byCode = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

const byEngineThenPrompt = (a: Slot, b: Slot) => ENGINES.indexOf(a.engine) - ENGINES.indexOf(b.engine) || byCode(a.prompt, b.prompt) || a.run - b.run

/** Section 11: the batch's slots, sorted by engine, prompt id, and run number, then shuffled with a fresh stream. */
export function slotOrder(engines: readonly Engine[], prompts: readonly string[], runs: readonly number[]): Slot[] {
  const slots = engines.flatMap((engine) => prompts.flatMap((prompt) => runs.map((run) => ({ engine, prompt, run }))))
  return shuffle(slots.sort(byEngineThenPrompt), mulberry32(SEED))
}

/** Six letters, each `a` plus floor(u × 26). */
function letters(next: () => number): string {
  let id = ''
  for (let i = 0; i < 6; i++) id += String.fromCharCode(97 + Math.floor(next() * 26))
  return id
}

export interface Blind<T> {
  prompt: string
  shown: { id: string; run: T }[]
}

/**
 * Section 8: one stream for all prompts, in id order. Each prompt's runs, sorted by engine and run number, each get six
 * letters, drawn again on a collision with any id given so far, then a Fisher-Yates shuffle sets the order.
 */
export function blindOrder<T extends { engine: Engine; run: number }>(byPrompt: ReadonlyMap<string, readonly T[]>): Blind<T>[] {
  const next = mulberry32(SEED)
  const given = new Set<string>()
  return [...byPrompt.keys()].sort(byCode).map((prompt) => {
    const runs = [...(byPrompt.get(prompt) ?? [])].sort((a, b) => ENGINES.indexOf(a.engine) - ENGINES.indexOf(b.engine) || a.run - b.run)
    const named = runs.map((run) => {
      let id = letters(next)
      while (given.has(id)) id = letters(next)
      given.add(id)
      return { id, run }
    })
    return { prompt, shown: shuffle(named, next) }
  })
}
