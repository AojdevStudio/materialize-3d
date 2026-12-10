/**
 * Rules section 1, the engine boundary: every mesh file the run made was created or last changed by the engine's own
 * geometry tool. A mesh file created or changed by any other tool fails it. `print/` 3MF files that `slice` wrote are
 * exempt.
 *
 * The observer hashes every mesh file at the start and end of each serial tool call. Phase 0 logs can overlap:
 * - A file tool that succeeded on a mesh path wrote that mesh, so it fails the boundary, whatever else ran beside it.
 *   A file tool that failed wrote nothing.
 * - A `print/` 3MF change inside a slice's window is the slice's own: its output, or Bambu's staging file beside it.
 * - If a forbidden `run` could have made a mesh, an overlapping Blender call cannot clear the gate for it.
 * - Any other change goes to an engine tool whose window saw it, else to the call itself.
 * - A change seen while no call ran goes to no tool, and fails.
 */
import { normalize } from 'node:path'
import { BLENDER_AGENT_TOOLS } from '../../sidecar/src/blender/pins'
import type { CallEnd, CallStart, ObserveLine } from './observe'

export const ENGINE_TOOLS = {
  manifold: ['run'],
  blender: BLENDER_AGENT_TOOLS,
} as const

const FILE_TOOLS = new Set(['write', 'edit'])
/** The mesh files rules section 1 names. */
export const MESH = /\.(stl|obj|ply|off|glb|gltf|fbx|3mf|blend)$/i
const PRINT_3MF = /^print\/.*\.3mf$/i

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
    const path = (call.start.args as { path?: unknown } | undefined)?.path
    if (FILE_TOOLS.has(call.start.name) && call.end?.isError === false && typeof path === 'string' && MESH.test(path)) {
      changes.push({ path: normalize(path), tool: call.start.name, operation: call.start.operation, at: call.end.at, exempt: false, allowed: false })
    }
  }
  // Each change is recorded once, under the call it goes to. A slice's staging file never shows in its own window.
  const attributed = new Map<string, Change>()
  for (const call of all) {
    for (const path of call.changed) {
      const overlapping = all.filter((other) => other.from < call.to && call.from < other.to)
      const slice = PRINT_3MF.test(normalize(path)) ? overlapping.find((other) => other.start.name === 'slice') : undefined
      const forbiddenRun = engine.has('run') ? undefined : overlapping.find((other) => other.start.name === 'run' && other.changed.has(path))
      const writer = forbiddenRun ?? slice ?? overlapping.find((other) => engine.has(other.start.name) && other.changed.has(path)) ?? call
      const key = `${writer.start.operation}\0${path}`
      if (attributed.has(key)) continue
      const exempt = writer === slice
      attributed.set(key, { path, tool: writer.start.name, operation: writer.start.operation, at: call.end?.at ?? call.start.at, exempt, allowed: exempt || engine.has(writer.start.name) })
    }
  }
  changes.push(...attributed.values())
  return { pass: changes.every((c) => c.allowed), changes: changes.sort((a, b) => a.at - b.at) }
}
