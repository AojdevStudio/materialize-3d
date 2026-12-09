/** The frozen prompt set, parsed once here, and the run settings of rules section 1. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { arr, compile, map, obj, oneOf, str, unknown } from '@earendil-works/pi-schema'
import { CATEGORIES } from './verdict'

export const BAKEOFF_DIR = join(import.meta.dir, '..')
export const REPO_DIR = join(BAKEOFF_DIR, '..')

/** The sha256 of each frozen file, as the cycle's summary records them. */
export const FROZEN = {
  'rules.md': 'ab6d1450b135f36f4fd0ecd31787c83dae1103a07fa9650c264afb33d30c2a8c',
  'prompts.json': 'e9637440291524e451dc868d578b95c8980b9654d01fc2e08cedfa04be0f8fe0',
} as const

const promptSet = compile(
  obj({
    frozen: str(),
    units: str(),
    suffix: str(),
    prompts: arr(
      obj({
        id: str({ pattern: '^p\\d\\d-[a-z0-9-]+$' }),
        category: oneOf(CATEGORIES),
        title: str(),
        text: str(),
        parts: arr(str({ pattern: '^[a-z0-9-]+\\.stl$' }), { minItems: 1 }),
        // Each probe's shape is the scorer's to read: it is passed to it as written.
        probes: map(arr(unknown())),
      }),
    ),
  }),
)

const raw: unknown = JSON.parse(readFileSync(join(BAKEOFF_DIR, 'prompts.json'), 'utf8'))
if (!promptSet.check(raw)) throw new Error(`prompts.json: ${promptSet.errors(raw).map((e) => `${e.path} ${e.message}`).join('; ')}`)
export const PROMPTS = raw.prompts
export type Prompt = (typeof PROMPTS)[number]

export function prompt(id: string): Prompt {
  const found = PROMPTS.find((p) => p.id === id)
  if (found === undefined) throw new Error(`no prompt ${id}`)
  return found
}

/**
 * Rules section 2: the prompt's text, a blank line, then the fixed suffix with `<id>` and `<parts>` filled from
 * prompts.json. The part names are listed in the prompt's order, joined by a comma and a space.
 */
export const firstMessage = (p: Prompt) => `${p.text}\n\n${raw.suffix.replaceAll('<id>', p.id).replaceAll('<parts>', p.parts.join(', '))}`

/** Rules section 1, word for word. */
export const CONTINUE = 'Continue on your own and finish the job.'
export const MAX_CONTINUATIONS = 2
export const WALL_CAP_MS = 45 * 60_000
export const MODEL_CALL_CAP = 80
export const TOKEN_CAP = 12_000_000

export const LEAD = { provider: 'anthropic', modelId: 'claude-opus-5-5' } as const
export const THINKING = 'high'
export const PRINTER = {
  machine: 'Bambu Lab P2S 0.4 nozzle',
  process: '0.20mm Standard @BBL P2S',
  filament: 'Bambu PETG Basic @BBL P2S 0.4 nozzle',
  plate: null,
} as const
export const BAMBU_VERSION = '02.08.02.61'

/** The 3MF the suffix asks for. */
export const printPath = (p: Prompt) => `print/${p.id}.3mf`
