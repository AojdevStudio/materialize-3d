/**
 * Runs a batch of slots (rules sections 1, 4, 10, and 11).
 *
 *   bun bakeoff/src/batch.ts --batch phase0 --engine manifold --records bakeoff/baseline [--prompts p01-press-cap,...] [--runs 1,2,3]
 *   bun bakeoff/src/batch.ts --batch phase2 --engine both --records <folder>
 *
 * `--engine both` is Phase 2: both engines' slots in one list. `--limit 0` runs the preflight alone.
 *
 * The slot list is every engine, prompt, and run, sorted and shuffled with the seeded stream. Up to 3 slots run at a
 * time, in that order. A slot with a record is done, so a stopped batch resumes with the first slot that has none. An
 * attempt that ends on infrastructure is logged and run again, at most twice. A third scores the slot as a failure.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { type BlenderMcp, installBlenderMcp } from '../../sidecar/src/blender/install'
import { BLENDER_MCP_VERSION } from '../../sidecar/src/blender/pins'
import { BAKEOFF_DIR, BAMBU_VERSION, PRINTER, prompt as promptById, PROMPTS, REPO_DIR } from './frozen'
import { parseRecord, recordName, writeAtomic, writeRecord } from './record'
import { BLENDER, BLENDER_VERSION } from './render'
import { delivered, infrastructureLimit, scoreAttempt, type ScoreContext } from './score'
import { ENGINES, type Engine, type Slot, slotOrder } from './seed'
import { runSlicer, Sidecar, SLICER } from './sidecar'
import { attemptPaths, runAttempt, type SlotEnv } from './slot'

export const SCRATCH = join(homedir(), 'scratch', '20261207-blender-bakeoff')
const MAX_ATTEMPTS = 3
const CONCURRENCY = 3

/** The run tool's packages, as the workflow names them, for warming the uv cache. */
const RUN_PACKAGES = ['manifold3d', 'numpy', 'pillow']

/** The pinned rust-blender-mcp, installed where CI and the engine's tests keep it, outside the repo. */
const BLENDER_MCP_DIR = process.env.BAKEOFF_BLENDER_MCP ?? join(homedir(), '.cache', 'materialize-3d', 'blender-mcp')

/** What a Blender run uses on this host, as its preflight found it. */
interface BlenderHost {
  version: string
  mcp: BlenderMcp
}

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

/**
 * Rules section 1, host conditions: every required program is there, and the uv cache is warm. A batch with Blender
 * slots also checks Blender and rust-blender-mcp and starts Blender once. Blender runs are offered `run` too.
 */
async function preflight(engines: readonly Engine[], cli: string, presetCache: string, dir: string): Promise<{ studio: string; blender: BlenderHost | null }> {
  if (!existsSync(SLICER)) throw new Error(`no ${SLICER}: build it with cargo build --release --features bakeoff --bin bakeoff-slice in src-tauri`)
  const check = await runSlicer(cli, ['--check'], { cache: presetCache, printer: PRINTER })
  if (!check.ok) throw new Error(`the slicer check failed: ${check.error}`)
  if (check.studio !== BAMBU_VERSION) throw new Error(`Bambu Studio ${check.studio} is not ${BAMBU_VERSION}`)
  const uv = await sh(['uv', '--version'])
  if (uv.code !== 0) throw new Error('uv is missing')
  const warm = await sh(['uv', 'run', '--no-project', ...RUN_PACKAGES.flatMap((p) => ['--with', p]), 'python', '-c', 'import manifold3d, numpy, PIL'])
  if (warm.code !== 0) throw new Error(`warming the uv cache failed: ${warm.err}`)
  const scorer = await sh(['uv', 'sync', '--frozen', '--quiet', '--project', join(BAKEOFF_DIR, 'py')])
  if (scorer.code !== 0) throw new Error(`the scorer's environment failed: ${scorer.err}`)
  return { studio: check.studio, blender: engines.includes('blender') ? await blenderPreflight(cli, presetCache, dir) : null }
}

