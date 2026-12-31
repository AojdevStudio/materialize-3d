/**
 * Each project's own Blender, and the rust-blender-mcp server bound to it.
 *
 * The adapter starts a headless Blender for the project and loads the bridge into it itself, as the pinned extension
 * does not serve in background mode. It then starts the server with `--pid`, so the server talks to that Blender and
 * never to another one the person has open. Each runs in a process group of its own, which the adapter ends when the
 * chat closes or the sidecar exits. A sidecar killed outright ends nothing itself: a watch in each group ends the
 * group within a second, mid-render too (see `owned.ts`).
 *
 * A scene that outlived a crash is never trusted: when either process dies, both are ended, and the next call starts
 * a fresh pair and rebuilds the scene with the project's `build/scene.py`. The model's `rebuild` takes the same path on
 * purpose: it ends the running pair and starts one that rebuilds from the saved files, so the scene it checks is the
 * one a crash would leave.
 *
 * The lifecycle is modelled in `flow/BlenderSession.tla`.
 */
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ExecutionError } from '@earendil-works/pi-durable/env'
import { versionsJail } from '../agent'
import { KEPT_ENV, META_DIR } from '../protocol'
import type { BlenderMcp } from './install'
import { type Called, McpClient, ServerGone, type ServerToolInfo } from './mcp'
import { type Owned, spawnWatched } from './owned'
import { outsideProject } from './paths'

/** What runs the Blender engine on this machine. */
export interface BlenderInstall extends BlenderMcp {
  /** The Blender executable. */
  blender: string
  /** Blender's own user folder for the engine, apart from the person's Blender config. */
  userResources: string
}

/** The script that rebuilds a project's scene from its `params.json`, relative to the project folder. */
export const SCENE_SCRIPT = 'build/scene.py'
export const PARAMS_FILE = 'params.json'

/** How long a new Blender may take to load its bridge before the start counts as failed. */
const START_MS = 90_000

/** The sidecar's own values of `KEPT_ENV`, for the processes the engine starts. */
function keptEnv(): Record<string, string> {
  const vars: Record<string, string> = {}
  for (const name of KEPT_ENV) {
    const value = process.env[name]
    if (value !== undefined) vars[name] = value
  }
  return vars
}

/** The Python a new Blender runs: an empty scene, then the bridge, served until its last client is gone. */
const bridgeStart = (bridgeDir: string) =>
  [
    'import sys, bpy',
    'bpy.ops.wm.read_factory_settings(use_empty=True)',
    `sys.path.insert(0, ${JSON.stringify(bridgeDir)})`,
    'import bmcp_bridge',
    'bmcp_bridge.serve_forever()',
  ].join('\n')

/** A Blender, the server bound to it, and the private folder both use as home and temp. */
interface Pair {
  blender: Owned
  server: McpClient
  dir: string
}

const alive = (pair: Pair) => pair.blender.running && pair.server.alive

/** Ends both processes of a pair, waits until both are gone, and removes their private folder. */
async function end(pair: Pair) {
  pair.server.server.stop()
  pair.blender.stop()
  await Promise.all([pair.server.server.exited, pair.blender.exited])
  rmSync(pair.dir, { recursive: true, force: true })
}

/** Each private folder's name holds the pid of the sidecar it belongs to, so a sweep can tell one a killed sidecar left. */
const PRIVATE_PREFIX = 'm3d-blender-'

/**
 * A new private folder for a pair, readable by this user only, as the home and temp folder of its Blender and server.
 * The server's copy of the bridge, which background renders load, is made afresh from the checked one in it, and the
 * scene copies a background render writes stay in it.
 */
function privateFolder(): string {
  const dir = mkdtempSync(join(tmpdir(), `${PRIVATE_PREFIX}${process.pid}-`))
  mkdirSync(join(dir, 'home'))
  mkdirSync(join(dir, 'tmp'))
  return dir
}

/** Whether a process with this pid runs. One of another user's counts, as it cannot be signalled to tell. */
function runs(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH'
  }
}

/**
 * Removes the private folders of sidecars that are gone, which only a sidecar killed outright leaves. A folder whose
 * sidecar still runs is never touched, so another running sidecar's sessions keep theirs.
 */
