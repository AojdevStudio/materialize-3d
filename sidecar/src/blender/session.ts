/**
 * Each project's own Blender, and the rust-blender-mcp server bound to it.
 *
 * The adapter starts a headless Blender for the project and loads the bridge into it itself, as the pinned extension
 * does not serve in background mode. It then starts the server with `--pid`, so the server talks to that Blender and
 * never to another one the person has open. Each runs in a process group of its own, which the adapter ends when the
 * chat closes or the sidecar exits. A sidecar killed outright ends nothing itself: a watch in Blender's group ends the
 * group within a second, mid-render too, and the server exits when its input closes.
 *
 * A scene that outlived a crash is never trusted: when either process dies, both are ended, and the next call starts
 * a fresh pair and rebuilds the scene with the project's `build/scene.py`.
 *
 * The lifecycle is modelled in `flow/BlenderSession.tla`.
 */
import { closeSync, existsSync, mkdirSync, openSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { KEPT_ENV, META_DIR } from '../protocol'
import type { BlenderMcp } from './install'
import { type Called, McpClient, ServerGone, type ServerToolInfo } from './mcp'
import { type Owned, spawnOwned } from './owned'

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

/**
 * Runs a command under a watch on the sidecar, in the command's own process group: the watch ends the group, command
 * and all, within a second of the sidecar's end. `exec` keeps the command's pid the group's, which `--pid` binds to.
 */
const WATCHED = [
  'sidecar=$1; shift',
  '(while kill -0 "$sidecar" 2>/dev/null; do sleep 1; done; kill -KILL 0) </dev/null >/dev/null 2>&1 &',
  'exec "$@"',
].join('\n')

/** The Python a new Blender runs: an empty scene, then the bridge, served until its last client is gone. */
const bridgeStart = (bridgeDir: string) =>
  [
    'import sys, bpy',
    'bpy.ops.wm.read_factory_settings(use_empty=True)',
    `sys.path.insert(0, ${JSON.stringify(bridgeDir)})`,
    'import bmcp_bridge',
    'bmcp_bridge.serve_forever()',
  ].join('\n')

/** A Blender and the server bound to it. */
interface Pair {
  blender: Owned
  server: McpClient
}

const alive = (pair: Pair) => pair.blender.running && pair.server.alive

/** Ends both processes of a pair and waits until both are gone. */
async function end(pair: Pair) {
  pair.server.server.stop()
  pair.blender.stop()
  await Promise.all([pair.server.server.exited, pair.blender.exited])
}

/** Starts a headless Blender with the bridge, and a server bound to it, both ready for calls. */
async function startPair(install: BlenderInstall, project: string): Promise<Pair> {
  const env = { ...keptEnv(), BLENDER_USER_RESOURCES: install.userResources }
  mkdirSync(install.userResources, { recursive: true })
  mkdirSync(join(project, META_DIR), { recursive: true })
  const log = openSync(join(project, META_DIR, 'blender.log'), 'a')
  const command = [install.blender, '--background', '--factory-startup', '--python-exit-code', '1', '--python-expr', bridgeStart(install.bridgeDir)]
  const blender = spawnOwned('/bin/sh', ['-c', WATCHED, 'm3d-blender', String(process.pid), ...command], { cwd: project, env, stdio: ['ignore', log, log] })
  closeSync(log)
  let server: McpClient | undefined
  try {
    const pid = blender.child.pid
    if (pid === undefined) throw new Error(`Blender could not start: ${install.blender}`)
    server = (await McpClient.start([install.server, '--exec', 'guarded', '--pid', String(pid), 'serve'], { cwd: project, env })).client
    // The server finds the bridge once Blender has loaded it. The first call that reaches it is also the client the
    // bridge waits for, as it quits a Blender no client reached within a minute.
    const deadline = Date.now() + START_MS
    for (;;) {
      if (!blender.running) throw new Error(`Blender exited while it started: see ${join(META_DIR, 'blender.log')} in the project`)
      if (!(await server.call('scene', { limit: 1 })).isError) return { blender, server }
      if (Date.now() > deadline) throw new Error(`Blender did not load its bridge within ${START_MS / 1000} s`)
      await Bun.sleep(100)
    }
  } catch (error) {
    blender.stop()
    await Promise.all([blender.exited, server?.close()])
    throw error
  }
}

const failed = (text: string): Called => ({ content: [{ type: 'text', text }], isError: true })
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** Why a new Blender was started: the project's first call, or one after a Blender stopped. */
export type Fresh = 'first' | 'crashed'

/** One project's Blender session. Calls run one at a time, in the order they came. */
export class BlenderSession {
  private pair: Pair | undefined
  private queue: Promise<unknown> = Promise.resolve()
  private crashed = false
  private closed = false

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

  /** Runs one call, starting Blender first when none runs for the project. A note says when the scene was rebuilt. */
  call(tool: string, args: Record<string, unknown>): Promise<Called> {
    const next = this.queue.then(() => this.callNow(tool, args))
    this.queue = next.catch(() => {})
    return next
  }

  /**
   * Ends the project's Blender and server at once, a call still running included, and waits until both are gone and
   * every call has settled. A session never starts Blender again once closing.
   */
  async close() {
    this.closed = true
    this.endNow()
    await this.queue
    if (this.pair !== undefined) await end(this.pair)
    this.pair = undefined
  }

  /** Ends both processes at once, without waiting, for a sidecar on its way out. */
  endNow() {
    this.closed = true
    if (this.pair === undefined) return
    this.pair.server.server.stop()
    this.pair.blender.stop()
  }

  private async callNow(tool: string, args: Record<string, unknown>): Promise<Called> {
    if (this.closed) return failed("This project's Blender was closed with its chat.")
    if (this.pair !== undefined && !alive(this.pair)) {
      await end(this.pair)
      this.pair = undefined
      this.crashed = true
    }
    let note: string | null = null
    if (this.pair === undefined) {
      // The pair is the session's only once its scene is rebuilt, so a start or a rebuild that throws leaves none.
      let pair: Pair
      try {
        pair = await startPair(this.install, this.project)
      } catch (error) {
        return failed(`Blender could not start: ${messageOf(error)}`)
      }
      try {
        note = await this.rebuild(pair, this.crashed ? 'crashed' : 'first')
      } catch (error) {
        await end(pair)
        return failed(`Blender started, but the scene could not be rebuilt, so the next call starts again: ${messageOf(error)}`)
      }
      if (this.closed) {
        await end(pair)
        return failed("This project's Blender was closed with its chat.")
      }
      this.pair = pair
      this.crashed = false
    }
    const pair = this.pair
    let result: Called
    try {
      result = await pair.server.call(tool, args)
    } catch (error) {
      if (!(error instanceof ServerGone)) throw error
      // Blender or its server died during the call, or the chat closed. Both are ended, and a next call starts afresh.
      await end(pair)
      this.pair = undefined
      this.crashed = true
      return failed(`Blender stopped during this call, so it has no result. The next Blender call starts a new Blender and rebuilds the scene from ${SCENE_SCRIPT}.`)
    }
    return note === null ? result : { ...result, content: [{ type: 'text', text: note }, ...result.content] }
  }

  /**
   * Runs the project's rebuild script in a new Blender, with its params, and says what happened. Guarded Python
   * cannot open files, so the params go in as `PARAMS`, parsed from `params.json`, or None when there is none. The
   * script runs once per new Blender: an `exec` that fails rolls its changes back, so the scene stays empty, and the
   * model reads the error and fixes the script.
   */
  private async rebuild(pair: Pair, fresh: Fresh): Promise<string | null> {
    const script = join(this.project, SCENE_SCRIPT)
    const lead = fresh === 'crashed' ? 'Blender stopped, so a new Blender was started.' : 'A new Blender was started for this project.'
    if (!existsSync(script)) {
      return fresh === 'crashed' ? `${lead} The scene is empty and must be rebuilt: ${SCENE_SCRIPT} does not exist.` : null
    }
    const params = join(this.project, PARAMS_FILE)
    const paramsLine = existsSync(params) ? `PARAMS = json.loads(${JSON.stringify(readFileSync(params, 'utf8'))})` : 'PARAMS = None'
    const code = ['import json', paramsLine, readFileSync(script, 'utf8')].join('\n')
    const ran = await pair.server.call('exec', { code, label: `rebuild from ${SCENE_SCRIPT}` })
    const output = ran.content.flatMap((item) => (item.type === 'text' ? [item.text] : [])).join('\n')
    return ran.isError
      ? `${lead} The scene is empty: rebuilding it with ${SCENE_SCRIPT} failed, and it is not run again on its own.\n${output}`
      : `${lead} The scene was rebuilt with ${SCENE_SCRIPT} from ${PARAMS_FILE}.`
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

  /** Lists the pinned server's tools once, from a server bound to no Blender, and makes the sessions that run them. */
  static async open(install: BlenderInstall): Promise<BlenderSessions> {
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
