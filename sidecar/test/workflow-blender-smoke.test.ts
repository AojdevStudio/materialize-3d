/**
 * The Blender workflow's done check, with no model: a fixed sequence of the calls `workflow-blender.md` asks for, run
 * through the agent's own Blender tools against a real headless Blender. It runs when `M3D_TEST_BLENDER` names a
 * Blender executable (4.2 or newer), with the server installed as in `blender-engine.test.ts`.
 *
 * It stops at export. The slice step waits for the bake-off's slice binary.
 */
import { afterAll, describe, expect, test } from 'bun:test'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import type { ToolExecutionApi, ToolRegistration } from '@earendil-works/pi-durable'
import { ProjectEnv } from '../src/agent'
import { installBlenderMcp } from '../src/blender/install'
import { BlenderSessions } from '../src/blender/session'
import { blenderTools } from '../src/blender/tools'
import { eventually } from './eventually'

const blender = process.env.M3D_TEST_BLENDER
const fixtures = join(import.meta.dir, 'fixtures', 'workflow-blender-smoke')
const shared = readFileSync(join(fixtures, 'shared.py'), 'utf8')
/** An 8 mm pin inside a solid 8.2 mm block with no bore, away from the parts. */
const buried = `
bpy.ops.mesh.primitive_cube_add(size=1, location=(40, 0, 6), scale=(8.2, 8.2, 12))
C.active_object.name = "solid"
bpy.ops.mesh.primitive_cylinder_add(vertices=64, radius=4, depth=10, location=(40, 0, 6))
C.active_object.name = "buried"
`

type Size = [number, number, number]

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false
    throw error
  }
}

/**
 * A binary STL's bounding box size and lowest z, and whether it is closed: once corners at the same position are
 * merged, every edge belongs to exactly two triangles, once in each direction.
 */
function readStl(path: string): { size: Size; floor: number; closed: boolean } {
  const data = new DataView(readFileSync(path).buffer)
  const count = data.getUint32(80, true)
  const low = [Infinity, Infinity, Infinity]
  const high = [-Infinity, -Infinity, -Infinity]
  const ids = new Map<string, number>()
  const edges = new Map<string, number>()
  for (let face = 0; face < count; face++) {
    const corners = [0, 1, 2].map((corner) => {
      const at = [0, 1, 2].map((axis) => data.getFloat32(84 + face * 50 + 12 + corner * 12 + axis * 4, true))
      at.forEach((value, axis) => {
        low[axis] = Math.min(low[axis]!, value)
        high[axis] = Math.max(high[axis]!, value)
      })
      const key = at.join(',')
      if (!ids.has(key)) ids.set(key, ids.size)
      return ids.get(key)!
    })
    for (let side = 0; side < 3; side++) {
      const key = `${corners[side]}>${corners[(side + 1) % 3]}`
      edges.set(key, (edges.get(key) ?? 0) + 1)
    }
  }
  const closed = [...edges].every(([key, uses]) => {
    const [from, to] = key.split('>')
    return uses === 1 && edges.get(`${to}>${from}`) === 1
  })
  const mm = (value: number) => Math.round(value * 1000) / 1000
  return { size: [0, 1, 2].map((axis) => mm(high[axis]! - low[axis]!)) as Size, floor: mm(low[2]!), closed }
}