export function sweepPrivateFolders() {
  const uid = process.getuid?.()
  for (const name of readdirSync(tmpdir())) {
    const pid = Number(new RegExp(`^${PRIVATE_PREFIX}(\\d+)-`).exec(name)?.[1])
    if (!Number.isInteger(pid) || pid === process.pid || runs(pid)) continue
    const dir = join(tmpdir(), name)
    try {
      if (statSync(dir).uid === uid) rmSync(dir, { recursive: true, force: true })
    } catch (error) {
      // Another sidecar's sweep removed it first.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
}

/**
 * Starts a headless Blender with the bridge, and a server bound to it, both ready for calls, with `dir` as their private
 * folder. `own` gets each process the moment it starts, so a close can end a start still under way.
 */
async function startPair(install: BlenderInstall, project: string, dir: string, own: (process: Owned) => void): Promise<Pair> {
  // The project folder rule holds for the sidecar's own files in it too, as a linked `.m3d` could lead anywhere.
  for (const name of [META_DIR, join(META_DIR, 'blender.log')]) {
    const reason = outsideProject(name, project)
    if (reason !== null) throw new Error(`${name}: ${reason}`)
  }
  mkdirSync(install.userResources, { recursive: true })
  mkdirSync(join(project, META_DIR), { recursive: true })
  const env = { ...keptEnv(), HOME: join(dir, 'home'), TMPDIR: join(dir, 'tmp'), BLENDER_USER_RESOURCES: install.userResources }
  const log = openSync(join(project, META_DIR, 'blender.log'), 'a')
  // The code the model runs in Blender, and in the workers the server starts, cannot change the saved versions.
  const jail = versionsJail(project)
  const blender = spawnWatched([...jail, install.blender, '--background', '--factory-startup', '--python-exit-code', '1', '--python-expr', bridgeStart(install.bridgeDir)], {
    cwd: project,
    env,
    stdio: ['ignore', log, log],
  })
  closeSync(log)
  own(blender)
  let server: McpClient | undefined
  try {
    const pid = blender.child.pid
    if (pid === undefined) throw new Error(`Blender could not start: ${install.blender}`)
    // `--blender` is for the workers a background render starts, which find the bridge beside the server.
    server = (await McpClient.start([...jail, install.server, '--exec', 'guarded', '--pid', String(pid), '--blender', install.blender, 'serve'], { cwd: project, env, own })).client
    // The server finds the bridge once Blender has loaded it. The first call that reaches it is also the client the
    // bridge waits for, as it quits a Blender no client reached within a minute.
    const deadline = Date.now() + START_MS
    for (;;) {
      if (!blender.running) throw new Error(`Blender exited while it started: see ${join(META_DIR, 'blender.log')} in the project`)
      if (!(await server.call('scene', { limit: 1 }, Math.max(1, deadline - Date.now()))).isError) return { blender, server, dir }
      if (Date.now() > deadline) throw new Error(`Blender did not load its bridge within ${START_MS / 1000} s`)
      await Bun.sleep(100)
    }
  } catch (error) {
    blender.stop()
    await Promise.all([blender.exited, server?.close()])
    rmSync(dir, { recursive: true, force: true })
    throw error
  }
}

const failed = (text: string): Called => ({ content: [{ type: 'text', text }], isError: true })
const stopped = () => new ExecutionError('aborted', 'the turn was stopped')
/** Whether a turn's stop has come. A function, as the flag changes while a call waits. */
const stopCame = (signal: AbortSignal | undefined) => signal?.aborted === true
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))
const CLOSED = "This project's Blender was closed with its chat."

/** Why a new Blender was started: the project's first call, one after a Blender stopped, or the model's `rebuild`. */
export type Fresh = 'first' | 'crashed' | 'asked'

/**
 * How the rebuild script went in a new Blender: it ran, there is none, or it was skipped as it failed in the last one.
 * Only a script that ran rebuilt the scene, though the others are no failure of the call.
 */
type Rebuilt = { ok: true; script: 'ran' | 'missing' | 'skipped'; note: string } | { ok: false; text: string }

