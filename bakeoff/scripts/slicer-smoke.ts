/**
 * The bake-off slicer end to end, with the real Bambu Studio: `bakeoff-slice` slices a 20 mm cube for the rules'
 * printer through the app's own slice code, and the scorer's 3MF check reads one G-code plate with one object. CI runs
 * it in the Linux job after installing the validated Bambu Studio.
 *
 *   BAMBU_STUDIO_CLI=... [BAKEOFF_SLICER=<binary>] bun bakeoff/scripts/slicer-smoke.ts
 */
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PRINTER } from '../src/frozen'
import { scorer, slicedCheck } from '../src/score'
import { runSlicer } from '../src/sidecar'

const cli = process.env.BAMBU_STUDIO_CLI
if (cli === undefined) throw new Error('set BAMBU_STUDIO_CLI to the validated Bambu Studio')

/** A binary STL of an axis-aligned cube, `size` mm, resting on z = 0. */
function cube(size: number): Uint8Array {
  const v = (x: number, y: number, z: number) => [x * size, y * size, z * size]
  const faces = [
    [v(0, 0, 0), v(1, 1, 0), v(1, 0, 0)], [v(0, 0, 0), v(0, 1, 0), v(1, 1, 0)],
    [v(0, 0, 1), v(1, 0, 1), v(1, 1, 1)], [v(0, 0, 1), v(1, 1, 1), v(0, 1, 1)],
    [v(0, 0, 0), v(1, 0, 0), v(1, 0, 1)], [v(0, 0, 0), v(1, 0, 1), v(0, 0, 1)],
    [v(0, 1, 0), v(1, 1, 1), v(1, 1, 0)], [v(0, 1, 0), v(0, 1, 1), v(1, 1, 1)],
    [v(0, 0, 0), v(0, 1, 1), v(0, 1, 0)], [v(0, 0, 0), v(0, 0, 1), v(0, 1, 1)],
    [v(1, 0, 0), v(1, 1, 0), v(1, 1, 1)], [v(1, 0, 0), v(1, 1, 1), v(1, 0, 1)],
  ]
  const out = new DataView(new ArrayBuffer(84 + 50 * faces.length))
  out.setUint32(80, faces.length, true)
  faces.forEach((face, i) => {
    face.flat().forEach((value, j) => out.setFloat32(84 + 50 * i + 12 + 4 * j, value as number, true))
  })
  return new Uint8Array(out.buffer)
}

const dir = mkdtempSync(join(tmpdir(), 'bakeoff-slicer-'))
writeFileSync(join(dir, 'cube.stl'), cube(20))
const cache = join(dir, 'cache')
const check = await runSlicer(cli, ['--check'], { cache, printer: PRINTER })
if (!check.ok) throw new Error(`the printer check failed: ${check.error}`)
const answer = await runSlicer(cli, [], { dir, cache, inputs: ['cube.stl'], output: 'print/cube.3mf', printer: PRINTER })
if (!answer.ok) throw new Error(`the slice failed: ${answer.error}`)
const file = slicedCheck(await scorer('threemf', { path: join(dir, 'print', 'cube.3mf') }), 1)
if (!file.pass) throw new Error(`the 3MF check failed: ${JSON.stringify(file.info)}`)
console.log(`sliced a 20 mm cube with Bambu Studio ${answer.studio}: ${JSON.stringify(answer.sliced)}, one G-code plate with ${file.info.objects} object`)
