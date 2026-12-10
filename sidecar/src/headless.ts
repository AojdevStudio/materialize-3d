/**
 * The bake-off harness's sidecar: the app's own sidecar, started by `bakeoff/` in place of Rust, with an observer on
 * the agent's tools and transcript. The chats, the agent loop, the workflow, and the tools are the app's, unchanged.
 * The harness speaks the same line-JSON pipe Rust speaks, so it sends messages and answers slices as the app does.
 *
 * `--observe <file>` names a JSON lines file the observer appends to:
 * - `{t: "start", ...}` and `{t: "end", ...}` around each tool call, with the sha256 of every mesh file in the
 *   project folder when the call starts and when it ends, for the engine boundary (bake-off rules section 1).
 * - `{t: "entry", entry}` for each committed transcript entry, in order, for the caps and the usage totals.
 * - `{t: "read", began}` after each read of the transcript, with the time it began.
 *
 * The phone service listens on a free loopback port, so runs side by side do not fight over the app's port.
 */
import { createHash } from 'node:crypto'
import { appendFileSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import type { Context } from '@earendil-works/chord'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import type { Conversation, ConversationId, EntryRecord, ToolRegistration } from '@earendil-works/pi-durable'
import { operationId, ProjectEnv } from './agent'
import { runSidecar } from './app'
import type { Store } from './store'

/** The mesh files the engine boundary watches (bake-off rules section 1). */
const MESH = /\.(stl|obj|ply|off|glb|gltf|fbx|3mf|blend)$/i
/** How often the transcript is read for new entries. */
const ENTRY_POLL_MS = 500

const context: Context = BACKGROUND_CONTEXT

/** Every mesh file under `root`, by its path relative to it, with its sha256. Links are not followed. */
function meshes(root: string): Record<string, string> {
  const found: Record<string, string> = {}
  const walk = (dir: string) => {
    for (const item of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, item.name)
      if (item.isDirectory()) walk(path)
      else if (item.isFile() && MESH.test(item.name)) found[relative(root, path)] = createHash('sha256').update(readFileSync(path)).digest('hex')
    }
  }
  walk(root)
  return found
}

/**
 * What the log keeps of a call's arguments: the path a file tool names, relative to the project folder as the mesh
 * hashes are, so `/abs/project/cap.stl` and `cap.stl` read the same. The other tools keep their small arguments.
 */
function argsShown(name: string, args: unknown, root: string | undefined): unknown {
  if (name !== 'write' && name !== 'edit' && name !== 'read') return args
  const path = (args as { path?: unknown }).path
  return { path: typeof path === 'string' && root !== undefined ? relative(root, resolve(root, path)) : path }
}

function observer(log: string) {
  const write = (line: object) => appendFileSync(log, `${JSON.stringify({ ...line, at: Date.now() })}\n`)

  const watch = (tool: ToolRegistration): ToolRegistration => ({
    ...tool,
    // Tool calls share a project folder. Each pair of snapshots must have exactly one possible writer.
    executionMode: 'sequential',
    execute: async (args, api, callContext) => {
      // A call with no project folder (none in a bake-off run) has nothing to hash.
      const root = api.env instanceof ProjectEnv ? api.env.cwd : undefined
      const call = { callId: api.callId, operation: operationId(String(api.taskId), api.callId), name: tool.name }
      write({ t: 'start', ...call, args: argsShown(tool.name, args, root), meshes: root === undefined ? {} : meshes(root) })
      let isError = true
      try {
        const result = await tool.execute(args, api, callContext)
        isError = result.isError === true
        return result
      } finally {
        write({ t: 'end', ...call, isError, meshes: root === undefined ? {} : meshes(root) })
      }
    },
  })

  /** Appends each entry committed since the last read, conversation by conversation, in entry order. */
  const follow = (store: Store) => {
    const seen = new Map<number, number>()
    const read = async (conversation: Conversation) => {
      let cursor: Parameters<Conversation['entries']>[2]
      do {
        const after = seen.get(conversation.id) ?? 0
        const page = await conversation.entries({ order: 'ascending', minEntryId: (after + 1) as EntryRecord['id'] }, 200, cursor, context)
        for (const entry of page.items) {
          write({ t: 'entry', entry })
          seen.set(conversation.id, entry.id)
        }
        cursor = page.next
      } while (cursor !== undefined)
    }
    // Each read that ends writes when it began, so the harness can wait for a read that began after a moment it saw:
    // every entry committed before then is in the log.
    const tick = async () => {
      const began = Date.now()
      for (const project of await store.projects()) {
        const conversation = await store.harness.conversation(project.conversation as ConversationId, context)
        if (conversation !== undefined) await read(conversation)
      }
      write({ t: 'read', began })
    }
    // One read at a time: the next starts once the last one ended.
    const loop = () => {
      tick()
        .catch((error: unknown) => console.error(`bake-off observer: reading the transcript failed: ${String(error)}`))
        .finally(() => setTimeout(loop, ENTRY_POLL_MS))
    }
    loop()
  }

  return { tools: (tools: readonly ToolRegistration[]) => tools.map(watch), opened: follow }
}

const argv = process.argv.slice(2)
const flag = argv.indexOf('--observe')
const log = flag === -1 ? undefined : argv[flag + 1]
if (log === undefined) throw new Error('usage: headless.ts --observe <log file> <sidecar flags>')
argv.splice(flag, 2)
await runSidecar({ argv, mobilePort: 0, observe: observer(log) })
