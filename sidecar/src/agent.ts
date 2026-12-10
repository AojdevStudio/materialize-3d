/**
 * The agent's own tools, and nothing of the person's agent setup. The file tools work in the project folder only.
 *
 * Tools that act outside the store (`run`, `slice`) are replay-safe and keep a receipt per operation, under a stable
 * operation id (the tool call's id). The action writes its receipt file the moment it ends, and the call records it in
 * Pi before it returns, so a rerun after a crash hands back the result instead of acting again. A crash between the
 * end of an action and its receipt file still repeats that one action, because no checkpoint can make an outside
 * action run exactly once. `run` passes the id on as `M3D_OPERATION_ID`, for a script that wants to check for itself.
 */
import { createHash } from 'node:crypto'
import { closeSync, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readlinkSync, readSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'
import type { Context, JsonValue } from '@earendil-works/chord'
import {
  AssistantEntry,
  configure,
  defineExtension,
  defineTool,
  type ToolExecutionApi,
  type ToolRegistration,
} from '@earendil-works/pi-durable'
import { err, FileError, type Result } from '@earendil-works/pi-durable/env'
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node'
import { createEditTool, createReadTool, createWriteTool } from '@earendil-works/pi-durable/tools'
import { arr, int, obj, opt, str } from '@earendil-works/pi-schema'
import type { Host } from './host'
import { modelName } from './offered'
import { type Engine, type Handoff, HELPER, KEPT_ENV, META_DIR, type ModelChoice, type Need, type Plate, type Printer, RUN_PROGRAM, type Toolchain } from './protocol'
import { atLeast, bundledMcp, findBlender } from './blender/found'
import { BLENDER_MCP_VERSION, MIN_BLENDER } from './blender/pins'
import { isLoginFailure, isRetired } from './inference'
import { textOf } from './transcript'
import workflow from './workflow.md' with { type: 'text' }

/** The instructions every turn runs with, and the version a turn records. */
export const WORKFLOW = workflow
export const WORKFLOW_VERSION = createHash('sha256').update(workflow).digest('hex').slice(0, 12)

/** How much of a command's output the model gets back: the end, where errors are. */
const OUTPUT_TAIL = 20_000

/**
 * The environment a command the agent runs gets: the sidecar's own values of `KEPT_ENV`, and nothing else, but for
 * ~/.local/bin at the end of PATH. uv's installer puts uv there and adds it to the shell's startup files, which the
 * PATH the app read at its start comes from, so a uv installed while the app runs is found without a restart.
 */
function commandEnv(): Record<string, string> {
  const vars: Record<string, string> = {}
  for (const name of KEPT_ENV) {
    const value = process.env[name]
    if (value !== undefined) vars[name] = value
  }
  if (vars.HOME !== undefined) {
    const local = join(vars.HOME, '.local', 'bin')
    const path = vars.PATH === undefined ? [] : vars.PATH.split(':')
    if (!path.includes(local)) vars.PATH = [...path, local].join(':')
  }
  return vars
}

/** How long one toolchain check may run. A check still running then, as one stuck on a lock, counts as failed. */
const CHECK_MS = 5_000

/**
 * What `command` prints when it exits 0 within `CHECK_MS`, or null. It prints to a file, not a pipe, because a process
 * it leaves behind would hold a pipe open past its exit.
 */
async function outputOf(command: string[]): Promise<string | null> {
  const output = join(tmpdir(), `m3d-check-${crypto.randomUUID()}`)
  try {
    const child = Bun.spawn(command, { env: commandEnv(), stdout: Bun.file(output), stderr: 'ignore', timeout: CHECK_MS })
    return (await child.exited) === 0 ? readFileSync(output, 'utf8').trim() : null
  } catch {
    return null
  } finally {
    rmSync(output, { force: true })
  }
}

const versionIn = (line: string) => line.split(/\s+/)[1] ?? line

/**
 * The tools the `run` tool needs in this sidecar's environment: uv, which runs every build and check script, and a
 * Python that uv can run them with. A Python uv would have to download first counts as missing, as a turn could not
 * count on the network for it.
 */
export async function toolchain(): Promise<Toolchain> {
  const uv = await outputOf(['uv', '--version'])
  if (uv === null) return { uv: null }
  const python = await outputOf(['uv', 'python', 'find'])
  const version = python === null ? null : await outputOf([python, '--version'])
  return { uv: versionIn(uv), python: version === null ? null : versionIn(version) }
}

/**
 * What a chat on `engine` lacks, and the one thing that gives each. Every engine runs the `run` tool. The Blender engine
 * also needs a Blender it can start, the app's own pinned server and bridge in `blender.folder`, the folder they ship
 * in, and that server to have listed its tools when the sidecar started (`blender.listed`), which is what gives a chat
 * the engine's tools. It never installs an add-on into the person's Blender: the adapter loads the bridge into a
 * Blender it starts.
 */
export async function toolchainNeeds(engine: Engine, blender: { folder: string; listed: boolean }): Promise<Need[]> {
  const [run, own] = await Promise.all([runNeeds(), engineNeeds(engine, blender)])
  return [...run, ...own]
}

/** What `engine` needs beyond the `run` tool, which a send on it checks before it takes the message. */
export async function engineNeeds(engine: Engine, blender: { folder: string; listed: boolean }): Promise<Need[]> {
  return engine === 'blender' ? blenderNeeds(blender) : []
}

/** What the `run` tool lacks. */
async function runNeeds(): Promise<Need[]> {
  const found = await toolchain()
  if (found.uv === null) {
    return [{ kind: 'uv', fix: 'Install uv, the tool the agent runs its build scripts with (docs.astral.sh/uv), then check again.' }]
  }
  if (found.python === null) {
    return [{ kind: 'python', fix: 'Install a Python for uv: run "uv python install" in Terminal, then check again.' }]
  }
  return []
}

/** What the Blender engine lacks: Blender itself, or the app's server or bridge. */
async function blenderNeeds({ folder, listed }: { folder: string; listed: boolean }): Promise<Need[]> {
  const path = findBlender()
  const version = path === null ? null : await outputOf([path, '--version'])
  const found = version === null ? null : versionIn(version)
  const install = `Install Blender ${MIN_BLENDER} or newer from blender.org, then check again.`
  const needs: Need[] = []
  if (found === null) needs.push({ kind: 'blender', fix: `Blender not found. ${install}` })
  else if (!atLeast(found, MIN_BLENDER)) needs.push({ kind: 'blender', fix: `Blender ${found} is too old. ${install}` })
  const { server, bridge } = await bundledMcp(folder)
  const reinstall = 'Install Materialize 3D again, then check again.'
  if (server === null) needs.push({ kind: 'blender-server', fix: `The app's Blender server (rust-blender-mcp ${BLENDER_MCP_VERSION}) is missing or changed. ${reinstall}` })
  if (bridge === null) needs.push({ kind: 'blender-bridge', fix: `The app's Blender bridge (rust-blender-mcp ${BLENDER_MCP_VERSION}) is missing or changed. ${reinstall}` })
  else if (server !== null && !listed) needs.push({ kind: 'blender-server', fix: "The app's Blender server did not start. Quit Materialize 3D and open it again." })
  return needs
}

/**
 * Runs a command under a watch on the sidecar. Pi starts each command in a process group of its own, so it can end the
 * whole tree on a timeout or a stop, but a sidecar killed outright ends nothing. The watch ends the group, command and
 * all, within a second of the sidecar's end. The command writes its output to its log, never to the sidecar's pipe, so
 * a sidecar's end cannot cut it off, and one that ends first leaves its exit code beside the log. So a command a crash
 * cut off either finished, and a resumed turn takes its exit code and output, or was ended.
 */
const GUARD = [
  'sidecar=$1; log=$2; exited=$3; shift 3',
  '(while kill -0 "$sidecar" 2>/dev/null; do sleep 1; done; kill -KILL 0) </dev/null >/dev/null 2>&1 &',
  'watch=$!',
  '"$@" >"$log" 2>&1',
  'status=$?',
  'kill "$watch" 2>/dev/null; wait "$watch" 2>/dev/null',
  `printf '%d' "$status" > "$exited.new" && mv -f "$exited.new" "$exited"`,
  'exit "$status"',
].join('\n')

/** How often a running command's log is read for its new output. */
const LOG_POLL_MS = 200

/** The bytes of a file from `from` to its end, at most the last `OUTPUT_TAIL` of them, read without the rest. */
function readEnd(path: string, from: number): { bytes: Uint8Array; start: number; end: number } {
  const fd = openSync(path, 'r')
  try {
    const end = fstatSync(fd).size
    const start = Math.max(from, end - OUTPUT_TAIL)
    const bytes = new Uint8Array(Math.max(0, end - start))
    let read = 0
    while (read < bytes.length) {
      const got = readSync(fd, bytes, read, bytes.length - read, start + read)
      if (got === 0) break
      read += got
    }
    return { bytes: bytes.subarray(0, read), start, end: start + read }
  } finally {
    closeSync(fd)
  }
}

/** The end of a command's log, where errors are. */
export function tailOf(log: string): string {
  return existsSync(log) ? new TextDecoder().decode(readEnd(log, 0).bytes) : ''
}

/**
 * A command's log as it grows. Each call gives what was added since the last, read from where that one stopped. A
 * burst longer than the model ever sees is skipped to its newest `OUTPUT_TAIL` bytes.
 */
export function logFollower(log: string): () => string {
  let shown = 0
  let decoder = new TextDecoder()
  return () => {
    if (!existsSync(log)) return ''
    const { bytes, start, end } = readEnd(log, shown)
    // A skip starts mid-stream, so a character cut there is not joined to the one before.
    if (start > shown) decoder = new TextDecoder()
    shown = end
    return decoder.decode(bytes, { stream: true })
  }
}

/** Longer than the watch takes to end a command after its sidecar ends. */
const GUARD_GRACE_MS = 2000

/** How many symbolic links a path may pass through before it is refused, as the system refuses a loop. */
const MAX_LINKS = 40

/**
 * Where `path` really leads. Every symbolic link on the way is followed, a link whose target does not exist yet
 * included, so a path that leads out of the project through one is seen to. A part that does not exist yet is
 * where its folder really is.
 */
function realPath(path: string, links = 0): string {
  if (links > MAX_LINKS) throw new Error(`${path} passes through too many links`)
  try {
    // The system's own answer: the JS version drops `..` before it follows the links ahead of it.
    return realpathSync.native(path)
  } catch {
    let link = false
    try {
      link = lstatSync(path).isSymbolicLink()
    } catch {
      // Nothing is at this path yet.
    }
    if (link) {
      // The target stays as written: `..` in it climbs from where the links before it lead, as the system climbs.
      const target = readlinkSync(path)
      return realPath(isAbsolute(target) ? target : `${dirname(path)}/${target}`, links + 1)
    }
    const up = dirname(path)
    return up === path ? path : join(realPath(up, links), basename(path))
  }
}

/** Whether a path relative to a folder leads out of it. A name that only starts with two dots, `..notes`, stays in. */
export const leaves = (rel: string) => rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)

