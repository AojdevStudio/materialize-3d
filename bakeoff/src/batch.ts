/**
 * Runs a batch of slots (rules sections 1, 4, 10, and 11).
 *
 *   bun bakeoff/src/batch.ts --batch phase0 --engine manifold --records bakeoff/baseline [--prompts p01-press-cap,...] [--runs 1,2,3]
 *
 * The slot list is every engine, prompt, and run, sorted and shuffled with the seeded stream. Up to 3 slots run at a
 * time, in that order. A slot with a record is done, so a stopped batch resumes with the first slot that has none. An
 * attempt that ends on infrastructure is logged and run again, at most twice. A third scores the slot as a failure.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { BAKEOFF_DIR, BAMBU_VERSION, PRINTER, prompt as promptById, PROMPTS, REPO_DIR } from './frozen'
import { parseRecord, recordName } from './record'
import { delivered, infrastructureLimit, scoreAttempt, type ScoreContext } from './score'
import { ENGINES, type Engine, type Slot, slotOrder } from './seed'
import { runSlicer, SLICER } from './sidecar'
import { attemptPaths, runAttempt, type SlotEnv } from './slot'

export const SCRATCH = join(homedir(), 'scratch', '20261207-blender-bakeoff')
const MAX_ATTEMPTS = 3
const CONCURRENCY = 3

/** The run tool's packages, as the workflow names them, for warming the uv cache. */
const RUN_PACKAGES = ['manifold3d', 'numpy', 'pillow']

export function bambuCli(): string {
  const fromEnv = process.env.BAMBU_STUDIO_CLI
  if (fromEnv !== undefined) return fromEnv
  const file = join(SCRATCH, 'tools', 'bambu.env')
  const line = existsSync(file) ? readFileSync(file, 'utf8').match(/^BAMBU_STUDIO_CLI=(.+)$/m) : null
  if (line?.[1] === undefined) throw new Error('set BAMBU_STUDIO_CLI, or install Bambu Studio with scripts/ci/install-bambu-linux.sh into the scratch tools folder')
  return line[1]
}

async function sh(command: string[], cwd = REPO_DIR): Promise<{ code: number; out: string; err: string }> {
  const child = Bun.spawn(command, { cwd, stdout: 'pipe', stderr: 'pipe' })
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
  return { code, out: out.trim(), err: err.trim() }
}

/** Rules section 1, host conditions: every required program is there, and the uv cache is warm. */
async function preflight(engine: Engine, cli: string, presetCache: string): Promise<string> {
  if (engine === 'blender') throw new Error('the Blender engine lands in Phase 1; its preflight (Blender, rust-blender-mcp) comes with it')
  if (!existsSync(SLICER)) throw new Error(`no ${SLICER}: build it with cargo build --release --bin bakeoff-slice in src-tauri`)
  const check = await runSlicer(cli, ['--check'], { cache: presetCache, printer: PRINTER })
  if (!check.ok) throw new Error(`the slicer check failed: ${check.error}`)
  if (check.studio !== BAMBU_VERSION) throw new Error(`Bambu Studio ${check.studio} is not ${BAMBU_VERSION}`)
  const uv = await sh(['uv', '--version'])
  if (uv.code !== 0) throw new Error('uv is missing')
  const warm = await sh(['uv', 'run', '--no-project', ...RUN_PACKAGES.flatMap((p) => ['--with', p]), 'python', '-c', 'import manifold3d, numpy, PIL'])
  if (warm.code !== 0) throw new Error(`warming the uv cache failed: ${warm.err}`)
  const scorer = await sh(['uv', 'sync', '--frozen', '--quiet', '--project', join(BAKEOFF_DIR, 'py')])
  if (scorer.code !== 0) throw new Error(`the scorer's environment failed: ${scorer.err}`)
  return check.studio
}

function anthropic(): SlotEnv['anthropic'] {
  // The machine's own Anthropic login, from its environment. It is set as an API key in the run's own app data and
  // held in memory as its Keychain. It is never written to a tracked file.
  const key = process.env.ANTHROPIC_AUTH_TOKEN ?? process.env.ANTHROPIC_API_KEY
  const baseUrl = process.env.ANTHROPIC_BASE_URL
  if (key === undefined || baseUrl === undefined) throw new Error('no Anthropic login in the environment (ANTHROPIC_AUTH_TOKEN and ANTHROPIC_BASE_URL)')
  return { key, baseUrl }
}

