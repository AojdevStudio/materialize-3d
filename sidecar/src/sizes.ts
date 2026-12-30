import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { arr, compile, lit, num, obj, opt, str, tuple } from '@earendil-works/pi-schema'
import { chatFolder } from './folder'
import type { Project, Size, Sizes } from './protocol'

const point = tuple([num(), num(), num()])
const size = obj({
  id: str({ pattern: '^[a-zA-Z][a-zA-Z0-9_-]*$', maxLength: 64 }),
  label: str({ pattern: '\\S', maxLength: 100 }),
  path: arr(str({ minLength: 1 }), { minItems: 1 }),
  unit: lit('mm'),
  min: num(), max: num(), step: num({ exclusiveMinimum: 0 }),
  points: opt(tuple([point, point])),
})
const manifest = compile(obj({ version: lit(1), sizes: arr(size, { minItems: 1 }) }))

export function fits({ min, max, step }: Pick<Size, 'min' | 'max' | 'step'>, value: number): boolean {
  if (value < min || value > max) return false
  const steps = (value - min) / step
  // Decimal steps such as 0.1 seldom divide exactly in binary.
  return Math.abs(steps - Math.round(steps)) <= 1e-8
}

function regular(folder: string, name: string) {
  const path = join(folder, name)
  return lstatSync(path, { throwIfNoEntry: false })?.isFile() && realpathSync.native(path) === path
}

function json(folder: string, name: string): unknown {
  if (!regular(folder, name)) throw new Error()
  return JSON.parse(readFileSync(join(folder, name), 'utf8'))
}

function parameter(params: unknown, path: string[]) {
  let parent = params
  for (const [index, key] of path.entries()) {
    if (typeof parent !== 'object' || parent === null || !Object.hasOwn(parent, key)) break
    const object = parent as Record<string, unknown>
    const value = object[key]
    if (index === path.length - 1 && typeof value === 'number') return { object, key, value }
    parent = value
  }
  throw new Error()
}

export function readSizes(projects: string, project: Project) {
  if (project.engine === 'blender') return { reason: 'Blender designs do not support adjustable sizes yet.' }
  try {
    const folder = chatFolder(projects, project.id)
    if (typeof folder === 'string' || !regular(folder.real, 'sizes.json')) return { reason: 'This design has no adjustable sizes.' }
    if (!regular(folder.real, 'build/model.py')) return { reason: 'The script to rebuild this design is missing.' }
    const input = json(folder.real, 'sizes.json')
    if (!manifest.check(input)) return { reason: 'The size definitions in sizes.json are invalid.' }
    const params = json(folder.real, 'params.json')
    const ids = new Set<string>()
    const paths = new Set<string>()
    const sizes: Size[] = []
    for (const item of input.sizes) {
      const path = JSON.stringify(item.path)
      const { value } = parameter(params, item.path)
      if (ids.has(item.id) || paths.has(path) || item.min >= item.max || !fits(item, item.max) || !fits(item, value)) {
        return { reason: 'Each size needs its own number and a valid range and step.' }
      }
      ids.add(item.id)
      paths.add(path)
      sizes.push({ ...item, value })
    }
    return { folder: folder.real, sizes, params }
  } catch {
    return { reason: 'The sizes could not be read from sizes.json and params.json.' }
  }
}

export function getSizes(projects: string, project: Project): Sizes {
  const read = readSizes(projects, project)
  return read.reason === undefined ? { sizes: read.sizes } : { sizes: [], reason: read.reason }
}
