/**
 * The project folder rule for Blender calls, the one the file tools follow: a path that leads out of the folder is
 * refused before the call reaches Blender.
 *
 * Every string in a call is read as a path, at any depth, so the steps inside a `batch`, the free-form values of `set`
 * and `render`, and fields a later server adds are all covered without a list of which fields hold paths. A string
 * that is not a path, such as an object name, reads as a name in the project folder and passes. The Python an `exec`
 * runs is code, not a path, and is not read: like the `run` tool's scripts, it can still write where it likes.
 */
import { existsSync, lstatSync, readlinkSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, extname, isAbsolute, join, relative, resolve } from 'node:path'
import { leaves } from '../agent'

/** A string of a call that leads out of the project folder. */
export interface Refusal {
  path: string
  reason: string
}

/** How many symbolic links a path may pass through before it is refused, as the system refuses a loop. */
const MAX_LINKS = 40

/**
 * Where an absolute path leads when the system opens it: each name in turn, a link followed from the folder it sits
 * in, and `..` taken from where the names before it really lead. A name that does not exist yet stays as written.
 * Bun's `realpathSync.native` drops a `..` with the name before it, a link included, so it cannot answer this.
 */
function opened(path: string, links: { count: number }): string {
  let at = '/'
  for (const name of path.split('/')) {
    if (name === '' || name === '.') continue
    if (name === '..') {
      at = dirname(at)
      continue
    }
    const next = join(at, name)
    let link = false
    try {
      link = lstatSync(next).isSymbolicLink()
    } catch {
      // Nothing is at this path yet.
    }
    if (!link) {
      at = next
      continue
    }
    if (++links.count > MAX_LINKS) throw new Error(`${path} passes through too many links`)
    const to = readlinkSync(next)
    at = opened(isAbsolute(to) ? to : `${at}/${to}`, links)
  }
  return at
}

/**
 * Where a string of a call leads when Blender reads it as a path: `~` from the home folder, and any other relative
 * path from the project folder, where Blender runs. The bridge turns a backslash into `/` in some paths, so it is read as one.
 */
function target(value: string, project: string): string {
  const path = value.replaceAll('\\', '/')
  if (path === '~' || path.startsWith('~/')) return `${homedir()}/${path.slice(1)}`
  return isAbsolute(path) ? path : `${project}/${path}`
}

/**
 * Why `value` leads out of the project folder whose real path is `root`, or null when it stays in. Blender code reads
 * a `..` two ways: the system takes it from where the links before it lead, and Python's path helpers drop it with the
 * name before it. A path stays in only when it does both ways.
 */