/** A tool ran in a conversation that has no project folder to work in. */
export class NoProjectFolder extends Error {
  constructor() {
    super('this conversation has no project folder')
  }
}

/** One project's files and processes. A path that leads out of the project folder is refused, for every file tool. */
export class ProjectEnv extends NodeExecutionEnv {
  override async absolutePath(path: string, context: Context): Promise<Result<string, FileError>> {
    const resolved = await super.absolutePath(path, context)
    if (!resolved.ok) return resolved
    let real: string
    try {
      real = realPath(resolved.value)
    } catch (error) {
      return err(new FileError('permission_denied', error instanceof Error ? error.message : String(error), path))
    }
    const inside = relative(realpathSync.native(this.cwd), real)
    if (leaves(inside)) {
      return err(new FileError('permission_denied', `${path} is outside the project folder`, path))
    }
    return resolved
  }
}

/** Pi's record of one operation's result, kept by its tool call. */
export interface Memo<T> {
  get(): Promise<T | undefined>
  set(value: T): Promise<T>
}

/**
 * The result of one outside action, done once per operation: the result Pi kept, else the receipt file the action
 * left when it ended, else the action itself, whose receipt file is written the moment it ends.
 */
export async function once<T extends JsonValue>(memo: Memo<T>, receipt: string, act: () => Promise<T>): Promise<T> {
  const kept = await memo.get()
  if (kept !== undefined) return kept
  if (existsSync(receipt)) return memo.set(JSON.parse(readFileSync(receipt, 'utf8')) as T)
  const result = await act()
  mkdirSync(dirname(receipt), { recursive: true })
  writeFileSync(`${receipt}.new`, JSON.stringify(result))
  renameSync(`${receipt}.new`, receipt)
  return memo.set(result)
}

