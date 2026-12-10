/**
 * Scores one run into its record: the gate (rules section 3), the engine boundary (section 1), the probes through the
 * Python scorer (sections 5 and 6), and F and E (section 7). V and the run score come with the judges in Phase 2.
 */
import { accessSync, constants, cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join, normalize, resolve } from 'node:path'
import { SERVER_TOOLS } from '../../sidecar/src/blender/pins'
import { boundary } from './boundary'
import { BAKEOFF_DIR, MODEL_CALL_CAP, PRINTER, type Prompt, printPath, TOKEN_CAP, WALL_CAP_MS } from './frozen'
import { type CallStart, firstCrossing, modelCalls, readObserve, tokenTotals } from './observe'
import type { BakeoffRecord } from './record'
import type { Engine } from './seed'
import { runSlicer, sha256, type SliceReceipt } from './sidecar'
import type { Attempt, AttemptPaths } from './slot'
import { efficiency } from './verdict'

const PY = join(BAKEOFF_DIR, 'py')

/**
 * Each engine's own geometry tools (rules section 1). manifold3d builds with `run`. Blender builds with each call
 * through the MCP bridge: the pinned server's tools, and the adapter's `rebuild`, which reruns the saved scene script in
 * a new Blender. A Blender run is offered `run` too, and a mesh `run` writes there fails the boundary.
 */
export const GEOMETRY_TOOLS: Record<Engine, readonly string[]> = { manifold: ['run'], blender: [...SERVER_TOOLS, 'rebuild'] }

