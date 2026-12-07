/** One run slot's record, the one shape every reader parses at the edge. */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { arr, bool, compile, int, map, nullable, num, obj, oneOf, opt, type Static, str, unknown } from '@earendil-works/pi-schema'
import { ENGINES } from './seed'
import { CATEGORIES } from './verdict'

const item = obj({ pass: bool(), detail: unknown() })

const probeValue = obj({
  name: str(),
  measured: unknown(),
  expect: unknown(),
  error: nullable(num()),
  unit: nullable(oneOf(['mm', 'deg'])),
  pass: bool(),
  missing: bool(),
})

export const recordSchema = obj({
  schema: oneOf([1]),
  batch: str(),
  engine: oneOf(ENGINES),
  prompt: str(),
  category: oneOf(CATEGORIES),
  run: int({ minimum: 1, maximum: 3 }),
  settings: obj({
    appCommit: str(),
    model: obj({ provider: str(), modelId: str() }),
    thinking: str(),
    helper: nullable(str()),
    printer: obj({ machine: str(), process: str(), filament: str(), plate: nullable(str()) }),
    bambuStudio: nullable(str()),
    /** Each distinct `uv run --with` set the run used, and the versions it resolves to, read after the run. */
    python: arr(obj({ with: arr(str()), resolved: map(str()) })),
    blender: nullable(str()),
    blenderMcp: nullable(str()),
  }),
  /** Every attempt at the slot. Only the last is scored. Infrastructure attempts carry their cause (rules section 4). */
  attempts: arr(obj({ attempt: int(), dir: str(), startedAt: num(), endedAt: num(), outcome: oneOf(['scored', 'infrastructure', 'infrastructure_limit']), cause: nullable(str()) })),
  /** How the run went, from the Pi durable transcript (rules section 7). */
  outcome: obj({
    ended: oneOf(['finished', 'wall_cap', 'call_cap', 'token_cap', 'agent_error', 'infrastructure_limit']),
    error: nullable(str()),
    firstMessageAt: num(),
    endedAt: num(),
    wallMinutes: num(),
    turns: int(),
    continuations: int(),
    modelCalls: int(),
    tokens: obj({ input: num(), output: num(), cacheRead: num(), cacheWrite: num(), total: num() }),
    /** The usage fields Pi reported. The token total sums only these. */
    usageFields: arr(str()),
    costUsd: num(),
    /** Diagnostic only (rules section 7). */
    toolCalls: map(int()),
  }),
  artifacts: obj({
    dir: str(),
    project: nullable(str()),
    stl: map(nullable(str())),
    print: nullable(str()),
    transcript: nullable(str()),
  }),
  gate: obj({ pass: bool(), caps: item, files: item, closed: item, printable: item, delivered: item, boundary: item }),
  probes: arr(obj({ part: str(), probe: str(), spec: unknown(), pass: bool(), missing: int(), values: arr(probeValue), detail: nullable(str()) })),
  scores: obj({
    /** Passed probes over all probes, as measured. The verdict counts a run that failed the gate as F = 0. */
    F: num(),
    passed: int(),
    probes: int(),
    missing: int(),
    dimension: obj({ count: int(), median: nullable(num()), worst: nullable(num()) }),
    angle: obj({ count: int(), worst: nullable(num()) }),
    E: num(),
    V: nullable(num()),
    judges: arr(obj({ judge: str(), score: nullable(num()), status: str() })),
    score: nullable(num()),
  }),
  renders: arr(obj({ view: str(), path: str(), sha256: str() })),
  scorer: map(str()),
  notes: opt(arr(str())),
})

export type BakeoffRecord = Static<typeof recordSchema>

const checker = compile(recordSchema)

export function parseRecord(raw: unknown, where: string): BakeoffRecord {
  if (!checker.check(raw)) throw new Error(`${where}: ${checker.errors(raw).slice(0, 5).map((e) => `${e.path || '/'} ${e.message}`).join('; ')}`)
  return raw
}

export const recordName = (engine: string, prompt: string, run: number) => `${engine}-${prompt}-r${run}.json`

/** Every record in a folder, parsed. */
export function readRecords(dir: string): BakeoffRecord[] {
  return readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .map((name) => parseRecord(JSON.parse(readFileSync(join(dir, name), 'utf8')), join(dir, name)))
}
