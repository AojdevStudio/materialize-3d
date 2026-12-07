/**
 * Each project's own Blender, and the rust-blender-mcp server bound to it.
 *
 * The adapter starts a headless Blender for the project and loads the bridge into it itself, as the pinned extension
 * does not serve in background mode. It then starts the server with `--pid`, so the server talks to that Blender and
 * never to another one the person has open. Each runs in a process group of its own, which the adapter ends when the
 * chat closes or the sidecar exits. A sidecar killed outright ends nothing, but its server then reads the end of its
 * input and exits, and the bridge quits Blender two seconds after its last client is gone.
 *
 * A scene that outlived a crash is never trusted: when either process dies, both are ended, and the next call starts
 * a fresh pair and rebuilds the scene with the project's `build/scene.py`.
 */
import { type ChildProcess, spawn } from 'node:child_process'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { KEPT_ENV, META_DIR } from '../protocol'
import type { BlenderMcp } from './install'
import { type Called, endGroup, McpClient, ServerGone, type ServerToolInfo } from './mcp'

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

const running = (child: ChildProcess) => child.exitCode === null && child.signalCode === null

/** A Blender and the server bound to it. */
interface Pair {
  blender: ChildProcess
  blenderExited: Promise<void>
  server: McpClient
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

/** Starts a headless Blender with the bridge, and a server bound to it, both ready for calls. */
async function startPair(install: BlenderInstall, project: string): Promise<Pair> {
  const env = { ...keptEnv(), BLENDER_USER_RESOURCES: install.userResources }
  mkdirSync(install.userResources, { recursive: true })
  mkdirSync(join(project, META_DIR), { recursive: true })
  const log = openSync(join(project, META_DIR, 'blender.log'), 'a')
  const blender = spawn(install.blender, ['--background', '--factory-startup', '--python-exit-code', '1', '--python-expr', bridgeStart(install.bridgeDir)], {
    cwd: project,
    env,
    detached: true,
    stdio: ['ignore', log, log],
  })
  closeSync(log)
  const blenderExited = new Promise<void>((resolve) => blender.once('exit', () => resolve()))
  const started = new Promise<void>((resolve, reject) => {
    blender.once('spawn', () => resolve())
    blender.once('error', reject)
  })
  await started
  let server: McpClient | undefined
  try {
    server = (await McpClient.start([install.server, '--exec', 'guarded', '--pid', String(blender.pid), 'serve'], { cwd: project, env })).client
    // The server finds the bridge once Blender has loaded it. The first call that reaches it is also the client the
    // bridge waits for, as it quits a Blender no client reached within a minute.
    const deadline = Date.now() + START_MS
    for (;;) {
      if (!running(blender)) throw new Error(`Blender exited while it started: see ${join(META_DIR, 'blender.log')} in the project`)
      const reached = await server.call('scene', { limit: 1 })
      if (!reached.isError) break
      if (Date.now() > deadline) throw new Error(`Blender did not load its bridge within ${START_MS / 1000} s`)
      await Bun.sleep(100)
    }
    return { blender, blenderExited, server }
  } catch (error) {
    endGroup(blender)
    await Promise.all([blenderExited, server?.close()])
    throw error
  }
}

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
    const pair = this.pair
    if (pair?.blender.pid === undefined || pair.server.process.pid === undefined) return undefined
    return { blender: pair.blender.pid, server: pair.server.process.pid }
  }

  /** Runs one call, starting Blender first when none runs for the project. A note says when the scene was rebuilt. */
  call(tool: string, args: Record<string, unknown>): Promise<Called> {
    const next = this.queue.then(() => this.callNow(tool, args))
    this.queue = next.catch(() => {})
    return next
  }

  /** Ends the project's Blender and server, and waits until both are gone. */
  async close() {
    this.closed = true
    await this.queue
    await this.end()
  }

  /** Ends both processes at once, without waiting, for a sidecar on its way out. */
  endNow() {
    this.closed = true
    if (this.pair === undefined) return
    endGroup(this.pair.server.process)
    endGroup(this.pair.blender)
  }

  private async end() {
    const pair = this.pair
    this.pair = undefined
    if (pair === undefined) return
    endGroup(pair.server.process)
    endGroup(pair.blender)
    await Promise.all([pair.server.exited, pair.blenderExited])
  }

  private alive(pair: Pair) {
    return running(pair.blender) && pair.server.alive
  }

  private async callNow(tool: string, args: Record<string, unknown>): Promise<Called> {
    if (this.closed) throw new Error('this Blender session is closed')
    let note: string | null = null
    if (this.pair !== undefined && !this.alive(this.pair)) {
      await this.end()
      this.crashed = true
    }
    if (this.pair === undefined) {
      try {
        this.pair = await startPair(this.install, this.project)
      } catch (error) {
        return { content: [{ type: 'text', text: `Blender could not start: ${error instanceof Error ? error.message : String(error)}` }], isError: true }
      }
      note = await this.rebuild(this.pair, this.crashed ? 'crashed' : 'first')
      this.crashed = false
    }
    const pair = this.pair
    let result: Called
    try {
      result = await pair.server.call(tool, args)
    } catch (error) {
      if (!(error instanceof ServerGone)) throw error
      // Blender or its server died during the call. Both are ended now, and the next call starts afresh.
      await this.end()
      this.crashed = true
      return { content: [{ type: 'text', text: `Blender stopped during this call, so it has no result. The next Blender call starts a new Blender and rebuilds the scene from ${SCENE_SCRIPT}.` }], isError: true }
    }
    if (!this.alive(pair)) {
      await this.end()
      this.crashed = true
    }
    return note === null ? result : { ...result, content: [{ type: 'text', text: note }, ...result.content] }
  }

  /**
   * Runs the project's rebuild script in the new Blender, with its params, and says what happened. Guarded Python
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

  /** Ends a project's Blender, when its chat closes. */
  async close(project: string) {
    const session = this.sessions.get(project)
    this.sessions.delete(project)
    await session?.close()
  }

  /** Ends every project's Blender. */
  async closeAll() {
    process.off('exit', this.onExit)
    const all = [...this.sessions.keys()]
    await Promise.all(all.map((project) => this.close(project)))
  }
}