/** One project's Blender session. Calls run one at a time, in the order they came. */
export class BlenderSession {
  private pair: Pair | undefined
  /** Every process of the session that runs or is starting, for a close to end at once. */
  private readonly live = new Set<Owned>()
  /** The private folders of the session's pairs, from the moment each is made, for an exit to remove. */
  private readonly folders = new Set<string>()
  private queue: Promise<unknown> = Promise.resolve()
  private crashed = false
  /** The rebuild script failed in the last Blender, so the next one starts empty without it. */
  private scriptFailed = false
  private closed = false
  /** The stop of the call that runs now, if it has one. */
  private current: AbortSignal | undefined

  constructor(
    private readonly install: BlenderInstall,
    readonly project: string,
  ) {}

  /** The pids of the Blender and the server running now, for a check that they end. */
  get pids(): { blender: number; server: number } | undefined {
    const blender = this.pair?.blender.child.pid
    const server = this.pair?.server.server.child.pid
    return blender === undefined || server === undefined ? undefined : { blender, server }
  }

  /**
   * Runs one call, starting Blender first when none runs for the project. A note says when the scene was rebuilt. A
   * call whose turn stops before it runs never runs. One that is running ends the session's Blender, as the bridge
   * cannot cut an operation off, so the next call starts afresh and rebuilds the scene. Either way the call throws
   * the stop, as a stopped `run` command does.
   */
  call(tool: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<Called> {
    return this.enqueue(() => this.callNow(tool, args), signal)
  }

  /**
   * Ends the project's Blender and starts a new one that rebuilds the scene from the saved `build/scene.py` and
   * `params.json`, as after a crash, so the scene the model checks is the one a crash rebuild makes. It runs the script
   * even when it failed in the last Blender. A stop works as it does for a call.
   */
  rebuild(signal?: AbortSignal): Promise<Called> {
    return this.enqueue(() => this.rebuildNow(), signal)
  }

  private enqueue(work: () => Promise<Called>, signal: AbortSignal | undefined): Promise<Called> {
    const next = this.queue.then(() => this.stoppable(work, signal))
    this.queue = next.catch(() => {})
    return next
  }

  private async stoppable(work: () => Promise<Called>, signal: AbortSignal | undefined): Promise<Called> {
    if (stopCame(signal)) throw stopped()
    const stop = () => {
      for (const process of this.live) process.stop()
    }
    // While the call runs, a stop ends what runs now, and `own` ends what starts after it, at whatever wait the call is.
    this.current = signal
    signal?.addEventListener('abort', stop, { once: true })
    try {
      try {
        const result = await work()
        if (!stopCame(signal)) return result
      } catch (error) {
        if (!stopCame(signal)) throw error
      }
      // Whether the work returned or threw, a stopped call leaves no Blender of its own: one it rebuilt and published
      // before it saw the stop is signalled already, and is ended here as well.
      if (this.pair !== undefined) await this.drop(this.pair)
      this.crashed = true
      throw stopped()
    } finally {
      signal?.removeEventListener('abort', stop)
      this.current = undefined
    }
  }

  /**
   * Ends the project's Blender and server at once, a call, a start, or a rebuild still under way included, and waits
   * until they are gone and every call has settled. A session never starts Blender again once closing.
   */
  async close() {
    this.endNow()
    await this.queue
    await Promise.all([...this.live].map((process) => process.exited))
    if (this.pair !== undefined) await this.drop(this.pair)
  }

  /**
   * Ends every process of the session at once, for a sidecar on its way out, and removes the running pair's private
   * folder. The processes die on their own signals, so nothing is awaited.
   */
  endNow() {
    this.closed = true
    for (const process of this.live) process.stop()
    for (const dir of this.folders) rmSync(dir, { recursive: true, force: true })
  }

  private own(process: Owned) {
    this.live.add(process)
    void process.exited.then(() => this.live.delete(process))
    if (this.closed || stopCame(this.current)) process.stop()
  }

  /** Ends a pair and forgets its private folder, which `end` removed. */
  private async finish(pair: Pair) {
    await end(pair)
    this.folders.delete(pair.dir)
  }

  private async drop(pair: Pair) {
    await this.finish(pair)
    if (this.pair === pair) this.pair = undefined
  }

  private async callNow(tool: string, args: Record<string, unknown>): Promise<Called> {
    if (this.closed) return failed(CLOSED)
    if (this.pair !== undefined && !alive(this.pair)) {
      await this.drop(this.pair)
      this.crashed = true
      if (this.closed) return failed(CLOSED)
    }
    let note: string | null = null
    let pair = this.pair
    if (pair === undefined) {
      const fresh = this.crashed ? 'crashed' : 'first'
      const started = await this.start(fresh)
      if (!started.ok) return started.failed
      pair = started.pair
      // A project's first Blender, with no script to run, is no news to the model.
      note = fresh === 'first' && started.script === 'missing' ? null : started.note
    }
    // A stop that came while the call waited keeps the tool from running, and so does a close.
    if (stopCame(this.current)) throw stopped()
    if (this.closed) return failed(CLOSED)
    let result: Called
    try {
      result = await pair.server.call(tool, args)
    } catch (error) {
      if (!(error instanceof ServerGone)) throw error
      // Blender or its server died during the call, or the chat closed. Both are ended, and a next call starts afresh.
      await this.drop(pair)
      this.crashed = true
      if (this.closed) return failed(CLOSED)
      return failed(`Blender stopped during this call, so it has no result. The next Blender call starts a new Blender and rebuilds the scene from ${SCENE_SCRIPT}.`)
    }
    return note === null ? result : { ...result, content: [{ type: 'text', text: note }, ...result.content] }
  }

  private async rebuildNow(): Promise<Called> {
    if (this.closed) return failed(CLOSED)
    if (this.pair !== undefined) await this.drop(this.pair)
    const started = await this.start('asked')
    if (!started.ok) return started.failed
    return { content: [{ type: 'text', text: started.note }], isError: started.script !== 'ran' }
  }

  /**
   * Starts a new Blender and rebuilds its scene. The pair is the session's only once its scene is rebuilt, so a start or
   * a rebuild that fails leaves none.
   */
  private async start(fresh: Fresh): Promise<(Extract<Rebuilt, { ok: true }> & { pair: Pair }) | { ok: false; failed: Called }> {
    // A close can come while the caller waits, as `rebuild` does for the old pair to end, and nothing starts after it.
    if (this.closed) return { ok: false, failed: failed(CLOSED) }
    let pair: Pair
    const dir = privateFolder()
    this.folders.add(dir)
    try {
      pair = await startPair(this.install, this.project, dir, (process) => this.own(process))
    } catch (error) {
      rmSync(dir, { recursive: true, force: true })
      this.folders.delete(dir)
      return { ok: false, failed: failed(this.closed ? CLOSED : `Blender could not start: ${messageOf(error)}`) }
    }
    let rebuilt: Rebuilt
    try {
      rebuilt = await this.rebuildScene(pair, fresh)
    } catch (error) {
      await this.finish(pair)
      return { ok: false, failed: failed(this.closed ? CLOSED : `Blender started, but the scene could not be rebuilt, so the next call starts again: ${messageOf(error)}`) }
    }
    if (this.closed) {
      await this.finish(pair)
      return { ok: false, failed: failed(CLOSED) }
    }
    if (!rebuilt.ok) {
      // What a failed script did is not trusted either: its Blender goes. After a script error the next call gets an
      // empty one, while a refused read ran nothing, so the next call tries the files again.
      await this.finish(pair)
      this.crashed = false
      return { ok: false, failed: failed(rebuilt.text) }
    }
    this.pair = pair
    this.crashed = false
    return { ...rebuilt, pair }
  }

  /**
   * Runs the project's rebuild script in a new Blender, with its params, and says what happened. Guarded Python
   * cannot open files, so the params go in as `PARAMS`, parsed from `params.json`, or None when there is none. The
   * script runs once per Blender that needs it. After it fails, the next Blender starts empty without it, until the
   * model calls `rebuild` or a later crash runs it again. A file refused by the project folder rule runs nothing, so
   * it sets no failure.
   */
  private async rebuildScene(pair: Pair, fresh: Fresh): Promise<Rebuilt> {
    // An asked rebuild runs the script whatever the last Blender did with it. The failure is settled only once the script
    // answers or is gone, so a retry that could not start, read its files, or finish keeps it for the next call.
    if (this.scriptFailed && fresh !== 'asked') {
      this.scriptFailed = false
      return { ok: true, script: 'skipped', note: `A new Blender was started with an empty scene. ${SCENE_SCRIPT} failed in the last one, so it was not run again.` }
    }
    const script = join(this.project, SCENE_SCRIPT)
    const params = join(this.project, PARAMS_FILE)
    const lead = { first: 'A new Blender was started for this project.', crashed: 'Blender stopped, so a new Blender was started.', asked: 'A new Blender was started for the rebuild.' }[fresh]
    for (const name of [SCENE_SCRIPT, PARAMS_FILE]) {
      const reason = outsideProject(name, this.project)
      if (reason !== null) return { ok: false, text: `${lead} The scene is empty: ${name} was not read, as ${reason}.` }
    }
    if (!existsSync(script)) {
      this.scriptFailed = false
      return { ok: true, script: 'missing', note: `${lead} The scene is empty and must be rebuilt: ${SCENE_SCRIPT} does not exist.` }
    }
    const hasParams = existsSync(params)
    let paramsLine = 'PARAMS = None'
    if (hasParams) {
      // The params are checked here, so a broken params.json never reaches the script's exec, where its error would
      // count as the script's own. Anything JSON.parse takes, Python's json.loads takes too, so the text goes in as is.
      const text = readFileSync(params, 'utf8')
      try {
        JSON.parse(text)
      } catch (error) {
        return { ok: false, text: `${lead} The scene is empty: ${PARAMS_FILE} is not valid JSON (${messageOf(error)}), so ${SCENE_SCRIPT} did not run.` }
      }
      paramsLine = `PARAMS = json.loads(${JSON.stringify(text)})`
    }
    const code = ['import json', paramsLine, readFileSync(script, 'utf8')].join('\n')
    const ran = await pair.server.call('exec', { code, label: `rebuild from ${SCENE_SCRIPT}` })
    // The script answered, and only its own error makes the next Blender skip it.
    this.scriptFailed = ran.isError
    const from = hasParams ? `from ${PARAMS_FILE}` : `with PARAMS = None, as there is no ${PARAMS_FILE}`
    if (!ran.isError) return { ok: true, script: 'ran', note: `${lead} The scene was rebuilt with ${SCENE_SCRIPT} ${from}.` }
    const output = ran.content.flatMap((item) => (item.type === 'text' ? [item.text] : [])).join('\n')
    const failedHow = fresh === 'asked' ? 'failed, and the scene is empty' : 'failed, so this call did not run, and the scene is empty'
    return {
      ok: false,
      text: `${lead} Rebuilding the scene with ${SCENE_SCRIPT} ${failedHow}. The next Blender call starts a new Blender with an empty scene and does not run ${SCENE_SCRIPT} again on its own.\n${output}`,
    }
  }
}

/** The Blender sessions of every project, made on first use. */
export class BlenderSessions {
  private readonly sessions = new Map<string, BlenderSession>()
  private readonly onExit = () => {
    for (const session of this.sessions.values()) session.endNow()
  }

