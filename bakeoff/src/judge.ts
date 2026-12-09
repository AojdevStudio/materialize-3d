/**
 * Blind visual judging (rules section 8): the packet each judge reads, and the import of their scores.
 *
 *   bun bakeoff/src/judge.ts packets --records <folder> --out <packets folder>
 *   bun bakeoff/src/judge.ts import --records <folder> --key <packets folder>/key.json --scores <folder of <judge>.json>
 *
 * A packet holds, per prompt, the prompt text, the rubric, and the renders of every gate-passing run under a random
 * 6-letter id, in the seeded order. File names and PNG metadata carry no engine name. The key from id to run stays
 * outside the prompt folders and never goes to a judge.
 *
 * The scores folder holds one file per seat of the arena cross-judge pool, `sol.json`, `neon.json`, and `kimi.json`, and
 * no other. Each is `{"key": "<sha256 of key.json>", "scores": {"<prompt id>": {"<run id>": <1 to 10> | "refused" |
 * "error_after_retry"}}}`, with an answer for every run in the key. The key digest ties each file to the packets its
 * judge saw, so scores never land on another batch or render set. The packets folder holds it as `key.sha256`. A judge that errors gets one retry before the dispatcher writes `error_after_retry`. A refusal
 * gets none. A run's V is the median of the judges that scored it, from at least 2. A prompt with a gate-passing run
 * short of 2 scores drops V for every run of that prompt.
 */
import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { map, num, oneOf, str, union, compile, arr, obj, int } from '@earendil-works/pi-schema'
import { prompt as promptById } from './frozen'
import { type BakeoffRecord, readRecords, writeRecord } from './record'
import { blindOrder, ENGINES, type Engine } from './seed'
import { runScore, visual } from './verdict'
import { VIEWS } from './render'

export const RUBRIC = [
  'Score each run on its own, 1 to 10, not as a ranking.',
  'Judge three things together: how well the object matches the prompt’s intent and form, its surface and form quality, and how ready it looks to print and use.',
  'Each run shows six views: front, right, top, underside, isometric, and a three-quarter view from above, all from one renderer with the same cameras and light.',
].join('\n')

/** A PNG with only its image chunks: every text and time chunk is dropped, so no file carries a name or a date. */
export function stripPng(bytes: Uint8Array): Uint8Array {
  const keep = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'gAMA', 'cHRM', 'sRGB', 'iCCP', 'sBIT', 'pHYs'])
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const out: Uint8Array[] = [bytes.subarray(0, 8)]
  for (let at = 8; at < bytes.length; ) {
    const length = view.getUint32(at)
    const type = new TextDecoder().decode(bytes.subarray(at + 4, at + 8))
    const end = at + 12 + length
    if (keep.has(type)) out.push(bytes.subarray(at, end))
    at = end
  }
  const total = out.reduce((n, b) => n + b.length, 0)
  const joined = new Uint8Array(total)
  let at = 0
  for (const b of out) {
    joined.set(b, at)
    at += b.length
  }
  return joined
}

/** One run in the key: its blind id, its slot, its batch, and the sha256 of each render the judges saw. */
type KeyRow = { id: string; engine: Engine; run: number; batch: string; renders: string[] }

/** The renders' hashes, in view order: what ties a judge's score to the images it was given. */
const renderSet = (r: BakeoffRecord) => VIEWS.map((v) => r.renders.find((x) => x.view === v)?.sha256 ?? 'none')

function packets(records: BakeoffRecord[], out: string) {
  const byPrompt = new Map<string, BakeoffRecord[]>()
  for (const r of records) if (r.gate.pass) byPrompt.set(r.prompt, [...(byPrompt.get(r.prompt) ?? []), r])
  const key: Record<string, KeyRow[]> = {}
  for (const { prompt, shown } of blindOrder(byPrompt)) {
    const folder = join(out, 'prompts', prompt)
    mkdirSync(folder, { recursive: true })
    const p = promptById(prompt)
    const lines = [`# ${p.title}`, '', p.text, '', '## Rubric', '', RUBRIC, '', '## Runs, in this order', '']
    for (const { id, run } of shown) {
      if (run.renders.length !== VIEWS.length) throw new Error(`${run.engine} ${prompt} r${run.run} has no renders: run render.ts first`)
      for (const render of run.renders) {
        const bytes = readFileSync(render.path)
        // A render replaced since it was recorded would be judged under this run's id. Refuse it.
        if (createHash('sha256').update(bytes).digest('hex') !== render.sha256) {
          throw new Error(`${render.path} is not the render ${run.engine} ${prompt} r${run.run} recorded: run render.ts again`)
        }
        writeFileSync(join(folder, `${id}-${render.view}.png`), stripPng(bytes))
      }
      lines.push(`- ${id}: ${VIEWS.map((v) => `${id}-${v}.png`).join(', ')}`)
    }
    lines.push('', 'Answer with JSON only: {"<run id>": <score 1 to 10>, ...}, one score per run above.')
    writeFileSync(join(folder, 'packet.md'), `${lines.join('\n')}\n`)
    key[prompt] = shown.map(({ id, run }) => ({ id, engine: run.engine, run: run.run, batch: run.batch, renders: renderSet(run) }))
  }
  const text = `${JSON.stringify(key, null, 2)}\n`
  writeFileSync(join(out, 'key.json'), text)
  writeFileSync(join(out, 'key.sha256'), `${createHash('sha256').update(text).digest('hex')}\n`)
}

