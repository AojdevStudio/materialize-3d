/**
 * The modeling engines a chat can build with, and what each runs with on this machine: what it lacks, the tools a turn
 * on it is offered, and its workflow. Every engine runs the `run` tool. The Blender engine also needs a Blender it can
 * start, the app's own pinned server and bridge in its folder, and that server to have listed its tools when the
 * sidecar started, which is what gives a chat the engine's tools. It never installs an add-on into the person's
 * Blender: the adapter loads the bridge into a Blender it starts.
 */
import { createHash } from 'node:crypto'
import type { ToolRegistration } from '@earendil-works/pi-durable'
import { probe, toolchain, versionIn } from './agent'
import { atLeast, bundledMcp, findBlender } from './blender/found'
import { BLENDER_MCP_VERSION, MIN_BLENDER } from './blender/pins'
import type { Engine, Need } from './protocol'
import manifold from './workflow.md' with { type: 'text' }
import blender from './workflow-blender.md' with { type: 'text' }

/**
 * An engine's workflow: the instructions a turn runs with, and the version the turn records. The version is the first
 * 12 hex characters of the text's sha256, so a manifold chat records the same version it did before engines were a
 * choice.
 */
export interface Workflow {
  text: string
  version: string
}

/** What a turn on an engine runs with: the tools it is offered, in order, and the engine's workflow. */
export interface Kit {
  tools: readonly ToolRegistration[]
  workflow: Workflow
}

const versioned = (text: string): Workflow => ({ text, version: createHash('sha256').update(text).digest('hex').slice(0, 12) })

const WORKFLOWS: Record<Engine, Workflow> = { manifold: versioned(manifold), blender: versioned(blender) }

export const workflowFor = (engine: Engine): Workflow => WORKFLOWS[engine]

const NOT_STARTED: Need = { kind: 'blender-server', fix: "The app's Blender server did not start. Quit Materialize 3D and open it again." }

/**
 * How long Blender may take to print its version. It is a whole application, so its first start on a machine can take
 * far longer than a command line tool's. It stays under the 30 s a phone waits for its send's answer.
 */
const BLENDER_START_MS = 20_000

export class Engines {
  /** The manifold engine lacks nothing beyond the `run` tool, which the window checks, so its kit is always at hand. */
  readonly manifold: Kit
  readonly #blender: { folder: string; tools: readonly ToolRegistration[] | null; startMs: number }

  /**
   * `tools` is every tool the app made, in the order the model is offered them, as the bake-off may have wrapped them.
   * The manifold engine's come first, then the Blender engine's own, named by `blender.own`. `blender.folder` holds
   * the app's pinned server and bridge, and `blender.own` is null when that server listed no tools. `blender.startMs`
   * is how long Blender may take to start, for a test that cannot wait `BLENDER_START_MS`.
   */
  constructor(tools: readonly ToolRegistration[], blender: { folder: string; own: readonly string[] | null; startMs?: number }) {
    const own = blender.own ?? []
    this.manifold = { tools: tools.filter((tool) => !own.includes(tool.name)), workflow: WORKFLOWS.manifold }
    this.#blender = { folder: blender.folder, tools: blender.own === null ? null : tools, startMs: blender.startMs ?? BLENDER_START_MS }
  }

  /** What a chat on `engine` lacks, the `run` tool's needs first, and the one thing that gives each. */
  async needs(engine: Engine): Promise<Need[]> {
    const [run, own] = await Promise.all([runNeeds(), this.#own(engine)])
    return [...run, ...own]
  }

  /** The kit a turn on `engine` runs with, or the first thing it lacks beyond the `run` tool. */
  async ready(engine: Engine): Promise<{ kit: Kit } | { need: Need }> {
    const [need] = await this.#own(engine)
    if (need !== undefined) return { need }
    if (engine === 'manifold') return { kit: this.manifold }
    // A server that listed no tools is a need `#own` names, so this keeps only the type honest.
    const tools = this.#blender.tools
    return tools === null ? { need: NOT_STARTED } : { kit: { tools, workflow: WORKFLOWS.blender } }
  }

  /** What `engine` lacks beyond the `run` tool: for the Blender engine, Blender itself, or the app's server or bridge. */
  async #own(engine: Engine): Promise<Need[]> {
    if (engine === 'manifold') return []
    const path = findBlender()
    const { startMs } = this.#blender
    const ran = path === null ? { output: null, timedOut: false } : await probe([path, '--version'], startMs)
    const install = `Install Blender ${MIN_BLENDER} or newer from blender.org, then check again.`
    const needs: Need[] = []
    if (ran.output === null) {
      const fix = ran.timedOut ? `Blender did not start within ${startMs / 1000} seconds. Open Blender once, then check again.` : `Blender not found. ${install}`
      needs.push({ kind: 'blender', fix })
    } else if (!atLeast(versionIn(ran.output), MIN_BLENDER)) needs.push({ kind: 'blender', fix: `Blender ${versionIn(ran.output)} is too old. ${install}` })
    const { server, bridge } = await bundledMcp(this.#blender.folder)
    const reinstall = 'Install Materialize 3D again, then check again.'
    if (server === null) needs.push({ kind: 'blender-server', fix: `The app's Blender server (rust-blender-mcp ${BLENDER_MCP_VERSION}) is missing or changed. ${reinstall}` })
    if (bridge === null) needs.push({ kind: 'blender-bridge', fix: `The app's Blender bridge (rust-blender-mcp ${BLENDER_MCP_VERSION}) is missing or changed. ${reinstall}` })
    else if (server !== null && this.#blender.tools === null) needs.push(NOT_STARTED)
    return needs
  }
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