/**
 * The Blender engine's preflight: the pinned Blender is the one the sidecar starts, the pinned rust-blender-mcp is
 * installed, a real Blender starts headless and loads the pinned bridge, and the app's sidecar reports nothing the
 * Blender engine lacks. It sets no login, so the sidecar's login need is the only one it leaves.
 */
async function blenderPreflight(cli: string, presetCache: string, dir: string): Promise<BlenderHost> {
  const version = (await sh([BLENDER, '--version'])).out.match(/Blender (\d+\.\d+\.\d+)/)?.[1] ?? null
  if (version !== BLENDER_VERSION) throw new Error(`the Blender engine runs on Blender ${BLENDER_VERSION}, found ${version ?? 'none'} at ${BLENDER}`)
  // The sidecar starts the `blender` its PATH finds, the harness's own PATH, so that one must be the pinned one.
  const onPath = Bun.which('blender')
  if (onPath === null || realpathSync(onPath) !== realpathSync(BLENDER)) throw new Error(`the sidecar would start ${onPath ?? 'no blender'} from PATH, not the pinned ${BLENDER}`)
  const mcp = await installBlenderMcp(BLENDER_MCP_DIR)

  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  // Blender starts once as the adapter starts it: headless, factory settings, its own user folder, the pinned bridge.
  const marker = 'm3d-preflight: bridge loaded in Blender'
  const python = ['import sys, bpy', `sys.path.insert(0, ${JSON.stringify(mcp.bridgeDir)})`, 'import bmcp_bridge', `print(${JSON.stringify(marker)}, '.'.join(map(str, bpy.app.version)))`]
  const child = Bun.spawn([BLENDER, '--background', '--factory-startup', '--python-exit-code', '1', '--python-expr', python.join('\n')], {
    cwd: dir,
    env: { ...process.env, BLENDER_USER_RESOURCES: join(dir, 'blender-user') },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
  if (code !== 0 || !out.includes(`${marker} ${BLENDER_VERSION}`)) throw new Error(`Blender did not start with the pinned bridge (exit ${code}): ${(out + err).slice(-2000)}`)

  // The app's own sidecar, as each Blender run starts it, finds the server and bridge, and its server lists its tools.
  const sidecar = new Sidecar({
    data: join(dir, 'app-data'),
    projects: join(dir, 'projects'),
    observe: join(dir, 'observe.jsonl'),
    hostLog: join(dir, 'host.jsonl'),
    presetCache,
    bambuCli: cli,
    appVersion: 'bakeoff-preflight',
    blenderMcp: mcp.bridgeDir,
  })
  try {
    await Promise.race([sidecar.ready(), Bun.sleep(60_000).then(() => Promise.reject(new Error('the preflight sidecar was not ready in 60 s')))])
    const needs = await sidecar.call<{ kind: string; fix: string }[]>('setup.check', { engine: 'blender' })
    const lacking = needs.filter((need) => need.kind !== 'login')
    if (lacking.length > 0) throw new Error(`the sidecar cannot run the Blender engine: ${lacking.map((need) => need.fix).join(' ')}`)
  } finally {
    await sidecar.close()
  }
  return { version, mcp }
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
  const engines: readonly Engine[] = values.engine === 'both' ? ENGINES : ENGINES.filter((engine) => engine === values.engine)
  if (engines.length === 0 || values.batch === undefined || values.records === undefined) {
    throw new Error('usage: batch.ts --batch <name> --engine manifold|blender|both --records <folder> [--prompts a,b] [--runs 1,2,3] [--limit n]')
  }
  const batch = values.batch
  const records = resolve(values.records)
  mkdirSync(records, { recursive: true })
  const ids = PROMPTS.map((p) => p.id)
  const wantPrompts = values.prompts === undefined ? ids : values.prompts.split(',')
  const wantRuns = values.runs === undefined ? [1, 2, 3] : values.runs.split(',').map(Number)
  // The order comes from the full list, so a partial batch runs its slots in their places in it. Both engines share
  // one list, so their slots interleave (rules sections 9 and 11).
  const order = slotOrder(engines, ids, [1, 2, 3]).filter((s) => wantPrompts.includes(s.prompt) && wantRuns.includes(s.run))
  const appCommit = (await sh(['git', 'rev-parse', 'HEAD'])).out
  // A slot is done only by a whole record of this batch on this commit (rules sections 10 and 11). Any other file in
  // its place stops the batch, so it is never taken for done or written over.
  const todo = order.filter((s) => {
    const file = join(records, recordName(s.engine, s.prompt, s.run))
    if (!existsSync(file)) return true
    const record = parseRecord(JSON.parse(readFileSync(file, 'utf8')), file)
    const same = record.engine === s.engine && record.prompt === s.prompt && record.run === s.run
    if (!same || record.batch !== batch || record.settings.appCommit !== appCommit) {
      const was = `${record.engine} ${record.prompt} r${record.run} of batch ${record.batch} at ${record.settings.appCommit.slice(0, 7)}`
      throw new Error(`${file} holds ${was}, not ${s.engine} ${s.prompt} r${s.run} of ${batch} at ${appCommit.slice(0, 7)}`)
    }
    return false
  })
  const limited = values.limit === undefined ? todo : todo.slice(0, Number(values.limit))
  console.log(`batch ${batch}: ${order.length} slots, ${order.length - todo.length} with records, running ${limited.length}`)

  const cli = bambuCli()
  const presetCache = join(SCRATCH, batch, 'preset-cache')
  const host = await preflight(engines, cli, presetCache, join(SCRATCH, batch, 'preflight'))
  const studio = host.studio
  console.log(`preflight passed: Bambu Studio ${studio}${host.blender === null ? '' : `, Blender ${host.blender.version}, rust-blender-mcp ${BLENDER_MCP_VERSION} at ${host.blender.mcp.bridgeDir}`}`)
  if (limited.length === 0) return
  const env: Omit<SlotEnv, 'delivered'> = {
    anthropic: anthropic(),
    bambuCli: cli,
    presetCache,
    appVersion: `bakeoff-${appCommit.slice(0, 12)}`,
    // Every slot of a batch with Blender gets the same sidecar, the app's, which bundles the server and bridge.
    blenderMcp: host.blender?.mcp.bridgeDir ?? null,
  }

  const runSlot = async (slot: Slot) => {
    const p = promptById(slot.prompt)
    const slotDir = join(SCRATCH, batch, slot.engine, slot.prompt, String(slot.run))
    mkdirSync(slotDir, { recursive: true })
    const log = (line: string) => console.log(`[${slot.engine} ${slot.prompt} r${slot.run}] ${line}`)
    // A Blender slot runs only in a batch whose preflight checked Blender, so its host is set.
    const blender = slot.engine === 'blender' ? host.blender : null
    // Each attempt is logged when it ends, so a resumed batch keeps the causes. An attempt folder with no log entry was
    // cut off by the harness itself, outside the agent's tools (rules section 4).
    const logFile = join(slotDir, 'attempts.json')
    // The slot folder belongs to one app commit. Attempts made on another commit are not this batch's, so a folder that
    // holds them stops the batch instead of using up this commit's reruns.
    const commitFile = join(slotDir, 'commit')
    const folderCommit = existsSync(commitFile) ? readFileSync(commitFile, 'utf8').trim() : null
    if (folderCommit !== null && folderCommit !== appCommit) {
      throw new Error(`${slotDir} holds attempts made on ${folderCommit.slice(0, 7)}, not ${appCommit.slice(0, 7)}: move it aside or use another batch name`)
    }
    if (folderCommit === null && readdirSync(slotDir).some((n) => /^attempt-\d+$/.test(n))) {
      throw new Error(`${slotDir} holds attempts with no commit recorded: move it aside or use another batch name`)
    }
    writeAtomic(commitFile, `${appCommit}\n`)
    const logged: ScoreContext['attempts'] = existsSync(logFile) ? (JSON.parse(readFileSync(logFile, 'utf8')) as ScoreContext['attempts']) : []
    const earlier = readdirSync(slotDir).filter((n) => /^attempt-\d+$/.test(n)).map((n) => Number(n.slice(8))).sort((a, b) => a - b)
    const attempts: ScoreContext['attempts'] = earlier.map(
      (n) => logged.find((a) => a.attempt === n && a.outcome === 'infrastructure') ?? { attempt: n, dir: join(slotDir, `attempt-${n}`), startedAt: 0, endedAt: 0, outcome: 'infrastructure' as const, cause: 'the harness stopped during this attempt' },
    )
    const keep = () => writeAtomic(logFile, JSON.stringify(attempts, null, 2))
    const ctx = (): ScoreContext => ({ batch, engine: slot.engine, run: slot.run, appCommit, bambuStudio: studio, blender: blender?.version ?? null, blenderMcp: blender === null ? null : BLENDER_MCP_VERSION, bambuCli: cli, presetCache, attempts })
    while (attempts.length < MAX_ATTEMPTS) {
      const n = (attempts.at(-1)?.attempt ?? 0) + 1
      const paths = attemptPaths(join(slotDir, `attempt-${n}`))
      const startedAt = Date.now()
      log(`attempt ${n}`)
      const attempt = await runAttempt(p, slot.engine, paths, { ...env, delivered: (dir, receipts) => delivered(p, dir, receipts) }, log)
      if (attempt.kind === 'infrastructure') {
        log(`infrastructure: ${attempt.cause}`)
        attempts.push({ attempt: n, dir: paths.dir, startedAt, endedAt: Date.now(), outcome: 'infrastructure', cause: attempt.cause })
        keep()
        continue
      }
      // Rules section 4: a required program gone after the preflight reruns the slot, as the scorer needs them too.
      const gone = await missingProgram(cli, blender)
      if (gone !== null) {
        log(`infrastructure: ${gone}`)
        attempts.push({ attempt: n, dir: paths.dir, startedAt, endedAt: Date.now(), outcome: 'infrastructure', cause: gone })
        keep()
        continue
      }
      // Rules section 4: a program lost while the scorer runs is an infrastructure failure too. The scorer needs uv, the
      // slicer, and Bambu Studio, so a score taken while one went missing is not kept.
      const scored = await scoreAttempt(p, paths, attempt, { ...ctx(), attempts: [...attempts, { attempt: n, dir: paths.dir, startedAt, endedAt: attempt.endedAt, outcome: 'scored', cause: null }] }).then(
        (record) => ({ record, error: null }),
        (error: unknown) => ({ record: null, error }),
      )
      const lost = await missingProgram(cli, blender)
      if (lost !== null) {
        log(`infrastructure: ${lost}`)
        attempts.push({ attempt: n, dir: paths.dir, startedAt, endedAt: Date.now(), outcome: 'infrastructure', cause: `while scoring: ${lost}` })
        keep()
        continue
      }
      if (scored.record === null) throw scored.error
      attempts.push({ attempt: n, dir: paths.dir, startedAt, endedAt: attempt.endedAt, outcome: 'scored', cause: null })
      keep()
      const { record } = scored
      writeRecord(records, record)
      log(`gate ${record.gate.pass ? 'passed' : 'failed'}, F ${record.scores.F.toFixed(2)}, ${record.outcome.wallMinutes.toFixed(1)} min, $${record.outcome.costUsd.toFixed(2)}`)
      return
    }
    const last = attempts.at(-1)
    if (last !== undefined) last.outcome = 'infrastructure_limit'
    keep()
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

/** The first required program that is gone, or null. A Blender slot also needs Blender and rust-blender-mcp. */
async function missingProgram(cli: string, blender: BlenderHost | null): Promise<string | null> {
  if (!existsSync(cli)) return `Bambu Studio is gone: ${cli}`
  if (blender !== null && !existsSync(BLENDER)) return `Blender is gone: ${BLENDER}`
  if (blender !== null && !(existsSync(blender.mcp.server) && existsSync(join(blender.mcp.bridgeDir, 'bmcp_bridge.so')))) return `rust-blender-mcp is gone: ${blender.mcp.bridgeDir}`
  if (!existsSync(SLICER)) return `the slicer is gone: ${SLICER}`
  if ((await sh(['uv', '--version']).catch(() => ({ code: 1 }))).code !== 0) return 'uv is gone'
  return null
}

if (import.meta.main) await main()
