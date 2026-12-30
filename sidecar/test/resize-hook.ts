/** Run with bun test/resize-hook.ts from sidecar/. Requires uv and the modeling packages. */
import { strict as assert } from 'node:assert'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AppliedSizes } from '../src/protocol'
import { spawnSidecar } from './sidecar'

const script = `import json, struct, sys
from pathlib import Path
sys.path.insert(0, ".m3d")
from m3d import *

gap = json.loads(Path("params.json").read_text())["opening"]
hook = cut(box(gap + 8, 40, 8), box(gap, 40, 10, z0=-1).translate((0, 4, 0)))
check({"hook": hook}, expect={"hook": (gap + 8, 40, 8)})
render_preview({"hook": hook})
mesh = hook.to_mesh()
with open("hook.stl", "wb") as out:
    out.write(struct.pack("<80sI", b"hook", len(mesh.tri_verts)))
    for triangle in mesh.tri_verts:
        out.write(struct.pack("<12fH", 0, 0, 0, *mesh.vert_properties[triangle, :3].flatten(), 0))
size = dict(id="opening", label="Opening", path=["opening"], unit="mm", min=20, max=60, step=1,
            points=[[-gap/2, 0, 4], [gap/2, 0, 4]])
Path("sizes.json").write_text(json.dumps(dict(version=1, sizes=[size])))
`

/** The hook has four vertical walls parallel to Y. The space between the inner two is the opening. */
function measure(path: string) {
  const stl = readFileSync(path)
  const triangles = stl.readUInt32LE(80)
  assert.equal(stl.length, 84 + triangles * 50)
  const walls = new Set<number>()
  for (let pos = 96; pos < stl.length; pos += 50) {
    const x = stl.readFloatLE(pos)
    if (x === stl.readFloatLE(pos + 12) && x === stl.readFloatLE(pos + 24)) walls.add(x)
  }
  const sorted = [...walls].sort((a, b) => a - b)
  assert.equal(sorted.length, 4)
  return sorted[2]! - sorted[1]!
}

const root = mkdtempSync(join(tmpdir(), 'resize-hook-'))
const project = 'hook'
const folder = join(root, 'projects', project)
const stl = join(folder, 'hook.stl')
const run = crypto.randomUUID()
mkdirSync(join(folder, '.m3d'), { recursive: true })
mkdirSync(join(folder, 'build'))
writeFileSync(join(folder, '.m3d/project.json'), '{}')
writeFileSync(join(folder, '.m3d/m3d.py'), readFileSync(join(import.meta.dir, '../src/templates/m3d.py')))
writeFileSync(join(folder, 'params.json'), JSON.stringify({ opening: 36 }))
writeFileSync(join(folder, 'build/model.py'), script)
const startBuild = performance.now()
const initial = Bun.spawnSync(['uv', 'run', '--with', 'manifold3d', '--with', 'numpy', '--with', 'pillow', 'python', 'build/model.py'], { cwd: folder })
console.error(JSON.stringify({ run, initial: initial.exitCode, output: initial.stdout.toString(), durationMs: performance.now() - startBuild }))
assert.equal(initial.exitCode, 0, initial.stderr.toString())
const before = measure(stl)
assert.equal(before, 36)
const app = spawnSidecar(join(root, 'state'), join(root, 'projects'))
try {
  const sizes = await app.call('sizes.get', { project })
  console.error(JSON.stringify({ run, before, sizes }))
  const start = performance.now()
  const result = await app.call('sizes.apply', { project, values: { opening: 38 } }) as AppliedSizes
  const elapsedMs = performance.now() - start
  const after = measure(stl)
  console.error(JSON.stringify({ run, after, elapsedMs, result }))
  assert(result.ok)
  assert.equal(after, 38)
  assert.deepEqual(result.sizes[0]?.points, [[-19, 0, 4], [19, 0, 4]])
  assert.deepEqual(app.gate.requests, [true, false])
} finally {
  await app.quit()
  rmSync(root, { recursive: true, force: true })
}