const text = (value: string) => [{ type: 'text' as const, text: value }]

export interface AgentHost {
  host: Host
  projectOf(conversation: number): Promise<string>
  /**
   * Resolves once the person is signed in to `provider`: at once when they are, after holding the turn with the fix
   * named on its chat when they are not. With `after`, only a login saved after that many saves will do, as the one
   * then saved was refused. The tool's `task` gives the update pass back while it waits. A stop ends the wait.
   */
  signedIn(conversation: number, task: string, provider: string, context: Context, after: number | undefined): Promise<void>
  loginSaves(provider: string): Promise<number>
  /** The printer chosen in the app, for a slice that starts now. */
  printer(): Promise<Printer>
  /** The helper model the turn of `conversation` froze when it was sent. */
  helperOf(conversation: number): Promise<ModelChoice>
  /** Records that a provider reported `model` removed while it ran as the helper of `conversation`'s turn. */
  retired(conversation: number, model: ModelChoice): Promise<void>
}

/**
 * A call's operation id: a hash of its durable task and its call id. The task tells apart calls a provider gave the
 * same id in different steps, and stays the same when a crash replays the call. The hash holds any character an id
 * the model made can hold, and no two calls share a receipt.
 */
export const operationId = (taskId: string, callId: string) => createHash('sha256').update(`${taskId}\0${callId}`).digest('hex').slice(0, 32)

