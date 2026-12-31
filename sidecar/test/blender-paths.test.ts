import { afterAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import fc from 'fast-check'
import { outsideProject, placed, refusal } from '../src/blender/paths'

// A project folder beside an outside one, with links that stay in, lead out, climb out, and point at nothing yet.
const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'm3d-blender-paths-')))
const project = join(root, 'project')
const dirs = [project, join(project, 'a'), join(project, 'a', 'deep'), join(root, 'outside'), join(root, 'outside', 'b')]
const links = new Map<string, string>([
  [join(project, 'in'), 'a'],
  [join(project, 'up'), '..'],
  [join(project, 'out'), '../outside'],
  [join(project, 'abs'), join(root, 'outside')],
  [join(project, 'absin'), join(project, 'a')],
  [join(project, 'dangle'), '../outside/new'],
  [join(project, 'danglein'), 'a/new'],
  [join(project, 'a', 'back'), '../..'],
  [join(root, 'outside', 'toproj'), '../project'],
  [join(project, 'linked.stl'), 'backing.obj'],
])
for (const dir of dirs) mkdirSync(dir, { recursive: true })
for (const [path, to] of links) symlinkSync(to, path)
afterAll(() => rmSync(root, { recursive: true, force: true }))

/**
 * Where a path leads, worked out from the fixture's own list of links rather than the disk: each part in turn, a link
 * followed from the folder it sits in, `..` taken from where the parts before it really lead.
 */
function model(path: string): string {
  let at = '/'
  for (const part of path.split('/').filter(Boolean)) {
    if (part === '.') continue
    if (part === '..') {
      at = dirname(at)
      continue
    }
    const next = join(at, part)
    const to = links.get(next)
    at = to === undefined ? next : model(isAbsolute(to) ? to : `${at}/${to}`)
  }
  return at
}

/** A path as Blender's bridge can read it, a backslash as `/`, from the project folder when relative. */
const start = (value: string) => {
  const path = value.replaceAll('\\', '/')
  return isAbsolute(path) ? path : `${project}/${path}`
}
/** Whether a path stays in the project both ways Blender code can read its `..`: by the system, and by dropping it with the name before it. */
const inside = (value: string) =>
  !value.replaceAll('\\', '/').startsWith('//') &&
  [model(start(value)), model(resolve(start(value)))].every((to) => to === project || to.startsWith(`${project}/`))

const part = fc.constantFrom('a', 'deep', 'in', 'up', 'out', 'abs', 'absin', 'dangle', 'danglein', 'back', 'new', 'part.stl', '.', '..', 'outside', 'project', 'b', 'toproj')
const pathString = fc
  .tuple(fc.constantFrom('', '//', '\\\\', `${root}/`, `${project}/`, '/etc/'), fc.array(part, { maxLength: 6 }), fc.constantFrom('/', '\\'))
  .map(([prefix, parts, separator]) => `${prefix}${parts.join(separator)}`)

/** Any args tree: objects and arrays at any depth, with paths, names, and other values at the leaves. */
const tree = fc.letrec<{ node: unknown }>((tie) => ({
  node: fc.oneof(
    { depthSize: 'small', withCrossShrink: true },
    pathString,
    fc.constantFrom('Cube', 'Material.001', 'render.filepath', ''),
    fc.integer(),
    fc.boolean(),
    fc.constant(null),
    fc.array(tie('node'), { maxLength: 4 }),
    fc.dictionary(fc.constantFrom('path', 'output', 'values', 'args', 'steps', 'filepath', 'name'), tie('node'), { maxKeys: 4 }),
  ),
})).node

/** Every string of a tree. */
const strings = (value: unknown): string[] =>
  typeof value === 'string' ? [value] : Array.isArray(value) ? value.flatMap(strings) : typeof value === 'object' && value !== null ? Object.values(value).flatMap(strings) : []

