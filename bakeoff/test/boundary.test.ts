import { expect, test } from 'bun:test'
import fc from 'fast-check'
import { boundary, ENGINE_TOOLS } from '../src/boundary'
import type { ObserveLine } from '../src/observe'

type Step = { tool: 'run' | 'write' | 'edit' | 'read' | 'slice'; file: string; mesh: boolean }

/** A sequence of calls, one at a time, each changing the file it names when it is a writer. */
function log(steps: readonly Step[]): ObserveLine[] {
  const meshes: Record<string, string> = {}
  const lines: ObserveLine[] = []
  steps.forEach((step, i) => {
    const operation = `op${i}`
    const path = step.tool === 'slice' ? `print/${step.file}.3mf` : `${step.file}${step.mesh ? '.stl' : '.py'}`
    const args = step.tool === 'slice' ? { inputs: ['a.stl'], output: path } : step.tool === 'run' ? { args: ['run', 'python', 'build.py'] } : { path }
    lines.push({ t: 'start', callId: `c${i}`, operation, name: step.tool, args, meshes: { ...meshes }, at: 2 * i })
    const writes = step.tool !== 'read' && (step.tool === 'slice' || step.mesh)
    if (writes) meshes[path] = `v${i}`
    lines.push({ t: 'end', callId: `c${i}`, operation, name: step.tool, isError: false, meshes: { ...meshes }, at: 2 * i + 1 })
  })
  return lines
}

const step = fc.record({ tool: fc.constantFrom('run', 'write', 'edit', 'read', 'slice' as const), file: fc.constantFrom('a', 'b', 'c'), mesh: fc.boolean() })

test('the boundary holds exactly when no file tool wrote a mesh', () => {
  fc.assert(
    fc.property(fc.array(step, { maxLength: 30 }), (steps) => {
      const broke = steps.some((s) => (s.tool === 'write' || s.tool === 'edit') && s.mesh)
      expect(boundary(log(steps), ENGINE_TOOLS.manifold).pass).toBe(!broke)
    }),
    { numRuns: 300 },
  )
})

test('a write of a script beside a run that makes the STL, in parallel, keeps the boundary', () => {
  const lines: ObserveLine[] = [
    { t: 'start', callId: 'w', operation: 'w', name: 'write', args: { path: 'build/model.py' }, meshes: {}, at: 0 },
    { t: 'start', callId: 'r', operation: 'r', name: 'run', args: { args: ['run', 'python', 'build/model.py'] }, meshes: {}, at: 1 },
    { t: 'end', callId: 'w', operation: 'w', name: 'write', isError: false, meshes: { 'cap.stl': 'x' }, at: 2 },
    { t: 'end', callId: 'r', operation: 'r', name: 'run', isError: false, meshes: { 'cap.stl': 'x' }, at: 3 },
  ]
  const result = boundary(lines, ENGINE_TOOLS.manifold)
  expect(result.pass).toBe(true)
  expect(result.changes).toEqual([expect.objectContaining({ path: 'cap.stl', tool: 'run' })])
})

test('a mesh that changed while no call ran fails the boundary', () => {
  const lines: ObserveLine[] = [
    { t: 'start', callId: 'r', operation: 'r', name: 'run', args: {}, meshes: {}, at: 0 },
    { t: 'end', callId: 'r', operation: 'r', name: 'run', isError: false, meshes: { 'cap.stl': 'x' }, at: 1 },
    { t: 'start', callId: 'q', operation: 'q', name: 'read', args: { path: 'a' }, meshes: { 'cap.stl': 'y' }, at: 2 },
    { t: 'end', callId: 'q', operation: 'q', name: 'read', isError: false, meshes: { 'cap.stl': 'y' }, at: 3 },
  ]
  expect(boundary(lines, ENGINE_TOOLS.manifold).pass).toBe(false)
})