async function main() {
  const { values } = parseArgs({
    options: {
      batch: { type: 'string' },
      engine: { type: 'string' },
      records: { type: 'string' },
      prompts: { type: 'string' },
      runs: { type: 'string' },
      limit: { type: 'string' },
    },
    strict: true,
  })
  const engine = values.engine as Engine
  if (!ENGINES.includes(engine) || values.batch === undefined || values.records === undefined) {
    throw new Error('usage: batch.ts --batch <name> --engine manifold|blender --records <folder> [--prompts a,b] [--runs 1,2,3] [--limit n]')
  }
  const batch = values.batch
  const records = resolve(values.records)
  mkdirSync(records, { recursive: true })
  const ids = PROMPTS.map((p) => p.id)
  const wantPrompts = values.prompts === undefined ? ids : values.prompts.split(',')
  const wantRuns = values.runs === undefined ? [1, 2, 3] : values.runs.split(',').map(Number)
  // The order comes from the full list, so a partial batch runs its slots in their places in it.
  const order = slotOrder([engine], ids, [1, 2, 3]).filter((s) => wantPrompts.includes(s.prompt) && wantRuns.includes(s.run))
  const todo = order.filter((s) => !existsSync(join(records, recordName(s.engine, s.prompt, s.run))))
  const limited = values.limit === undefined ? todo : todo.slice(0, Number(values.limit))
  console.log(`batch ${batch}: ${order.length} slots, ${order.length - todo.length} with records, running ${limited.length}`)

  const cli = bambuCli()
  const presetCache = join(SCRATCH, batch, 'preset-cache')
  const studio = await preflight(engine, cli, presetCache)
  const appCommit = (await sh(['git', 'rev-parse', 'HEAD'])).out
  const env: Omit<SlotEnv, 'delivered'> = { anthropic: anthropic(), bambuCli: cli, presetCache, appVersion: `bakeoff-${appCommit.slice(0, 12)}` }

  const runSlot = async (slot: Slot) => {
    const p = promptById(slot.prompt)
    const slotDir = join(SCRATCH, batch, slot.engine, slot.prompt, String(slot.run))
    mkdirSync(slotDir, { recursive: true })
    const log = (line: string) => console.log(`[${slot.engine} ${slot.prompt} r${slot.run}] ${line}`)
    // An attempt folder left by a stopped batch was cut off by the harness, outside the agent's tools.
    const earlier = readdirSync(slotDir).filter((n) => /^attempt-\d+$/.test(n)).map((n) => Number(n.slice(8))).sort((a, b) => a - b)
    const attempts: ScoreContext['attempts'] = earlier.map((n) => ({ attempt: n, dir: join(slotDir, `attempt-${n}`), startedAt: 0, endedAt: 0, outcome: 'infrastructure' as const, cause: 'the harness stopped during this attempt' }))
    const ctx = (): ScoreContext => ({ batch, engine: slot.engine, run: slot.run, appCommit, bambuStudio: studio, bambuCli: cli, presetCache, attempts })
    while (attempts.length < MAX_ATTEMPTS) {
      const n = (attempts.at(-1)?.attempt ?? 0) + 1
      const paths = attemptPaths(join(slotDir, `attempt-${n}`))
      const startedAt = Date.now()
      log(`attempt ${n}`)
      const attempt = await runAttempt(p, paths, { ...env, delivered: (dir, receipts) => delivered(p, dir, receipts) }, log)
      if (attempt.kind === 'infrastructure') {
        log(`infrastructure: ${attempt.cause}`)
        attempts.push({ attempt: n, dir: paths.dir, startedAt, endedAt: Date.now(), outcome: 'infrastructure', cause: attempt.cause })
        continue
      }
      attempts.push({ attempt: n, dir: paths.dir, startedAt, endedAt: attempt.endedAt, outcome: 'scored', cause: null })
      const record = await scoreAttempt(p, paths, attempt, ctx())
      writeRecord(records, record)
      log(`gate ${record.gate.pass ? 'passed' : 'failed'}, F ${record.scores.F.toFixed(2)}, ${record.outcome.wallMinutes.toFixed(1)} min, $${record.outcome.costUsd.toFixed(2)}`)
      return
    }
    const last = attempts.at(-1)
    if (last !== undefined) last.outcome = 'infrastructure_limit'
    writeRecord(records, infrastructureLimit(p, ctx()))
    log('three infrastructure failures: scored as a failure')
  }

  const queue = [...limited]
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, queue.length) }, async () => {
      for (let slot = queue.shift(); slot !== undefined; slot = queue.shift()) await runSlot(slot)
    }),
  )
}

function writeRecord(dir: string, record: unknown) {
  const parsed = parseRecord(record, 'a new record')
  writeFileSync(join(dir, recordName(parsed.engine, parsed.prompt, parsed.run)), `${JSON.stringify(parsed, null, 2)}\n`)
}

if (import.meta.main) await main()