const keyFile = compile(map(arr(obj({ id: str(), engine: oneOf(ENGINES), run: int(), batch: str(), renders: arr(str()) }))))
/** The three seats of the arena cross-judge pool (rules section 8): GPT-6.2 Sol, Gemini 4 Neon, Kimi K3.1 Pro. */
export const JUDGE_SEATS = ['sol', 'neon', 'kimi'] as const
const scoresFile = compile(obj({ key: str(), scores: map(map(union([num({ minimum: 1, maximum: 10 }), oneOf(['refused', 'error_after_retry'])]))) }))

function importScores(dir: string, records: BakeoffRecord[], keyPath: string, scoresDir: string) {
  const keyText = readFileSync(keyPath, 'utf8')
  const keyDigest = createHash('sha256').update(keyText).digest('hex')
  const key: unknown = JSON.parse(keyText)
  if (!keyFile.check(key)) throw new Error(`${keyPath} is not a key file`)
  // The key must name exactly the gate-passing runs as they are now. A run that passed after a rescore never reached a
  // judge, so its packet must be built again first.
  // A key row matches a record only with the same batch and the same renders, so scores never move to other images.
  const slot = (batch: string, engine: string, prompt: string, run: number, renders: readonly string[]) => `${batch} ${engine} ${prompt} r${run} ${renders.join(',')}`
  const keyed = new Set(Object.entries(key).flatMap(([prompt, rows]) => rows.map((row) => slot(row.batch, row.engine, prompt, row.run, row.renders))))
  const passing = new Set(records.filter((r) => r.gate.pass).map((r) => slot(r.batch, r.engine, r.prompt, r.run, renderSet(r))))
  const stale = [...[...passing].filter((s) => !keyed.has(s)).map((s) => `${s} is not in the key`), ...[...keyed].filter((s) => !passing.has(s)).map((s) => `${s} is not a passing run with these renders in this batch`)]
  if (stale.length > 0) throw new Error(`the key does not match the records: ${stale.join('; ')}. Build the packets again.`)
  const judges = readdirSync(scoresDir).filter((n) => n.endsWith('.json')).sort()
  const seats = JUDGE_SEATS.map((seat) => `${seat}.json`)
  if (judges.length !== seats.length || !seats.every((seat) => judges.includes(seat))) {
    throw new Error(`the scores folder must hold exactly ${seats.join(', ')}, and holds ${judges.join(', ') || 'nothing'}`)
  }
  const byRun = new Map<string, BakeoffRecord['scores']['judges']>()
  for (const name of judges) {
    const scores: unknown = JSON.parse(readFileSync(join(scoresDir, name), 'utf8'))
    if (!scoresFile.check(scores)) throw new Error(`${name} is not a scores file`)
    if (scores.key !== keyDigest) throw new Error(`${name} scored the packets of key ${scores.key.slice(0, 12)}, not this key ${keyDigest.slice(0, 12)}`)
    for (const [prompt, rows] of Object.entries(key)) {
      for (const row of rows) {
        const given = scores.scores[prompt]?.[row.id]
        if (given === undefined) throw new Error(`${name} has no answer for ${prompt} ${row.id}: every run gets a score, a refusal, or an error after its retry`)
        const entry = { judge: name.replace(/\.json$/, ''), score: typeof given === 'number' ? given : null, status: typeof given === 'number' ? 'scored' : given }
        const k = `${row.engine}/${prompt}/${row.run}`
        byRun.set(k, [...(byRun.get(k) ?? []), entry])
      }
    }
  }
  const dropped = new Set<string>()
  for (const r of records) {
    if (!r.gate.pass) continue
    const scored = (byRun.get(`${r.engine}/${r.prompt}/${r.run}`) ?? []).filter((j) => j.score !== null)
    if (scored.length < 2) dropped.add(r.prompt)
  }
  for (const r of records) {
    const judgesOf = byRun.get(`${r.engine}/${r.prompt}/${r.run}`) ?? []
    r.scores.judges = judgesOf
    r.scores.V = r.gate.pass ? visual(judgesOf.flatMap((j) => (j.score === null ? [] : [j.score]))) : null
    const V = dropped.has(r.prompt) ? ('dropped' as const) : (r.scores.V ?? 0)
    r.scores.score = runScore(r.category, r.gate.pass, r.scores.F, V, r.scores.E)
    r.notes = [...(r.notes ?? []).filter((n) => !n.startsWith('V dropped')), ...(dropped.has(r.prompt) ? ['V dropped for this prompt: a gate-passing run had fewer than 2 judge scores'] : [])]
    writeRecord(dir, r)
  }
}

async function main() {
  const command = process.argv[2]
  const { values } = parseArgs({ args: process.argv.slice(3), options: { records: { type: 'string' }, out: { type: 'string' }, key: { type: 'string' }, scores: { type: 'string' } }, strict: true })
  if (values.records === undefined) throw new Error('usage: judge.ts packets|import --records <folder> ...')
  const dir = resolve(values.records)
  const records = readRecords(dir)
  if (command === 'packets' && values.out !== undefined) return packets(records, resolve(values.out))
  if (command === 'import' && values.key !== undefined && values.scores !== undefined) return importScores(dir, records, resolve(values.key), resolve(values.scores))
  throw new Error('usage: judge.ts packets --records <folder> --out <folder> | import --records <folder> --key <key.json> --scores <folder>')
}

if (import.meta.main) await main()