  constructor(
    private readonly install: BlenderInstall,
    readonly tools: readonly ServerToolInfo[],
    readonly instructions: string,
  ) {
    process.once('exit', this.onExit)
  }

  /**
   * Lists the pinned server's tools once, from a server bound to no Blender, and makes the sessions that run them. The
   * private folders killed sidecars left are removed first.
   */
  static async open(install: BlenderInstall): Promise<BlenderSessions> {
    sweepPrivateFolders()
    // A pid no process has: the server lists its tools without looking for a Blender.
    const { client, instructions } = await McpClient.start([install.server, '--exec', 'guarded', '--pid', '0', 'serve'], { cwd: process.cwd(), env: keptEnv() })
    try {
      return new BlenderSessions(install, await client.tools(), instructions)
    } finally {
      await client.close()
    }
  }

  of(project: string): BlenderSession {
    let session = this.sessions.get(project)
    if (session === undefined) {
      session = new BlenderSession(this.install, project)
      this.sessions.set(project, session)
    }
    return session
  }

  /**
   * Ends a project's Blender, when its chat closes. The closing session stays the project's until its processes are
   * gone, so a call that comes meanwhile is refused instead of starting a second Blender on the same files.
   */
  async close(project: string) {
    const session = this.sessions.get(project)
    if (session === undefined) return
    await session.close()
    if (this.sessions.get(project) === session) this.sessions.delete(project)
  }

  /** Ends every project's Blender. */
  async closeAll() {
    process.off('exit', this.onExit)
    await Promise.all([...this.sessions.keys()].map((project) => this.close(project)))
  }
}