describe.skipIf(blender === undefined)('the Blender workflow, in a real headless Blender', () => {
  const root = mkdtempSync(join(tmpdir(), 'm3d-blender-smoke-'))
  const project = join(root, 'project')
  mkdirSync(join(project, 'build'), { recursive: true })
  let sessions: BlenderSessions

  afterAll(async () => {
    await sessions?.closeAll()
    rmSync(root, { recursive: true, force: true })
  })

  test(
    'builds named parts from params.json in mm, exports one closed STL per part and the assembly, rebuilds after a crash, and follows a changed param',
    async () => {
      const mcp = await installBlenderMcp(process.env.M3D_TEST_BLENDER_MCP_DIR ?? join(homedir(), '.cache', 'materialize-3d', 'blender-mcp'))
      sessions = await BlenderSessions.open({ ...mcp, blender: blender!, userResources: join(root, 'blender-user') })
      const tools = new Map(blenderTools(sessions).map((tool) => [tool.name, tool]))
      const api = { env: new ProjectEnv({ cwd: project }) } as unknown as ToolExecutionApi
      const call = async (name: string, args: Record<string, unknown>) => {
        const result = await (tools.get(name) as ToolRegistration).execute(args, api, BACKGROUND_CONTEXT)
        const output = result.output ?? []
        const text = output.flatMap((item) => (item.type === 'text' ? [item.text] : [])).join('\n')
        return { isError: result.isError === true, text, images: output.filter((item) => item.type === 'image').length }
      }
      const ok = async (name: string, args: Record<string, unknown>) => {
        const result = await call(name, args)
        expect({ name, ...result }).toMatchObject({ name, isError: false })
        return result.text
      }

      // 1. The agent writes params.json and build/scene.py, then runs the script as the workflow says: `exec` with
      // `PARAMS` parsed from params.json, then the saved script, the code the adapter runs after a crash.
      copyFileSync(join(fixtures, 'params.json'), join(project, 'params.json'))
      copyFileSync(join(fixtures, 'scene.py'), join(project, 'build', 'scene.py'))
      const runScene = () => {
        const params = readFileSync(join(project, 'params.json'), 'utf8')
        const script = readFileSync(join(project, 'build', 'scene.py'), 'utf8')
        return ok('exec', { code: `import json\nPARAMS = json.loads(${JSON.stringify(params)})\n${script}` })
      }
      await runScene()
      // A second run replaces the scene, so a rebuild never leaves copies behind.
      await runScene()
      const names = (text: string) => [...text.matchAll(/^(\S+): min /gm)].map((match) => match[1]).sort()
      expect(names(await ok('measure', { action: 'bounds' }))).toEqual(['asm.base', 'asm.pin', 'base', 'pin'])
      // The preview the workflow asks for: one labelled sheet of angles of the parts.
      const preview = await call('look', { targets: ['base', 'pin'] })
      expect({ isError: preview.isError, images: preview.images }).toEqual({ isError: false, images: 1 })
      expect(preview.text).toContain('Orthographic views (iso, front, right, top) of 2 object(s)')

      // 2. Each part is a closed solid of its params' size in mm. Every file comes from one `batch` of `file` exports.
      const checkAndExport = async (want: { base: Size; pin: Size; assembly: Size }) => {
        const checked = await ok('measure', { action: 'check', profile: 'print', objects: ['base', 'pin'] })
        expect(checked).toContain('2 object(s)')
        expect(checked).toContain('0 error(s), 0 warning(s)')
        expect(checked.match(/\| 1 shell\(s\) \| watertight$/gm)).toHaveLength(2)
        // The fit check: the pin in its bore shares no volume with the base. The same check, on a pin buried in a base
        // with no bore, made and removed in the same call, finds the pin's whole volume. No object is left added or removed.
        const fit = await ok('exec', { code: `${shared}\n${buried}\nresult = [shared("asm.base", "asm.pin"), shared("solid", "buried")]\nfor name in ("solid", "buried"):\n    mesh = D.objects[name].data\n    D.objects.remove(D.objects[name])\n    D.meshes.remove(mesh)\nresult` })
        expect(fit).toMatch(/^=> \[0\.0, 50[0-2]\.\d+\]$/m)
        expect(fit).not.toMatch(/^[+-] /m)
        // A loose fit shares nothing too, so the clearance is measured on the built parts: a ray out from the axis
        // hits the bore at 4.1 mm and the pin at 4 mm, the designed (8.2 - 8) / 2 mm. The section picture shows the fit.
        const ray = (copy: string) => ok('measure', { action: 'raycast', objects: [copy], origin: [0, 0, 6], direction: [1, 0, 0] })
        expect(await ray('asm.base')).toContain('4.1 from the origin')
        expect(await ray('asm.pin')).toContain('4 from the origin')
        const section = await call('look', { view: 'section', section: { point: [0, 0, 6], normal: [0, -1, 0] }, targets: ['asm.base', 'asm.pin'] })
        expect({ isError: section.isError, images: section.images }).toEqual({ isError: false, images: 1 })
        const files = ['base.stl', 'pin.stl', 'build/asm/base.stl', 'build/asm/pin.stl', 'assembly.stl']
        // Each round writes every file anew, so a file an earlier round left can never pass for this one.
        for (const file of files) rmSync(join(project, file), { force: true })
        const objects = [['base'], ['pin'], ['asm.base'], ['asm.pin'], ['asm.*']]
        await ok('batch', { steps: files.map((path, i) => ({ op: 'file', args: { action: 'export', path, preset: 'print', objects: objects[i] } })) })
        // Parts rest on z = 0 for the slicer. The assembly keeps the pin in its bore.
        for (const part of ['base', 'pin'] as const) expect({ part, ...readStl(join(project, `${part}.stl`)) }).toEqual({ part, size: want[part], floor: 0, closed: true })
        expect(readStl(join(project, 'assembly.stl')).size).toEqual(want.assembly)
        expect(readStl(join(project, 'build', 'asm', 'pin.stl')).floor).toBe(2)
      }
      await checkAndExport({ base: [40, 30, 12], pin: [8, 8, 20], assembly: [40, 30, 22] })

      // A mesh the user attached in refs/ is imported only to measure it, then removed before any export.
      mkdirSync(join(project, 'refs'))
      copyFileSync(join(project, 'pin.stl'), join(project, 'refs', 'owned-peg.stl'))
      await ok('file', { action: 'import', path: 'refs/owned-peg.stl' })
      expect(await ok('measure', { action: 'bounds', objects: ['owned-peg'] })).toContain('owned-peg: min (-4, -4, 0) max (4, 4, 20) size (8, 8, 20)')
      await ok('object', { action: 'delete', objects: ['owned-peg'] })
      expect(names(await ok('measure', { action: 'bounds' }))).toEqual(['asm.base', 'asm.pin', 'base', 'pin'])

      // 3. Blender is killed. The next call starts a new one, which rebuilds the same scene from build/scene.py.
      const crashed = sessions.of(project).pids!
      process.kill(crashed.blender, 'SIGKILL')
      await eventually('the killed Blender has ended', () => !alive(crashed.blender))
      const after = await ok('measure', { action: 'bounds' })
      expect(after).toContain('Blender stopped, so a new Blender was started. The scene was rebuilt with build/scene.py from params.json.')
      expect(names(after)).toEqual(['asm.base', 'asm.pin', 'base', 'pin'])
      expect(sessions.of(project).pids!.blender).not.toBe(crashed.blender)
      await checkAndExport({ base: [40, 30, 12], pin: [8, 8, 20], assembly: [40, 30, 22] })

      // 4. One value changes in params.json. The agent runs the script again, and the files follow it in mm.
      const params = JSON.parse(readFileSync(join(project, 'params.json'), 'utf8')) as Record<string, number>
      writeFileSync(join(project, 'params.json'), JSON.stringify({ ...params, pin_h: 26 }))
      await runScene()
      await checkAndExport({ base: [40, 30, 12], pin: [8, 8, 26], assembly: [40, 30, 28] })
    },
    240_000,
  )
})
