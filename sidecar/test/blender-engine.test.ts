/**
 * The Blender engine against a real headless Blender and the pinned rust-blender-mcp. It runs when
 * `M3D_TEST_BLENDER` names a Blender executable (4.2 or newer). The server and bridge are installed, sha256-checked,
 * into `M3D_TEST_BLENDER_MCP_DIR`, or a cache folder outside the repo. The slice of an exported part also needs
 * `BAKEOFF_SLICER`, the app's slice step as a binary (`cargo build --features bakeoff --bin bakeoff-slice` in
 * src-tauri), and `BAMBU_STUDIO_CLI`, the validated Bambu Studio it slices with.
 */
import { afterAll, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import type { ToolExecutionApi, ToolRegistration } from '@earendil-works/pi-durable'
import { ProjectEnv } from '../src/agent'
import { installBlenderMcp } from '../src/blender/install'
import { type Called, McpClient } from '../src/blender/mcp'
import { BlenderSessions, sweepPrivateFolders } from '../src/blender/session'
import { blenderTools } from '../src/blender/tools'
import { eventually } from './eventually'

const blender = process.env.M3D_TEST_BLENDER
const slicer = process.env.BAKEOFF_SLICER
const mcpDir = process.env.M3D_TEST_BLENDER_MCP_DIR ?? join(homedir(), '.cache', 'materialize-3d', 'blender-mcp')
/** The app's default printer for a new chat, as `src/store.ts` sets it. */
const DEFAULT_PRINTER = {
  machine: 'Bambu Lab P2S 0.4 nozzle',
  process: '0.20mm Standard @BBL P2S',
  filament: 'Bambu PETG Basic @BBL P2S 0.4 nozzle',
  plate: null,
}
const textOf = (called: Called) => called.content.flatMap((item) => (item.type === 'text' ? [item.text] : [])).join('\n')
const gone = (pid: number) => {
  try {
    process.kill(pid, 0)
    return false
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH'
  }
}
/** Waits until `pid` has ended, for at most `ms`. */
const ended = (pid: number, ms = 10_000) => eventually(`process ${pid} has ended`, () => gone(pid), ms)

/** The size of a binary STL's bounding box, in the file's own units. */
function stlSize(path: string): [number, number, number] {
  const data = new DataView(readFileSync(path).buffer)
  const count = data.getUint32(80, true)
  const low = [Infinity, Infinity, Infinity]
  const high = [-Infinity, -Infinity, -Infinity]
  for (let face = 0; face < count; face++) {
    for (let corner = 0; corner < 3; corner++) {
      for (let axis = 0; axis < 3; axis++) {
        const value = data.getFloat32(84 + face * 50 + 12 + corner * 12 + axis * 4, true)
        low[axis] = Math.min(low[axis]!, value)
        high[axis] = Math.max(high[axis]!, value)
      }
    }
  }
  return [0, 1, 2].map((axis) => high[axis]! - low[axis]!) as [number, number, number]
}

/** Slices STLs in `dir` to `output` with the app's own slice code and the app's default printer. */
async function slice(dir: string, inputs: string[], output: string, cache: string) {
  const child = Bun.spawn([slicer!], {
    stdin: new TextEncoder().encode(JSON.stringify({ dir, cache, inputs, output, printer: DEFAULT_PRINTER })),
    stdout: 'pipe',
    stderr: 'inherit',
  })
  const [said] = await Promise.all([new Response(child.stdout).text(), child.exited])
  return JSON.parse(said) as { ok: true; studio: string; sliced: { parts: number } } | { ok: false; error: string }
}

/**
 * What a 3MF holds for printing: each G-code plate with its size in bytes, and each plate of `slice_info.config` with its
 * index and the objects it slices.
 */
async function platesOf(path: string): Promise<{ gcode: { plate: string; bytes: number }[]; plates: { index: string | null; objects: number }[] }> {
  const read = [
    'import json, re, sys, zipfile',
    'from xml.etree import ElementTree',
    'with zipfile.ZipFile(sys.argv[1]) as z:',
    '    gcode = [{"plate": m.group(1), "bytes": i.file_size} for i in z.infolist() for m in [re.fullmatch(r"Metadata/plate_(\\d+)\\.gcode", i.filename)] if m]',
    '    info = ElementTree.fromstring(z.read("Metadata/slice_info.config"))',
    'plates = [{"index": next((m.get("value") for m in p.iter("metadata") if m.get("key") == "index"), None),',
    '           "objects": sum(1 for o in p.iter("object") if o.get("skipped") != "true")} for p in info.iter("plate")]',
    'print(json.dumps({"gcode": gcode, "plates": plates}))',
  ].join('\n')
  const child = Bun.spawn(['python3', '-I', '-c', read, path], { stdout: 'pipe', stderr: 'inherit' })
  const [said, code] = await Promise.all([new Response(child.stdout).text(), child.exited])
  expect(code).toBe(0)
  return JSON.parse(said)
}

/** The rebuild script a project keeps: one part, sized in mm by its params. */
const SCENE = `
import bpy
w, d, h = (PARAMS[k] / 1000 for k in ("width", "depth", "height"))
bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 0, h / 2))
part = bpy.context.active_object
part.name = "Part"
part.scale = (w, d, h)
`

describe.skipIf(blender === undefined)('the Blender engine, in a real headless Blender', () => {
  const root = mkdtempSync(join(tmpdir(), 'm3d-blender-engine-'))
  const project = join(root, 'project')
  mkdirSync(join(project, 'build'), { recursive: true })
  let sessions: BlenderSessions | undefined
  /** The engine's sessions, opened by whichever test runs first, so each test also runs on its own. */
  const engine = async () => (sessions ??= await BlenderSessions.open({ ...(await installBlenderMcp(mcpDir)), blender: blender!, userResources: join(root, 'blender-user') }))

  afterAll(async () => {
    await sessions?.closeAll()
    rmSync(root, { recursive: true, force: true })
  })

  test.skipIf(process.platform !== 'darwin')(
    'keeps Python in Blender from writing among the saved versions',
    async () => {
      const files = join(project, '.m3d/versions/v1/files')
      mkdirSync(files, { recursive: true })
      const session = (await engine()).of(project)
      // Its own policy refuses `open`, but an exporter writes wherever its path says.
      const exportTo = (path: string) =>
        session.call('exec', { code: `import bpy\nbpy.ops.mesh.primitive_cube_add()\nbpy.ops.wm.stl_export(filepath=${JSON.stringify(path)})` })
      await exportTo(join(project, 'made.stl'))
      expect(existsSync(join(project, 'made.stl'))).toBe(true)
      await exportTo(join(files, 'hook.stl'))
      expect(readdirSync(files)).toEqual([])
      await (await engine()).close(project)
      rmSync(join(project, '.m3d'), { recursive: true })
      rmSync(join(project, 'made.stl'))
    },
    120_000,
  )

  test(
    'builds and exports a part in mm, refuses a path out of the project, comes back after a crash, and leaves no process behind',
    async () => {
      const mcp = await installBlenderMcp(mcpDir)
      const sessions = await engine()
      const tools = blenderTools(sessions)
      // `session` and `assets` stay with the adapter: it owns the Blender, and prints need no downloaded textures. The
      // adapter adds its own `rebuild`.
      expect(tools.map((tool) => tool.name).filter((name) => name === 'session' || name === 'assets')).toEqual([])
      expect(tools.map((tool) => tool.name)).toContain('rebuild')
      expect(tools).toHaveLength(20)
      const session = sessions.of(project)

      // A new project has no rebuild script: Blender starts on an empty scene, and the call says nothing of it.
      const first = await session.call('scene', {})
      expect(first.isError).toBe(false)
      expect(textOf(first)).not.toContain('A new Blender')
      const started = session.pids!

      // One batch builds a 20 x 30 x 10 mm part. `look` sees it, and `measure` finds it watertight.
      const built = await session.call('batch', {
        steps: [{ op: 'object', args: { action: 'create', kind: 'cube', name: 'Part', location: [0, 0, 0.005], scale: [0.01, 0.015, 0.005] } }],
      })
      expect(built.isError).toBe(false)
      const look = await session.call('look', { targets: ['Part'] })
      expect(look.isError).toBe(false)
      expect(look.content.some((item) => item.type === 'image' && item.data.length > 1000)).toBe(true)
      const checked = await session.call('measure', { action: 'check', profile: 'print', objects: ['Part'] })
      expect(textOf(checked)).toContain('watertight')

      // The export goes through the agent's `file` tool, which sends Blender the absolute path and says so.
      const file = tools.find((tool) => tool.name === 'file')!
      const batch = tools.find((tool) => tool.name === 'batch')!
      const api = { env: new ProjectEnv({ cwd: project }) } as unknown as ToolExecutionApi
      const exported = await file.execute({ action: 'export', path: 'export/part.stl', preset: 'print', objects: ['Part'] }, api, BACKGROUND_CONTEXT)
      expect(exported.isError).toBe(false)
      const said = exported.output!.flatMap((item) => (item.type === 'text' ? [item.text] : [])).join('\n')
      expect(said).toContain(`Paths sent to Blender:\nexport/part.stl -> ${join(realpathSync(project), 'export', 'part.stl')}`)
      const size = stlSize(join(project, 'export', 'part.stl'))
      expect(size.map((mm) => Math.round(mm * 1000) / 1000)).toEqual([20, 30, 10])

      // A second project, a copy of this one's files included, gets its own Blender and private folder, and starting
      // it leaves this project's Blender and folder as they were.
      const copy = join(root, 'copy')
      mkdirSync(join(copy, '.m3d'), { recursive: true })
      const copied = sessions.of(copy)
      expect((await copied.call('scene', {})).isError).toBe(false)
      const folders = readdirSync(tmpdir()).filter((name) => name.startsWith(`m3d-blender-${process.pid}-`))
      expect(folders).toHaveLength(2)
      expect((await session.call('scene', {})).isError).toBe(false)
      await sessions.close(copy)
      expect(gone(started.blender)).toBe(false)

      // A path out of the project is refused before it reaches Blender, in a call and in a batch step alike.
      const out = join(root, 'outside.stl')
      const direct = await file.execute({ action: 'export', path: out, preset: 'print' }, api, BACKGROUND_CONTEXT)
      const nested = await batch.execute({ steps: [{ op: 'file', args: { action: 'export', path: '../outside.stl', preset: 'print' } }] }, api, BACKGROUND_CONTEXT)
      expect([direct.isError, nested.isError]).toEqual([true, true])
      expect(existsSync(out)).toBe(false)

      // The project now keeps its rebuild script. Blender is killed. The next call starts a new one and rebuilds.
      writeFileSync(join(project, 'params.json'), JSON.stringify({ width: 24, depth: 30, height: 10 }))
      writeFileSync(join(project, 'build', 'scene.py'), SCENE)
      process.kill(started.blender, 'SIGKILL')
      await ended(started.blender)
      const after = await session.call('measure', { action: 'bounds', objects: ['Part'] })
      expect(textOf(after)).toContain('Blender stopped, so a new Blender was started. The scene was rebuilt with build/scene.py from params.json.')
      expect(after.isError).toBe(false)
      const rebuilt = session.pids!
      expect(rebuilt.blender).not.toBe(started.blender)
      // The old server ended with its Blender.
      await ended(started.server)
      await session.call('file', { action: 'export', path: 'export/rebuilt.stl', preset: 'print', objects: ['Part'] })
      expect(stlSize(join(project, 'export', 'rebuilt.stl')).map((mm) => Math.round(mm * 1000) / 1000)).toEqual([24, 30, 10])

      // A dead server counts as a crash too. Without the script, the result says the scene must be rebuilt.
      rmSync(join(project, 'build', 'scene.py'))
      process.kill(rebuilt.server, 'SIGKILL')
      await ended(rebuilt.server)
      const empty = await session.call('scene', {})
      expect(textOf(empty)).toContain('The scene is empty and must be rebuilt: build/scene.py does not exist.')
      // Its Blender is ended at once, not left to quit on its own.
      await ended(rebuilt.blender, 1000)

      // A rebuild script that fails, after it changed the scene, is not trusted: the call says why and does not run,
      // its Blender goes, and the next call gets an empty Blender without running the script again.
      writeFileSync(join(project, 'build', 'scene.py'), 'import bpy\nbpy.ops.mesh.primitive_cube_add()\nraise ValueError("no such part size")\n')
      const failing = session.pids!
      process.kill(failing.blender, 'SIGKILL')
      await ended(failing.blender)
      const failed = await session.call('scene', {})
      expect(failed.isError).toBe(true)
      expect(textOf(failed)).toContain('Blender stopped, so a new Blender was started. Rebuilding the scene with build/scene.py failed, so this call did not run, and the scene is empty.')
      expect(textOf(failed)).toContain('no such part size')
      expect(session.pids).toBeUndefined()
      const next = await session.call('scene', {})
      expect(textOf(next)).toContain('A new Blender was started with an empty scene. build/scene.py failed in the last one, so it was not run again.')
      expect(textOf(next)).toContain('objects: none match')

      // Closing the chat ends its Blender and server at once, mid-call too. The call settles with an error, and the
      // closing session stays the project's, so a call meanwhile is refused instead of starting a second Blender.
      const last = session.pids!
      const long = session.call('exec', { code: 'import time\ntime.sleep(60)' })
      await Bun.sleep(500)
      const closedAt = Date.now()
      const closing = sessions.close(project)
      expect(textOf(await sessions.of(project).call('scene', {}))).toBe("This project's Blender was closed with its chat.")
      await closing
      expect(Date.now() - closedAt).toBeLessThan(5000)
      expect((await long).isError).toBe(true)
      expect([gone(last.blender), gone(last.server)]).toEqual([true, true])

      // Each pair's private home and temp folder, where render scene copies go, is gone once the pair is.
      const mine = () => readdirSync(tmpdir()).filter((name) => name.startsWith(`m3d-blender-${process.pid}-`))
      expect(mine()).toEqual([])

      // Opening the engine removes the private folder a killed sidecar left, and never one of a sidecar that runs.
      const dead = Bun.spawn(['true'])
      await dead.exited
      const left = mkdtempSync(join(tmpdir(), `m3d-blender-${dead.pid}-`))
      const running = mkdtempSync(join(tmpdir(), `m3d-blender-${process.ppid}-`))
      await BlenderSessions.open({ ...mcp, blender: blender!, userResources: join(root, 'blender-user') })
      expect([existsSync(left), existsSync(running)]).toEqual([false, true])
      rmSync(running, { recursive: true })

      // A close also ends a Blender that is still rebuilding its scene, without waiting for the script.
      writeFileSync(join(project, 'build', 'scene.py'), 'import time\ntime.sleep(60)\n')
      const slow = sessions.of(project)
      const rebuilding = slow.call('scene', {})
      // The rebuild starts once the bridge is up, which its instance file in the pair's private home shows.
      // The bridge keeps its instance files in the platform's data folder under the pair's private home.
      const data = process.platform === 'darwin' ? ['Library', 'Application Support'] : ['.local', 'share']
      const instances = () =>
        mine().some((name) => {
          const found = join(tmpdir(), name, 'home', ...data, 'rust-blender-mcp', 'instances')
          return existsSync(found) && readdirSync(found).length > 0
        })
      await eventually('the Blender bridge has listed an instance', instances, 30_000)
      await Bun.sleep(1000)
      const slowAt = Date.now()
      await sessions.close(project)
      expect(Date.now() - slowAt).toBeLessThan(5000)
      expect(textOf(await rebuilding)).toBe("This project's Blender was closed with its chat.")

      // Once it is gone, the project's next call gets a new session and a new Blender.
      rmSync(join(project, 'build', 'scene.py'))
      const reopened = await sessions.of(project).call('scene', {})
      expect(reopened.isError).toBe(false)
      expect(sessions.of(project).pids!.blender).not.toBe(last.blender)

      // A call whose turn stopped before it ran never runs.
      const stops = new AbortController()
      stops.abort()
      await expect(sessions.of(project).call('object', { action: 'create', kind: 'cube', name: 'Unwanted' }, stops.signal)).rejects.toThrow('stopped')
      expect(textOf(await sessions.of(project).call('scene', {}))).not.toContain('Unwanted')

      // A stop during a call ends that Blender at once, and the next call starts a new one.
      const busy = sessions.of(project).pids!
      const stopping = new AbortController()
      const cut = sessions.of(project).call('exec', { code: 'import time\ntime.sleep(60)' }, stopping.signal)
      await Bun.sleep(500)
      const stoppedAt = Date.now()
      stopping.abort()
      await expect(cut).rejects.toThrow('stopped')
      expect(Date.now() - stoppedAt).toBeLessThan(5000)
      await ended(busy.blender)
      await ended(busy.server)
      expect(textOf(await sessions.of(project).call('scene', {}))).toContain('Blender stopped, so a new Blender was started.')

      // A stop that comes while a crashed Blender is being replaced keeps the call from running. (A stop during the
      // milliseconds a dead pair takes to end is closed by construction: `own` ends whatever starts after a stop, and a
      // stopped call is never sent. This test cannot time that window.)
      const crashedPids = sessions.of(project).pids!
      process.kill(crashedPids.blender, 'SIGKILL')
      await ended(crashedPids.blender)
      const replacing = new AbortController()
      const late = sessions.of(project).call('file', { action: 'export', path: join(project, 'export', 'late.stl'), preset: 'print' }, replacing.signal)
      await Bun.sleep(300)
      replacing.abort()
      await expect(late).rejects.toThrow('stopped')
      expect(existsSync(join(project, 'export', 'late.stl'))).toBe(false)
      expect((await sessions.of(project).call('scene', {})).isError).toBe(false)

      // The sidecar's own files in a project follow the folder rule: a linked rebuild script is not read, and a linked
      // `.m3d` starts no Blender.
      const elsewhere = join(root, 'elsewhere')
      mkdirSync(elsewhere)
      writeFileSync(join(elsewhere, 'scene.py'), 'import bpy\nbpy.ops.mesh.primitive_cube_add()\n')
      symlinkSync(join(elsewhere, 'scene.py'), join(project, 'build', 'scene.py'))
      const linked = sessions.of(project).pids!
      process.kill(linked.blender, 'SIGKILL')
      await ended(linked.blender)
      expect(textOf(await sessions.of(project).call('scene', {}))).toContain('The scene is empty: build/scene.py was not read, as it is outside the project folder.')
      const away = join(root, 'away')
      mkdirSync(join(away, 'build'), { recursive: true })
      symlinkSync(elsewhere, join(away, '.m3d'))
      expect(textOf(await sessions.of(away).call('scene', {}))).toBe('Blender could not start: .m3d: it is outside the project folder')
    },
    240_000,
  )

  test(
    '`rebuild` runs the saved script and params in a new Blender, and returns the error of a script that fails',
    async () => {
      const own = join(root, 'rebuilds')
      mkdirSync(join(own, 'build'), { recursive: true })
      const sessions = await engine()
      const tools = blenderTools(sessions)
      const tool = (name: string) => tools.find((found) => found.name === name)!
      const api = { env: new ProjectEnv({ cwd: own }) } as unknown as ToolExecutionApi
      const said = (result: Awaited<ReturnType<ToolRegistration['execute']>>) => result.output!.flatMap((item) => (item.type === 'text' ? [item.text] : [])).join('\n')
      const rebuild = () => tool('rebuild').execute({}, api, BACKGROUND_CONTEXT)
      const exportedSize = async (name: string) => {
        const exported = await tool('file').execute({ action: 'export', path: `export/${name}`, preset: 'print', objects: ['Part'] }, api, BACKGROUND_CONTEXT)
        expect(exported.isError).toBe(false)
        return stlSize(join(own, 'export', name)).map((mm) => Math.round(mm * 1000) / 1000)
      }

      // With no script there is nothing to rebuild, and `rebuild` says so as an error.
      const none = await rebuild()
      expect([none.isError, said(none)]).toEqual([true, 'A new Blender was started for the rebuild. The scene is empty and must be rebuilt: build/scene.py does not exist.'])

      writeFileSync(join(own, 'params.json'), JSON.stringify({ width: 20, depth: 30, height: 10 }))
      writeFileSync(join(own, 'build', 'scene.py'), SCENE)
      const first = await rebuild()
      expect([first.isError, said(first)]).toEqual([false, 'A new Blender was started for the rebuild. The scene was rebuilt with build/scene.py from params.json.'])
      expect(await exportedSize('first.stl')).toEqual([20, 30, 10])

      // A param change and a rebuild: a new Blender, and only what the script makes, as after a crash. An object made
      // by a direct call is not carried over.
      const before = sessions.of(own).pids!
      expect((await tool('object').execute({ action: 'create', kind: 'cube', name: 'Stray' }, api, BACKGROUND_CONTEXT)).isError).toBe(false)
      writeFileSync(join(own, 'params.json'), JSON.stringify({ width: 24, depth: 30, height: 12 }))
      expect((await rebuild()).isError).toBe(false)
      expect(sessions.of(own).pids!.blender).not.toBe(before.blender)
      await ended(before.blender)
      await ended(before.server)
      expect(await exportedSize('changed.stl')).toEqual([24, 30, 12])
      const scene = await tool('scene').execute({}, api, BACKGROUND_CONTEXT)
      expect([scene.isError, said(scene).includes('Part'), said(scene).includes('Stray')]).toEqual([false, true, false])

      // A script that fails: `rebuild` returns its error, and no Blender stays with what it half made.
      writeFileSync(join(own, 'build', 'scene.py'), 'import bpy\nbpy.ops.mesh.primitive_cube_add()\nraise ValueError("no such part size")\n')
      const failing = await rebuild()
      expect(failing.isError).toBe(true)
      expect(said(failing)).toContain('A new Blender was started for the rebuild. Rebuilding the scene with build/scene.py failed, and the scene is empty.')
      expect(said(failing)).toContain('no such part size')
      expect(sessions.of(own).pids).toBeUndefined()

      // A retry that cannot read its files never reaches the script, so the next call still skips the broken one.
      const paramsText = readFileSync(join(own, 'params.json'), 'utf8')
      rmSync(join(own, 'params.json'))
      mkdirSync(join(own, 'params.json'))
      expect((await rebuild()).isError).toBe(true)
      rmSync(join(own, 'params.json'), { recursive: true })
      writeFileSync(join(own, 'params.json'), paramsText)
      expect(said(await tool('scene').execute({}, api, BACKGROUND_CONTEXT))).toContain('build/scene.py failed in the last one, so it was not run again.')

      // Once it is fixed, `rebuild` runs it again, though it failed in the last Blender.
      writeFileSync(join(own, 'build', 'scene.py'), SCENE)
      const fixed = await rebuild()
      expect([fixed.isError, said(fixed)]).toEqual([false, 'A new Blender was started for the rebuild. The scene was rebuilt with build/scene.py from params.json.'])
      expect(await exportedSize('fixed.stl')).toEqual([24, 30, 12])

      // A rebuild refused by the folder rule ran nothing, so once the link is gone the next call runs the script again.
      const outsideParams = join(root, 'outside-params.json')
      writeFileSync(outsideParams, paramsText)
      rmSync(join(own, 'params.json'))
      symlinkSync(outsideParams, join(own, 'params.json'))
      const refused = await rebuild()
      expect([refused.isError, said(refused)]).toEqual([true, 'A new Blender was started for the rebuild. The scene is empty: params.json was not read, as it is outside the project folder.'])
      rmSync(join(own, 'params.json'))
      writeFileSync(join(own, 'params.json'), paramsText)
      expect(said(await tool('scene').execute({}, api, BACKGROUND_CONTEXT))).toContain('A new Blender was started for this project. The scene was rebuilt with build/scene.py from params.json.')

      // A params.json that is not JSON stops the rebuild before the script runs, so it sets no script failure either.
      writeFileSync(join(own, 'params.json'), '{')
      const broken = await rebuild()
      expect(broken.isError).toBe(true)
      expect(said(broken)).toContain('A new Blender was started for the rebuild. The scene is empty: params.json is not valid JSON (')
      expect(said(broken)).toContain('so build/scene.py did not run.')
      writeFileSync(join(own, 'params.json'), paramsText)
      expect(said(await tool('scene').execute({}, api, BACKGROUND_CONTEXT))).toContain('A new Blender was started for this project. The scene was rebuilt with build/scene.py from params.json.')

      // Without params.json the script gets PARAMS = None, and the note says so.
      rmSync(join(own, 'params.json'))
      writeFileSync(join(own, 'build', 'scene.py'), 'assert PARAMS is None\n')
      expect(said(await rebuild())).toBe('A new Blender was started for the rebuild. The scene was rebuilt with build/scene.py with PARAMS = None, as there is no params.json.')
      await sessions.close(own)
    },
    120_000,
  )

  test.skipIf(slicer === undefined)(
    'an exported part slices with the app\'s slice step and default printer to a 3MF of one plate with one object',
    async () => {
      const own = join(root, 'slices')
      mkdirSync(join(own, 'build'), { recursive: true })
      writeFileSync(join(own, 'params.json'), JSON.stringify({ width: 20, depth: 30, height: 10 }))
      writeFileSync(join(own, 'build', 'scene.py'), SCENE)
      const sessions = await engine()
      const session = sessions.of(own)
      expect((await session.rebuild()).isError).toBe(false)
      expect((await session.call('file', { action: 'export', path: join(own, 'export', 'part.stl'), preset: 'print', objects: ['Part'] })).isError).toBe(false)
      const answer = await slice(own, ['export/part.stl'], 'print/part.3mf', join(root, 'presets'))
      if (!answer.ok) throw new Error(`the slice failed: ${answer.error}`)
      expect(answer.sliced.parts).toBe(1)
      // One plate carries G-code, it is not empty, and that same plate slices the one part.
      const { gcode, plates } = await platesOf(join(own, 'print', 'part.3mf'))
      expect(gcode).toHaveLength(1)
      expect(gcode[0]!.bytes).toBeGreaterThan(1000)
      expect(plates.find((plate) => plate.index === gcode[0]!.plate)?.objects).toBe(1)
      await sessions.close(own)
    },
    300_000,
  )

  test(
    'ends its Blender and server when the sidecar exits, and when the sidecar is killed outright mid-call',
    async () => {
      for (const [how, end] of [
        ['exits', 'process.exit(0)'],
        ['is killed', "process.kill(process.pid, 'SIGKILL')"],
      ] as const) {
        const owner = join(root, `owner-${how.replace(' ', '-')}`)
        mkdirSync(owner)
        // A sidecar of its own, which opens a project's Blender, says the pids, and ends as asked.
        const script = `
          import { installBlenderMcp } from ${JSON.stringify(join(import.meta.dir, '../src/blender/install'))}
          import { BlenderSessions } from ${JSON.stringify(join(import.meta.dir, '../src/blender/session'))}
          const mcp = await installBlenderMcp(${JSON.stringify(mcpDir)})
          const sessions = await BlenderSessions.open({ ...mcp, blender: ${JSON.stringify(blender)}, userResources: ${JSON.stringify(join(root, 'blender-user'))} })
          const session = sessions.of(${JSON.stringify(owner)})
          await session.call('scene', {})
          console.log(JSON.stringify({ ...session.pids, sidecar: process.pid }))
          // A call still running, as a long render would be, when the sidecar ends.
          void session.call('exec', { code: 'import time\\ntime.sleep(60)' })
          await Bun.sleep(500)
          ${end}
        `
        // Without `env`, Bun passes the environment it started with, not the temp folder this run was given.
        const sidecar = Bun.spawn(['bun', '-e', script], { env: process.env, stdout: 'pipe', stderr: 'inherit' })
        const said = await new Response(sidecar.stdout).text()
        await sidecar.exited
        const pids = JSON.parse(said.trim()) as { blender: number; server: number; sidecar: number }
        // A killed sidecar ends nothing itself: its server reads the end of its input, and the watch in Blender's
        // group ends Blender within a second, though Blender is busy and never looks for its client.
        await eventually(`the server has ended after the sidecar's ${how}`, () => gone(pids.server), 3000)
        await eventually(`Blender has ended after the sidecar's ${how}`, () => gone(pids.blender), 3000)
        // An exit removes the pair's private folder at once. A kill cannot, and the next sidecar's sweep removes it.
        const theirs = () => readdirSync(tmpdir()).filter((name) => name.startsWith(`m3d-blender-${pids.sidecar}-`))
        expect([how, theirs().length]).toEqual([how, how === 'is killed' ? 1 : 0])
        sweepPrivateFolders()
        expect(theirs()).toEqual([])
      }
    },
    120_000,
  )
})

test('a server that cannot start fails its start at once instead of waiting', async () => {
  const startedAt = Date.now()
  await expect(McpClient.start([join(tmpdir(), 'no-such-dir', 'rust-blender-mcp')], { cwd: tmpdir(), env: {} })).rejects.toThrow(/^rust-blender-mcp /)
  expect(Date.now() - startedAt).toBeLessThan(5000)
})

test('a server owned at its start can be ended during its handshake', async () => {
  // A server that never answers `initialize`, as one that hangs would.
  const startedAt = Date.now()
  const starting = McpClient.start(['/bin/sh', '-c', 'exec sleep 60'], { cwd: tmpdir(), env: {}, own: (server) => setTimeout(() => server.stop(), 200) })
  await expect(starting).rejects.toThrow('rust-blender-mcp')
  expect(Date.now() - startedAt).toBeLessThan(5000)
})