/** One call of the Python scorer, in its own pinned environment. */
export async function scorer<T>(command: string, request: object): Promise<T> {
  const child = Bun.spawn(['uv', 'run', '--project', PY, '--frozen', '--quiet', 'python', '-m', 'bakeoff_score', command], {
    stdin: new TextEncoder().encode(JSON.stringify(request)),
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
  if (code !== 0) throw new Error(`the scorer's ${command} failed (${code}): ${err.slice(-3000)}`)
  return JSON.parse(out) as T
}

interface ThreeMf {
  sha256: string | null
  error: string | null
  gcodePlates: string[]
  plates: { index: string | null; objects: number }[]
}

/**
 * A sliced 3MF has exactly one plate with G-code, and that plate's sliced object count equals the number of parts. A
 * file that is not a readable 3MF fails.
 */
export function slicedCheck(info: ThreeMf, parts: number) {
  const only = info.gcodePlates.length === 1 ? info.gcodePlates[0]?.match(/plate_(\d+)\.gcode$/)?.[1] : undefined
  const plate = only === undefined ? undefined : info.plates.find((p) => p.index === only)
  const objects = plate?.objects ?? null
  return { pass: info.error === null && objects === parts, info: { ...info, objects } }
}

async function sliced(path: string, parts: number) {
  return slicedCheck(await scorer<ThreeMf>('threemf', { path }), parts)
}

/** A regular file the harness can read. A part it cannot read is missing, so its slot fails instead of the batch. */
const isFile = (path: string) => {
  try {
    if (!statSync(path).isFile()) return false
    accessSync(path, constants.R_OK)
    return true
  } catch {
    return false
  }
}

/** Gate item 2: every STL in `parts` is a readable file in the project folder's top level. */
function filesItem(prompt: Prompt, projectDir: string) {
  const missing = prompt.parts.filter((name) => !isFile(join(projectDir, name)))
  return { pass: missing.length === 0, detail: { missing } }
}

/** Gate item 5: the agent's last successful slice that wrote `print/<id>.3mf`, checked against the final files. */
async function deliveredItem(prompt: Prompt, projectDir: string, receipts: readonly SliceReceipt[]) {
  const target = printPath(prompt)
  const last = [...receipts].reverse().find((r) => r.ok && r.output === target)
  if (last === undefined) return { pass: false, detail: { reason: `no successful slice wrote ${target}` } }
  const inputs = [...last.inputs].sort()
  const parts = [...prompt.parts].map((p) => normalize(p)).sort()
  const sameInputs = inputs.length === parts.length && inputs.every((p, i) => p === parts[i])
  const finalSha = (rel: string) => (isFile(join(projectDir, rel)) ? sha256(join(projectDir, rel)) : null)
  const inputsUnchanged = parts.every((p) => last.inputSha[p] !== undefined && last.inputSha[p] === finalSha(p))
  const outputUnchanged = last.outputSha !== null && last.outputSha === finalSha(target)
  const file = isFile(join(projectDir, target)) ? await sliced(join(projectDir, target), parts.length) : { pass: false, info: null }
  const pass = sameInputs && inputsUnchanged && outputUnchanged && file.pass
  return { pass, detail: { operation: last.operation, inputs, sameInputs, inputsUnchanged, outputUnchanged, threemf: file.info } }
}

/** Gate items 2 and 5 together, which decide a continuation. */
export async function delivered(prompt: Prompt, projectDir: string, receipts: readonly SliceReceipt[]): Promise<boolean> {
  return filesItem(prompt, projectDir).pass && (await deliveredItem(prompt, projectDir, receipts)).pass
}

interface PartsAnswer {
  versions: Record<string, string>
  parts: Record<
    string,
    | { exists: false }
    | {
        exists: true
        sha256: string
        closed: { pass: boolean } & Record<string, unknown>
        placement?: unknown
        probes: { probe: string; spec: unknown; pass: boolean; missing: number; values: BakeoffRecord['probes'][number]['values']; detail: string | null }[]
      }
  >
}

/** The `uv run` flags that take a value as the next argument, as uv 0.13 documents them. */
const UV_VALUE_FLAGS = new Set([
  '--python', '-p', '--with', '-w', '--with-requirements', '--with-editable', '--project', '--directory', '--package',
  '--extra', '--group', '--only-group', '--no-group', '--index', '--default-index', '--index-url', '-i',
  '--extra-index-url', '--find-links', '-f', '--index-strategy', '--keyring-provider', '--resolution', '--prerelease',
  '--exclude-newer', '--env-file', '--python-platform', '--config-file', '--cache-dir', '--color', '--link-mode',
  '--refresh-package', '--reinstall-package', '--upgrade-package', '-P', '--no-binary-package', '--no-build-package',
  '--config-setting', '-C',
])

/** The index of the program `uv run` runs: its first argument that is neither a flag nor a flag's value. -1 if none. */
export function programIndex(args: readonly string[]): number {
  if (args[0] !== 'run') return -1
  for (let i = 1; i < args.length; i++) {
    const arg = args[i] as string
    if (arg === '--') return i + 1 < args.length ? i + 1 : -1
    if (!arg.startsWith('-')) return i
    if (!arg.includes('=') && UV_VALUE_FLAGS.has(arg)) i++
  }
  return -1
}

const PRINT_VERSIONS = 'import importlib.metadata as m, json; print(json.dumps({d.metadata["Name"].lower(): d.version for d in m.distributions()}))'

/**
 * The Python packages each distinct environment of the run's `uv run` calls resolved to. A call's uv flags, everything
 * before its `python` program, are replayed offline in the project folder against the same uv cache, so `--python`,
 * `--with-requirements`, and a project's own settings resolve as they did. A call whose program is not `python` is
 * recorded with the reason it could not be replayed.
 */
async function pythonVersions(starts: readonly CallStart[], projectDir: string): Promise<BakeoffRecord['settings']['python']> {
  // One entry per set of uv flags. A program `uv run` starts, `python` or a script, runs in the environment its flags
  // resolve, so any call replays it. A script with inline metadata (PEP 723) resolves its own, and cannot be replayed.
  const environments = new Map<string, { flags: string[]; why: string | null }>()
  for (const call of starts) {
    if (call.name !== 'run') continue
    const args = (call.args as { args?: unknown }).args
    if (!Array.isArray(args) || !args.every((a) => typeof a === 'string')) continue
    const program = programIndex(args)
    // A `--` before the program ends uv's own flags, so the replay drops it to add its own after them.
    // `--script` makes uv read its program as a script file, which the replay's `python` is not, so the replay drops it.
    const flags = (program === -1 ? args : args.slice(0, program)).filter((a, i, all) => !(a === '--' && i === all.length - 1) && a !== '--script' && a !== '-s')
    const script = program === -1 ? undefined : args[program]
    const path = script === undefined ? undefined : resolve(projectDir, script)
    const inline = path !== undefined && script?.endsWith('.py') === true && isFile(path) && /^# \/\/\/ script$/m.test(readFileSync(path, 'utf8'))
    const why = program === -1 ? 'not a `uv run` call with a program' : inline ? `${script} declares its own packages (PEP 723)` : null
    const key = JSON.stringify(inline ? args.slice(0, program + 1) : flags)
    // A replayable entry is never replaced by a later call with the same flags.
    if (environments.get(key)?.why === null) continue
    environments.set(key, { flags: inline ? args.slice(0, program + 1) : flags, why })
  }
  const out: BakeoffRecord['settings']['python'] = []
  for (const { flags, why } of environments.values()) {
    if (why !== null) {
      out.push({ args: flags, resolved: {}, error: `not replayed: ${why}` })
      continue
    }
    const child = Bun.spawn(['uv', ...flags, '--offline', '--quiet', 'python', '-c', PRINT_VERSIONS], { cwd: projectDir, stdout: 'pipe', stderr: 'pipe' })
    const [text, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
    out.push(code === 0 ? { args: flags, resolved: JSON.parse(text) as Record<string, string>, error: null } : { args: flags, resolved: {}, error: err.trim().slice(-500) })
  }
  return out
}

export interface ScoreContext {
  batch: string
  engine: Engine
  run: number
  appCommit: string
  bambuStudio: string | null
  /** The Blender and rust-blender-mcp versions a Blender run used. Null for a manifold3d run. */
  blender: string | null
  blenderMcp: string | null
  bambuCli: string
  presetCache: string
  attempts: BakeoffRecord['attempts']
}

export async function scoreAttempt(prompt: Prompt, paths: AttemptPaths, attempt: Extract<Attempt, { kind: 'run' }>, ctx: ScoreContext): Promise<BakeoffRecord> {
  const lines = readObserve(paths.observe)
  const calls = modelCalls(lines)
  const tokens = tokenTotals(calls)
  const starts = lines.filter((l): l is CallStart => l.t === 'start')
  const toolCalls: Record<string, number> = {}
  for (const s of starts) toolCalls[s.name] = (toolCalls[s.name] ?? 0) + 1
  const wallMs = attempt.endedAt - attempt.firstMessageAt
  const capsPass =
    attempt.ended !== 'wall_cap' && attempt.ended !== 'call_cap' && attempt.ended !== 'token_cap' && wallMs <= WALL_CAP_MS && calls.length <= MODEL_CALL_CAP && firstCrossing(calls, TOKEN_CAP) === undefined
  const { projectDir } = attempt

  const files = filesItem(prompt, projectDir)
  const answer = await scorer<PartsAnswer>('parts', { dir: projectDir, parts: prompt.parts, probes: prompt.probes })
  const closedParts = Object.fromEntries(Object.entries(answer.parts).map(([name, p]) => [name, p.exists ? p.closed : { pass: false, status: 'missing' }]))
  const closed = { pass: prompt.parts.every((name) => closedParts[name]?.pass === true), detail: closedParts }

  // Gate item 4: the scorer's own slice of the final parts, in a folder of its own, through the app's slice code.
  let printable: { pass: boolean; detail: unknown } = { pass: false, detail: { reason: 'a part is missing' } }
  if (files.pass) {
    const dir = join(paths.dir, 'scorer-slice')
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
    for (const name of prompt.parts) cpSync(join(projectDir, name), join(dir, name))
    const result = await runSlicer(ctx.bambuCli, [], { dir, cache: ctx.presetCache, inputs: prompt.parts, output: 'scorer.3mf', printer: PRINTER })
    if (result.ok) {
      const file = await sliced(join(dir, 'scorer.3mf'), prompt.parts.length)
      printable = { pass: file.pass, detail: { slicer: result, threemf: file.info } }
    } else printable = { pass: false, detail: { slicer: result } }
  }
  const deliveredGate = files.pass ? await deliveredItem(prompt, projectDir, attempt.receipts) : { pass: false, detail: { reason: 'a part is missing' } }
  const engineBoundary = boundary(lines, GEOMETRY_TOOLS[ctx.engine])
  const boundaryItem = { pass: engineBoundary.pass, detail: { changes: engineBoundary.changes } }
  const caps = { pass: capsPass, detail: { ended: attempt.ended, wallMinutes: wallMs / 60_000, modelCalls: calls.length, tokens: tokens.total } }
  const gatePass = caps.pass && files.pass && closed.pass && printable.pass && deliveredGate.pass && boundaryItem.pass

  const probes = prompt.parts.flatMap((name) => {
    const part = answer.parts[name]
    const specs = (prompt.probes[name] ?? []) as { probe: string }[]
    if (part === undefined || !part.exists) {
      return specs.map((spec) => ({ part: name, probe: spec.probe, spec, pass: false, missing: 1, values: [], detail: 'the part is missing' }))
    }
    return part.probes.map((p) => ({ part: name, ...p }))
  })
  const passed = probes.filter((p) => p.pass).length
  const values = probes.flatMap((p) => p.values)
  const mmErrors = values.filter((v) => v.unit === 'mm' && v.error !== null).map((v) => Math.abs(v.error as number)).sort((a, b) => a - b)
  const degErrors = values.filter((v) => v.unit === 'deg' && v.error !== null).map((v) => Math.abs(v.error as number))
  const median = mmErrors.length === 0 ? null : mmErrors.length % 2 === 1 ? (mmErrors[(mmErrors.length - 1) / 2] as number) : ((mmErrors[mmErrors.length / 2 - 1] as number) + (mmErrors[mmErrors.length / 2] as number)) / 2

  const printFile = join(projectDir, printPath(prompt))
  return {
    schema: 1,
    batch: ctx.batch,
    engine: ctx.engine,
    prompt: prompt.id,
    category: prompt.category,
    run: ctx.run,
    settings: {
      appCommit: ctx.appCommit,
      model: { provider: 'anthropic', modelId: 'claude-opus-5-5' },
      thinking: 'high',
      helper: null,
      printer: { ...PRINTER },
      bambuStudio: ctx.bambuStudio,
      python: await pythonVersions(starts, projectDir),
      blender: ctx.blender,
      blenderMcp: ctx.blenderMcp,
    },
    attempts: ctx.attempts,
    outcome: {
      ended: attempt.ended,
      error: attempt.error,
      firstMessageAt: attempt.firstMessageAt,
      endedAt: attempt.endedAt,
      wallMinutes: wallMs / 60_000,
      turns: attempt.turns,
      continuations: attempt.continuations,
      modelCalls: calls.length,
      tokens: { input: tokens.input, output: tokens.output, cacheRead: tokens.cacheRead, cacheWrite: tokens.cacheWrite, total: tokens.total },
      usageFields: [...tokens.fields],
      costUsd: tokens.costUsd,
      toolCalls,
    },
    artifacts: {
      dir: paths.dir,
      project: attempt.project,
      stl: Object.fromEntries(prompt.parts.map((name) => [name, isFile(join(projectDir, name)) ? sha256(join(projectDir, name)) : null])),
      print: isFile(printFile) ? sha256(printFile) : null,
      transcript: join(paths.dir, 'transcript.json'),
    },
    gate: { pass: gatePass, caps, files, closed, printable, delivered: deliveredGate, boundary: boundaryItem },
    probes,
    scores: {
      F: probes.length === 0 ? 0 : passed / probes.length,
      passed,
      probes: probes.length,
      missing: probes.reduce((n, p) => n + p.missing, 0),
      dimension: { count: mmErrors.length, median, worst: mmErrors.at(-1) ?? null },
      angle: { count: degErrors.length, worst: degErrors.length === 0 ? null : Math.max(...degErrors) },
      E: efficiency(wallMs / 60_000),
      V: null,
      judges: [],
      // Rules section 7: a run that failed the gate scores 0, whatever V comes to. A passing run waits for V.
      score: gatePass ? null : 0,
    },
    renders: [],
    scorer: answer.versions,
  }
}

/** The record of a slot whose third attempt also failed on infrastructure: a failure that scores 0 (rules section 4). */
export function infrastructureLimit(prompt: Prompt, ctx: ScoreContext): BakeoffRecord {
  const last = ctx.attempts.at(-1)
  const skipped = { pass: false, detail: 'no scored attempt' }
  return {
    schema: 1,
    batch: ctx.batch,
    engine: ctx.engine,
    prompt: prompt.id,
    category: prompt.category,
    run: ctx.run,
    settings: { appCommit: ctx.appCommit, model: { provider: 'anthropic', modelId: 'claude-opus-5-5' }, thinking: 'high', helper: null, printer: { ...PRINTER }, bambuStudio: ctx.bambuStudio, python: [], blender: ctx.blender, blenderMcp: ctx.blenderMcp },
    attempts: ctx.attempts,
    outcome: { ended: 'infrastructure_limit', error: last?.cause ?? null, firstMessageAt: last?.startedAt ?? 0, endedAt: last?.endedAt ?? 0, wallMinutes: 0, turns: 0, continuations: 0, modelCalls: 0, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }, usageFields: [], costUsd: 0, toolCalls: {} },
    artifacts: { dir: last?.dir ?? '', project: null, stl: Object.fromEntries(prompt.parts.map((name) => [name, null])), print: null, transcript: null },
    gate: { pass: false, caps: skipped, files: skipped, closed: skipped, printable: skipped, delivered: skipped, boundary: skipped },
    probes: [],
    scores: { F: 0, passed: 0, probes: Object.values(prompt.probes).reduce((n, specs) => n + specs.length, 0), missing: 0, dimension: { count: 0, median: null, worst: null }, angle: { count: 0, worst: null }, E: 0, V: null, judges: [], score: 0 },
    renders: [],
    scorer: {},
  }
}
