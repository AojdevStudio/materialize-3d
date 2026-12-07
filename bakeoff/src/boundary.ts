/**
 * Rules section 1, the engine boundary: every mesh file the run made was created or last changed by the engine's own
 * geometry tool. A mesh file created or changed by any other tool fails it. `print/` 3MF files that `slice` wrote are
 * exempt.
 *
 * The observer hashed every mesh file when each tool call started and when it ended. Pi runs a step's calls in parallel,
 * so a change seen inside one call's window may be another call's. A change goes to the call that names the file (a
 * file tool's `path`, a slice's `output`), else to an engine tool whose window saw it, else to the call itself. A change
 * seen while no call ran goes to no tool, and fails.
 */
import { normalize } from 'node:path'
import type { CallEnd, CallStart, ObserveLine } from './observe'

export const ENGINE_TOOLS = { manifold: ['run'], blender: [] as string[] } as const

const FILE_TOOLS = new Set(['write', 'edit'])

export interface Change {
  path: string
  /** The tool the change goes to, or null for a change seen while no call ran. */
  tool: string | null
  operation: string | null
  at: number
  exempt: boolean
  allowed: boolean
}

interface Call {
  start: CallStart
  end: CallEnd | undefined
  from: number
  to: number
  changed: Set<string>
}

const changedPaths = (before: Record<string, string>, after: Record<string, string>) =>
  new Set(Object.keys(after).filter((p) => before[p] !== after[p]))

const named = (call: Call): string | undefined => {
  const args = call.start.args as { path?: unknown; output?: unknown } | undefined
  if (FILE_TOOLS.has(call.start.name) && typeof args?.path === 'string') return normalize(args.path)
  if (call.start.name === 'slice' && typeof args?.output === 'string') return normalize(args.output)
  return undefined
}

export function boundary(lines: readonly ObserveLine[], engineTools: readonly string[]): { pass: boolean; changes: Change[] } {
  const engine = new Set(engineTools)
  const calls = new Map<string, Call>()
  const outside: Change[] = []
  const inFlight = new Set<string>()
  let quiet: Record<string, string> = {}
  lines.forEach((line, index) => {
    if (line.t === 'start') {
      if (inFlight.size === 0) {
        for (const path of changedPaths(quiet, line.meshes)) outside.push({ path, tool: null, operation: null, at: line.at, exempt: false, allowed: false })
      }
      inFlight.add(line.operation)
      calls.set(line.operation, { start: line, end: undefined, from: index, to: Number.POSITIVE_INFINITY, changed: new Set() })
    } else if (line.t === 'end') {
      const call = calls.get(line.operation)
      if (call === undefined) return
      call.end = line
      call.to = index
      call.changed = changedPaths(call.start.meshes, line.meshes)
      inFlight.delete(line.operation)
      if (inFlight.size === 0) quiet = line.meshes
    }
  })
  const all = [...calls.values()]
  const changes: Change[] = [...outside]
  for (const call of all) {
    for (const path of call.changed) {
      const seenBy = all.filter((other) => other.from < call.to && call.from < other.to && other.changed.has(path))
      const writer =
        seenBy.find((other) => named(other) === normalize(path)) ?? seenBy.find((other) => engine.has(other.start.name)) ?? call
      if (writer !== call) continue
      const exempt = writer.start.name === 'slice' && /^print\/.*\.3mf$/i.test(normalize(path))
      changes.push({ path, tool: writer.start.name, operation: writer.start.operation, at: call.end?.at ?? call.start.at, exempt, allowed: exempt || engine.has(writer.start.name) })
    }
  }
  return { pass: changes.every((c) => c.allowed), changes: changes.sort((a, b) => a.at - b.at) }
}