describe('a Blender call', () => {
  test('passes a path exactly when it leads into the project folder, through links, `..`, `//`, and absolute paths', () => {
    fc.assert(
      fc.property(pathString, (path) => {
        expect(refusal('file', { action: 'export', path }, project) === null).toBe(inside(path))
      }),
      { numRuns: 500 },
    )
  })

  test('is refused when any string at any depth leads out, the steps of a batch included', () => {
    fc.assert(
      fc.property(fc.array(fc.record({ op: fc.constantFrom('file', 'set', 'render', 'material'), args: tree }), { maxLength: 4 }), (steps) => {
        const args = { steps }
        const leaving = strings(steps).filter((value) => !inside(value))
        const found = refusal('batch', args, project)
        expect(found === null).toBe(leaving.length === 0)
        if (found !== null) expect(inside(found.path)).toBe(false)
      }),
      { numRuns: 300 },
    )
  })

  test('reads the Python of an exec as code, not a path, and reads every other string beside it', () => {
    fc.assert(
      fc.property(pathString, pathString, (code, label) => {
        expect(refusal('exec', { code, label }, project) === null).toBe(inside(label))
        const step = { op: 'exec', args: { code, label } }
        expect(refusal('batch', { steps: [step] }, project) === null).toBe(inside(label))
        // A `code` outside an exec is read like any other string.
        expect(refusal('set', { target: 'scene', values: { code } }, project) === null).toBe(inside(code))
      }),
      { numRuns: 300 },
    )
  })

  test('sends each passed file path to Blender as the absolute path the system opens, in a call and in a batch step', () => {
    fc.assert(
      fc.property(pathString, fc.boolean(), (path, folder) => {
        const given = folder ? `${path}/` : path
        fc.pre(refusal('file', { action: 'export', path: given }, project) === null)
        const want = model(start(given)) + (/[/\\]$/.test(given) ? '/' : '')
        const direct = placed('file', { action: 'export', path: given }, project)
        const nested = placed('batch', { steps: [{ op: 'file', args: { action: 'export', path: given } }, { op: 'object', args: { name: given } }] }, project)
        expect(direct.args.path).toBe(want)
        expect(nested.args).toEqual({ steps: [{ op: 'file', args: { action: 'export', path: want } }, { op: 'object', args: { name: given } }] })
        expect(direct.moved).toEqual(want === given ? [] : [{ from: given, to: want }])
      }),
      { numRuns: 300 },
    )
  })

  test("checks a batch step under the server's old tool names as the tool that runs it, and leaves its name to the server", () => {
    expect(refusal('batch', { steps: [{ op: 'export', args: { path: 'a.stl', options: { filepath: 'b.stl' } } }] }, project)?.path).toBe('options.filepath')
    const sent = placed('batch', { steps: [{ op: 'export', args: { path: 'a.stl' } }] }, project)
    expect(sent.args).toEqual({ steps: [{ op: 'export', args: { path: join(project, 'a.stl') } }] })
  })

  test('sends a batch step that names no file exactly as written, under any of its names', () => {
    const op = fc.constantFrom('object', 'set', 'modifier', 'mesh_edit', 'nodes', 'uv', 'animate', 'scene', 'inspect', 'measure', 'exec', 'docs', 'mesh_get', 'check', 'mesh_set')
    fc.assert(
      fc.property(fc.array(fc.record({ op, args: fc.dictionary(fc.string(), tree, { maxKeys: 4 }) }), { maxLength: 4 }), (steps) => {
        expect(placed('batch', { steps }, project)).toEqual({ args: { steps }, moved: [] })
      }),
      { numRuns: 300 },
    )
  })

  test("checks the sidecar's own files by their names in the project, whatever the project folder's name holds", () => {
    const odd = join(root, 'we\\ird')
    mkdirSync(join(odd, 'build'), { recursive: true })
    expect([outsideProject('.m3d', odd), outsideProject('build/scene.py', odd)]).toEqual([null, null])
    expect(outsideProject('build/scene.py', project)).toBeNull()
    expect(outsideProject('dangle', project)).toBe('it is outside the project folder')
  })

  test('places a material manifest, which writes its path, though the file is not there yet', () => {
    expect(placed('material', { action: 'manifest', path: 'manifest.json' }, project).args).toEqual({ action: 'manifest', path: join(project, 'manifest.json') })
    expect(placed('material', { action: 'replace', path: 'Sky' }, project).args).toEqual({ action: 'replace', path: 'Sky' })
  })

  test('places an image field only when it names a file in the project, as it can also name an image in the scene', () => {
    expect(placed('stage', { hdri: 'Sky' }, project)).toEqual({ args: { hdri: 'Sky' }, moved: [] })
    expect(placed('stage', { hdri: 'a' }, project).args).toEqual({ hdri: join(project, 'a') })
  })

  test('reads `~` as the home folder, and refuses a NUL and a path from the open .blend file', () => {
    expect(refusal('render', { output: '//render_' }, project)?.reason).toBe('it is relative to the open .blend file; give the path from the project folder')
    expect(refusal('file', { action: 'export', path: '~/part.stl' }, project)).not.toBeNull()
    expect(refusal('file', { action: 'export', path: 'part\0.stl' }, project)).not.toBeNull()
    expect(refusal('file', { action: 'export', path: 'build/part.stl' }, project)).toBeNull()
    for (const path of ['.m3d/versions/v1/files/hook.stl', 'build/../.M3D/Versions/x.stl', `${project}/.m3d/versions/a.stl`]) {
      expect(refusal('file', { action: 'export', path }, project)?.reason).toBe("it holds the person's saved versions")
      expect(refusal('batch', { steps: [{ op: 'export', args: { path } }] }, project)?.path).toBe(path)
    }
    expect(refusal('file', { action: 'export', path: 'export/part.STL' }, project)).toBeNull()
    // A link that leads to a file of another type would change the export's format.
    expect(refusal('file', { action: 'export', path: 'linked.stl' }, project)?.reason).toBe('it is a link to a file of another type; give the real path')
    expect(refusal('batch', { steps: [{ op: 'file', args: { action: 'export', path: 'linked.stl' } }] }, project)?.path).toBe('linked.stl')
    expect(refusal('object', { name: 'linked.stl' }, project)).toBeNull()
    // An exporter option that names its own destination would write somewhere other than `path`.
    expect(refusal('file', { action: 'export', path: 'a.stl', options: { filepath: 'b.stl' } }, project)?.path).toBe('options.filepath')
    expect(refusal('batch', { steps: [{ op: 'file', args: { action: 'export', path: 'a.stl', options: { directory: 'a' } } }] }, project)?.path).toBe('options.directory')
  })
})