function outside(value: string, project: string, root: string): string | null {
  if (value.includes('\0')) return 'it holds a NUL character'
  // Blender reads `//` from the folder of the .blend file open now, which only the scene knows.
  if (value.replaceAll('\\', '/').startsWith('//')) return 'it is relative to the open .blend file; give the path from the project folder'
  const path = target(value, project)
  try {
    for (const leads of [opened(path, { count: 0 }), opened(resolve(path), { count: 0 })]) {
      if (leaves(relative(root, leads))) return 'it is outside the project folder'
    }
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
  return null
}

/** Why `path` of the sidecar's own, such as a project's rebuild script, leads out of `project`, or null when it stays in. */
export function outsideProject(path: string, project: string): string | null {
  return outside(path, project, opened(realpathSync.native(project), { count: 0 }))
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * The step names the pinned server still takes for tools merged into others, as `RENAMED_STEPS` in its
 * `crates/proto/src/args.rs` lists them: the old name, the tool that took it over, and the argument that tells them apart.
 */
const RENAMED_STEPS: readonly (readonly [string, string, string, string])[] = [
  ['docs', 'inspect', 'action', 'docs'],
  ['mesh_get', 'inspect', 'action', 'mesh'],
  ['check', 'measure', 'action', 'check'],
  ['export', 'file', 'action', 'export'],
  ['import', 'file', 'action', 'import'],
  ['mesh_set', 'mesh_edit', 'op', 'set_geometry'],
]

/**
 * A call with each `batch` step under the name of the tool that runs it, as the server reads it, so the checks here and
 * Blender see the same call: an `export` step gets the file checks a `file` step gets.
 */
export function canonical(tool: string, args: Record<string, unknown>): Record<string, unknown> {
  if (tool !== 'batch' || !Array.isArray(args.steps)) return args
  const steps = args.steps.map((step: unknown) => {
    if (!isRecord(step)) return step
    const renamed = RENAMED_STEPS.find(([from]) => from === step.op)
    if (renamed === undefined) return step
    const [, op, key, value] = renamed
    return { ...step, op, args: { ...(isRecord(step.args) ? step.args : {}), [key]: value } }
  })
  return { ...args, steps }
}

/** The args of a call to `tool` without the Python it runs: an `exec`'s `code`, and that of each `batch` step that runs `exec`. */
function withoutCode(tool: string, args: Record<string, unknown>): Record<string, unknown> {
  if (tool === 'exec') {
    const { code: _code, ...rest } = args
    return rest
  }
  if (tool === 'batch' && Array.isArray(args.steps)) {
    const steps = args.steps.map((step: unknown) => (isRecord(step) && step.op === 'exec' && isRecord(step.args) ? { ...step, args: withoutCode('exec', step.args) } : step))
    return { ...args, steps }
  }
  return args
}

/** The exporter options that would send a `file` export somewhere other than its `path`. */
const DESTINATIONS = ['filepath', 'filename', 'directory']

/** A `file` call, or a `batch` step of one, whose exporter options name their own destination. */
function overridden(tool: string, args: Record<string, unknown>): Refusal | null {
  const calls = tool === 'batch' && Array.isArray(args.steps) ? args.steps.flatMap((step: unknown) => (isRecord(step) && step.op === 'file' && isRecord(step.args) ? [step.args] : [])) : tool === 'file' ? [args] : []
  for (const call of calls) {
    const options = call.options
    const key = isRecord(options) ? DESTINATIONS.find((name) => name in options) : undefined
    if (key !== undefined) return { path: `options.${key}`, reason: 'it would write somewhere other than `path`; give the destination as `path` only' }
  }
  return null
}

/** The path strings of a call's file fields that always name a file, a `batch`'s steps included. */
function filePaths(tool: string, args: Record<string, unknown>): string[] {
  const of = (name: string, given: Record<string, unknown>): string[] =>
    (FILE_FIELDS[name] ?? []).flatMap(({ field, existing }) => (existing?.(given) === true ? [] : strings(given[field])))
  if (tool === 'batch' && Array.isArray(args.steps)) {
    return args.steps.flatMap((step: unknown) => (isRecord(step) && typeof step.op === 'string' && isRecord(step.args) ? of(step.op, step.args) : []))
  }
  return of(tool, args)
}

const strings = (value: unknown): string[] =>
  typeof value === 'string' ? [value] : Array.isArray(value) ? value.flatMap(strings) : isRecord(value) ? Object.values(value).flatMap(strings) : []

/**
 * A file path whose links lead to a file of another type. Blender picks an export's format from the path it gets, which
 * is where the links lead, so `part.stl` linked to `backing.obj` would be written as OBJ.
 */
function retyped(tool: string, args: Record<string, unknown>, project: string): Refusal | null {
  for (const value of filePaths(tool, args)) {
    if (/[/\\]$/.test(value)) continue
    const path = target(value, project)
    if (extname(resolve(path)).toLowerCase() !== extname(opened(path, { count: 0 })).toLowerCase()) {
      return { path: value, reason: 'it is a link to a file of another type; give the real path' }
    }
  }
  return null
}

/** The first string in a call to `tool` that leads out of `project`, or null when every one stays in. */
export function refusal(tool: string, args: Record<string, unknown>, project: string): Refusal | null {
  const override = overridden(tool, args)
  if (override !== null) return override
  const root = opened(realpathSync.native(project), { count: 0 })
  const walk = (value: unknown): Refusal | null => {
    if (typeof value === 'string') {
      const reason = outside(value, project, root)
      return reason === null ? null : { path: value, reason }
    }
    const items = Array.isArray(value) ? value : isRecord(value) ? Object.values(value) : []
    for (const item of items) {
      const found = walk(item)
      if (found !== null) return found
    }
    return null
  }
  // A path out of the folder is refused first, so the type check only follows links that stay in.
  return walk(withoutCode(tool, args)) ?? retyped(tool, args, project)
}

/**
 * The fields that name a file, by tool. Their paths go to Blender as the absolute path they lead to, so where a file
 * really went shows in the call. A field whose `existing` holds for a call can also name an image in the scene, so its
 * path is placed only when it names a file in the project.
 */
const always = () => true
const FILE_FIELDS: Record<string, readonly { field: string; existing?: (args: Record<string, unknown>) => boolean }[]> = {
  file: [{ field: 'path' }, { field: 'roots' }],
  bake: [{ field: 'output' }],
  render: [{ field: 'output' }],
  stage: [{ field: 'hdri', existing: always }],
  // A manifest's `path` is the file it writes. For `replace` it is the new image, which can be a scene image's name.
  material: [{ field: 'path', existing: (args) => args.action !== 'manifest' }, { field: 'textures', existing: always }],
}

/** A path of a call and the absolute path it went to Blender as. */
export interface Placed {
  from: string
  to: string
}

/**
 * The args of a call that `refusal` passed, with each path in a file field made absolute, and the paths it changed.
 * A trailing `/` stays, as Blender reads it as a folder.
 */
export function placed(tool: string, args: Record<string, unknown>, project: string): { args: Record<string, unknown>; moved: Placed[] } {
  const moved: Placed[] = []
  const place = (value: string, existing: boolean) => {
    const to = opened(target(value, project), { count: 0 }) + (/[/\\]$/.test(value) ? '/' : '')
    if ((existing && !existsSync(to)) || to === value) return value
    moved.push({ from: value, to })
    return to
  }
  const placeAll = (value: unknown, existing: boolean): unknown =>
    typeof value === 'string'
      ? place(value, existing)
      : Array.isArray(value)
        ? value.map((item) => placeAll(item, existing))
        : isRecord(value)
          ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, placeAll(item, existing)]))
          : value
  const ofTool = (name: string, given: Record<string, unknown>) => {
    const fields = FILE_FIELDS[name] ?? []
    const next = { ...given }
    for (const { field, existing } of fields) if (field in next) next[field] = placeAll(next[field], existing?.(given) === true)
    return next
  }
  if (tool === 'batch' && Array.isArray(args.steps)) {
    const steps = args.steps.map((step: unknown) =>
      isRecord(step) && typeof step.op === 'string' && isRecord(step.args) ? { ...step, args: ofTool(step.op, step.args) } : step,
    )
    return { args: { ...args, steps }, moved }
  }
  return { args: ofTool(tool, args), moved }
}