/** A tool call's operation: its id, its receipt file in the project's hidden folder, and Pi's memo of it. */
function operation<T extends JsonValue>(api: ToolExecutionApi, context: Context) {
  const env = api.env
  // The helper's conversation is not a project, so the folder is the one its tools work in, which it shares.
  if (!(env instanceof ProjectEnv)) throw new NoProjectFolder()
  const id = operationId(String(api.taskId), api.callId)
  const memo: Memo<T> = { get: () => api.memo<T>('receipt', context), set: (value) => api.memo('receipt', value, context) }
  return { env, id, memo, receipt: join(env.cwd, META_DIR, 'ops', `${id}.json`) }
}

/** A chat's modeling engine, with the tools of the Blender engine when it is that one (`blenderTools`). */
export type EngineTools = { engine: Extract<Engine, 'manifold'> } | { engine: Extract<Engine, 'blender'>; tools: readonly ToolRegistration[] }

/**
 * The agent's tools, in the order the model is offered them. The manifold engine's are exactly the ones `ToolArgs`
 * names. The Blender engine offers those, then Blender's.
 */
export function agentTools(deps: AgentHost, engine: EngineTools & { engine: 'blender' }): readonly ToolRegistration[]
export function agentTools(deps: AgentHost, engine?: EngineTools & { engine: 'manifold' }): ReturnType<typeof manifoldTools>
export function agentTools(deps: AgentHost, engine: EngineTools = { engine: 'manifold' }): readonly ToolRegistration[] {
  const tools = manifoldTools(deps)
  return engine.engine === 'manifold' ? tools : [...tools, ...engine.tools]
}

