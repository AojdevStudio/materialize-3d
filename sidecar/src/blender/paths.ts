/**
 * The project folder rule for Blender calls, the one the file tools follow: a path that leads out of the folder is
 * refused before the call reaches Blender.
 *
 * Every string in a call is read as a path, at any depth, so the steps inside a `batch`, the free-form values of `set`
 * and `render`, and fields a later server adds are all covered without a list of which fields hold paths. A string
 * that is not a path, such as an object name, reads as a name in the project folder and passes. The Python an `exec`
 * runs is code, not a path, and is not read: like the `run` tool's scripts, it can still write where it likes.
 */
import { lstatSync, readlinkSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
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
 * Where a string of a call leads when Blender reads it as a path: `//` starts at the .blend's folder, which is in the
 * project, `~` at the home folder, and any other relative path at the project folder, where Blender runs.
 */
function target(value: string, project: string): string {
  if (value.startsWith('//')) return `${project}/${value.slice(2)}`
  if (value === '~' || value.startsWith('~/')) return `${homedir()}/${value.slice(1)}`
  return isAbsolute(value) ? value : `${project}/${value}`
}

/**
 * Why `value` leads out of the project folder whose real path is `root`, or null when it stays in. Blender code reads
 * a `..` two ways: the system takes it from where the links before it lead, and Python's path helpers drop it with the
 * name before it. A path stays in only when it does both ways.
 */
function outside(value: string, project: string, root: string): string | null {
  if (value.includes('\0')) return 'it holds a NUL character'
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

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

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

/** The first string in a call to `tool` that leads out of `project`, or null when every one stays in. */
export function refusal(tool: string, args: Record<string, unknown>, project: string): Refusal | null {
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
  return walk(withoutCode(tool, args))
}
