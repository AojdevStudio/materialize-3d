import { expect, test } from 'bun:test'
import fc from 'fast-check'
import { boundary } from '../src/boundary'
import type { ObserveLine } from '../src/observe'
import { GEOMETRY_TOOLS } from '../src/score'
import { ENGINES } from '../src/seed'

/** Tools a Blender run is offered: the manifold engine's, then Blender's server tools and the adapter's `rebuild`. */
const BLENDER = ['batch', 'file', 'exec', 'mesh_edit', 'rebuild'] as const
const TOOLS = ['run', 'write', 'edit', 'slice', ...BLENDER] as const
type Step = { tool: (typeof TOOLS)[number]; file: string; mesh: boolean }

/** One call at a time. A call that writes changes the file it names: a mesh, a print 3MF for `slice`, else a script. */
function log(steps: readonly Step[]): ObserveLine[] {
  const meshes: Record<string, string> = {}
  return steps.flatMap((step, i): ObserveLine[] => {
    const operation = `op${i}`
    const path = step.tool === 'slice' ? `print/${step.file}.3mf` : `${step.file}${step.mesh ? '.stl' : '.py'}`
    const start: ObserveLine = { t: 'start', callId: `c${i}`, operation, name: step.tool, args: { path }, meshes: { ...meshes }, at: 2 * i }
    if (step.tool === 'slice' || step.mesh) meshes[path] = `v${i}`
    return [start, { t: 'end', callId: `c${i}`, operation, name: step.tool, isError: false, meshes: { ...meshes }, at: 2 * i + 1 }]
  })
}

const step = fc.record({ tool: fc.constantFrom(...TOOLS), file: fc.constantFrom('a', 'b'), mesh: fc.boolean() })

test("each engine's boundary holds exactly when every mesh was written by that engine's own geometry tool", () => {
  fc.assert(
    fc.property(fc.constantFrom(...ENGINES), fc.array(step, { maxLength: 25 }), (engine, steps) => {
      // Rules section 1: `run` for manifold3d, a Blender tool call for Blender. Never a file tool, nor `run` in Blender.
      const own = new Set<string>(engine === 'manifold' ? ['run'] : BLENDER)
      const held = steps.every((s) => s.tool === 'slice' || !s.mesh || own.has(s.tool))
      expect(boundary(log(steps), GEOMETRY_TOOLS[engine]).pass).toBe(held)
    }),
    { numRuns: 400 },
  )
})