/** The file tools, `run`, `slice`, and the helper, with the args `ToolArgs` names. */
function manifoldTools({ host, projectOf, signedIn, loginSaves, printer, helperOf, retired }: AgentHost) {
  const read = createReadTool()
  const write = { ...createWriteTool(), replay: 'safe' as const }
  const edit = createEditTool()

  const run = defineTool({
    name: 'run',
    description:
      'Run uv in the project folder, for the build and check scripts. Pass the arguments after `uv`, for example ' +
      '["run", "--with", "manifold3d", "--with", "numpy", "--with", "pillow", "python", "build/model.py"]. Returns the exit code and the end of the output.',
    parameters: obj({ args: arr(str(), { minItems: 1 }), timeoutSeconds: opt(int({ minimum: 1, maximum: 3600 })) }),
    replay: 'safe',
    execute: async ({ args, timeoutSeconds }, api, context) => {
      const op = operation<{ exitCode: number; output: string }>(api, context)
      const { env } = op
      const vars: Record<string, string> = { ...commandEnv(), M3D_OPERATION_ID: op.id }
      const log = `${op.receipt}.log`
      const exited = `${op.receipt}.exit`
      // A command a crash cut off may still be ending: wait until its watch has ended it or it left its exit code.
      if ((await api.memo<boolean>('started', context)) === true && !existsSync(op.receipt) && !existsSync(exited)) {
        await Bun.sleep(GUARD_GRACE_MS)
      }
      const receipt = await once(op.memo, op.receipt, async () => {
        if (existsSync(exited)) return { exitCode: Number(readFileSync(exited, 'utf8')), output: tailOf(log) }
        mkdirSync(dirname(op.receipt), { recursive: true })
        await api.memo('started', true, context)
        const added = logFollower(log)
        const show = () => {
          const text = added()
          if (text !== '') api.output(text)
        }
        const poll = setInterval(show, LOG_POLL_MS)
        const ran = await env
          .exec(['/bin/sh', '-c', GUARD, 'm3d-run', String(process.pid), log, exited, RUN_PROGRAM, ...args], { env: vars, inheritEnv: false, timeout: timeoutSeconds ?? 600 }, context)
          .finally(() => clearInterval(poll))
        show()
        // A quit or a stop cut the command off before it finished, so it has no result to keep. Pi takes the throw as
        // the step left unfinished, and a quit's step runs the command again after the restart.
        if (!ran.ok && ran.error.code === 'aborted') throw ran.error
        return ran.ok ? { exitCode: ran.value.exitCode, output: tailOf(log) } : { exitCode: -1, output: `${tailOf(log)}\n${ran.error.message}` }
      })
      return { output: text(`exit code ${receipt.exitCode}\n${receipt.output}`), isError: receipt.exitCode !== 0 }
    },
  })

  const slice = defineTool({
    name: 'slice',
    description:
      'Slice STL files in the project folder to one print-ready 3MF with the validated Bambu Studio, for the printer, ' +
      'nozzle, layer height, filament, and plate chosen in the app. The answer names them. Paths are relative to the ' +
      'project folder; the output ends in .3mf.',
    parameters: obj({ inputs: arr(str(), { minItems: 1 }), output: str() }),
    replay: 'safe',
    execute: async ({ inputs, output }, api, context) => {
      type Totals = { parts: number; printSeconds: number; filamentGrams: number }
      type ReceiptFromBeforePrinters = { ok: true; used?: never } & Totals
      type Sliced = ({ ok: true; used: { printer: Printer; plate: Plate } } & Totals) | ReceiptFromBeforePrinters | { ok: false; error: string }
      const op = operation<Sliced>(api, context)
      const project = await projectOf(api.conversationId)
      const sliced = await once<Sliced>(op.memo, op.receipt, async () => {
        // Rust runs each operation once, so a rerun after a crash asks for the printer the first request named.
        const startedWith = await api.memo('printer', await printer(), context)
        try {
          const { parts, printSeconds, filamentGrams, plate } = await host.request('slice', { operation: op.id, project, inputs, output, printer: startedWith })
          return { ok: true, parts, printSeconds, filamentGrams, used: { printer: startedWith, plate } }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      })
      if (!sliced.ok) return { output: text(`The slice failed: ${sliced.error}`), isError: true }
      const minutes = Math.round(sliced.printSeconds / 60)
      const wrote = `Wrote ${output}: ${sliced.parts} part(s), about ${minutes} min and ${sliced.filamentGrams.toFixed(1)} g of filament.`
      if (sliced.used === undefined) return { output: text(wrote) }
      const { machine, process, filament } = sliced.used.printer
      return { output: text(`${wrote} Sliced for ${machine}, ${process}, ${filament}, on the ${sliced.used.plate}.`) }
    },
  })

  const helper = defineTool({
    name: HELPER,
    description:
      'Hand a task to the helper model the person chose, which works in this project folder with the same file tools ' +
      'and `run`. The helper cannot see this chat, so say everything: what to do, the files to read, and the file to write.',
    parameters: obj({ task: str({ minLength: 1 }) }),
    replay: 'safe',
    execute: async ({ task }, api, context) => {
      // The model is kept with the call, so a rerun after a restart runs the helper the turn started with.
      const model = await api.memo('helper', await helperOf(api.conversationId), context)
      const startedMs = await api.memo('started', Date.now(), context)
      const name = modelName(model)
      // The helper's conversation is owned by this call, so a rerun finds the same one and the same request. It gets
      // the file tools and `run` only, so it cannot slice or hand the task on.
      const child = await api.commit(async (tx) => {
        const existing = (await tx.scanConversations({ ownerTaskId: api.taskId }, 1)).items[0]
        if (existing !== undefined) return existing.id
        const created = await tx.createConversation({ ownership: { kind: 'task', taskId: api.taskId } })
        await configure(tx, created.id, { model, tools: [read, write, edit, run] })
        return created.id
      }, context)
      await api.details({ handoff: { task: String(api.taskId), conversation: child, helper: model, startedMs } satisfies Handoff }, context)
      const conversation = await api.conversation(child, context)
      if (conversation === undefined) throw new Error("the helper's conversation is gone")
      const { provider } = model
      // The login save each request goes out with, kept with the request, so a rerun after a crash finds the same one.
      const savedWith = async (requestId: string) => api.memo<number>(`login:${requestId}`, await loginSaves(provider), context)
      // The helper runs on the person's sign-in to its provider. Without it the turn waits here, with the fix named, and goes on.
      await signedIn(api.conversationId, String(api.taskId), provider, context, undefined)
      const first = `helper:${api.taskId}`
      let saves = await savedWith(first)
      let submission = await conversation.submit({ type: 'input', content: task, requestId: first }, context)
      // Each continue has its own request id, so a rerun after a crash finds the same one instead of sending another.
      for (let resumed = 0; ; resumed++) {
        const settled = await submission.wait(context)
        if (settled.status === 'done' && settled.type !== 'write') {
          const { answer } = settled
          const entry = await api.commit((tx) => tx.entry(AssistantEntry, answer), context)
          return { output: text(textOf(entry?.model?.[0]?.content) || `${name} finished without a message.`) }
        }
        const detail = typeof settled.detail === 'string' ? settled.detail : ''
        const modelError = settled.reason === 'model_error'
        if (!modelError || !isLoginFailure(detail)) {
          if (modelError && isRetired(detail)) {
            await retired(api.conversationId, model)
            return { output: text(`${name}, the helper model, was retired by its provider.`), isError: true }
          }
          return { output: text(`Helper ${name} failed (${settled.reason}${detail === '' ? '' : `: ${detail}`}).`), isError: true }
        }
        // The sign-in was missing or refused, so the helper waits for a login saved after the one this request went
        // out with, which may have landed while it was out, then goes on from where it stopped. A rerun after a crash
        // takes a continue it already sent as it was, without waiting again.
        const requestId = `helper:${api.taskId}:continue:${resumed}`
        const sent = await api.commit((tx) => tx.submissionByRequest(child, requestId), context)
        if (sent === undefined) await signedIn(api.conversationId, String(api.taskId), provider, context, saves)
        saves = await savedWith(requestId)
        submission = await conversation.submit({ type: 'continue', requestId }, context)
      }
    },
  })

  return [read, write, edit, run, slice, helper] as const satisfies readonly ToolRegistration[]
}

/** The one extension the app installs. Nothing else is registered, so the agent has these tools and no others. */
export function agentExtension(tools: readonly ToolRegistration[]) {
  return defineExtension({ name: 'materialize', tools })
}
