import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { arr, compile, lit, num, obj, opt, str, tuple } from '@earendil-works/pi-schema'
import { chatFolder } from './folder'
import type { Project, Size, Sizes } from './protocol'

const point = tuple([num(), num(), num()])
const size = obj(
  {
    id: str({ pattern: '^[a-zA-Z][a-zA-Z0-9_-]*$', maxLength: 64 }),
    label: str({ pattern: '\\S', maxLength: 100 }),
    path: arr(str({ minLength: 1 }), { minItems: 1 }),
    unit: lit('mm'),
    min: num(),
    max: num(),
    step: num({ exclusiveMinimum: 0 }),
    points: opt(tuple([point, point])),
  },
  { open: true },
)
const manifest = compile(obj({ version: lit(1), sizes: arr(size, { minItems: 1 }) }, { open: true }))
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const POINT_TOLERANCE_MM = 0.05

function inRange({ min, max }: Pick<Size, 'min' | 'max'>, value: number): boolean {
  return Number.isFinite(value) && value >= min && value <= max
}

function fits({ min, max, step }: Pick<Size, 'min' | 'max' | 'step'>, value: number): boolean {
  if (!inRange({ min, max }, value)) return false
  const steps = (value - min) / step
  // Decimal steps such as 0.1 seldom divide exactly in binary.
  return Number.isSafeInteger(Math.round(steps)) && Math.abs(steps - Math.round(steps)) <= 1e-8
}

function regular(folder: string, name: string) {
  const path = join(folder, name)
  return lstatSync(path, { throwIfNoEntry: false })?.isFile() && realpathSync.native(path) === path
}

function json(folder: string, name: string): unknown {
  if (!regular(folder, name) || lstatSync(join(folder, name)).size > 1024 * 1024) throw new Error()
  return JSON.parse(readFileSync(join(folder, name), 'utf8'))
}

function parameter(params: unknown, path: string[]) {
  let parent = params
  for (const [index, key] of path.entries()) {
    if (FORBIDDEN_KEYS.has(key) || typeof parent !== 'object' || parent === null || !Object.hasOwn(parent, key)) break
    if (Array.isArray(parent) && key === 'length') break
    const object = parent as Record<string, unknown>
    const value = object[key]
    if (index === path.length - 1 && typeof value === 'number') return { object, key, value }
    parent = value
  }
  throw new Error()
}

function readSizes(projects: string, project: Project) {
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
      const steps = Math.round((item.max - item.min) / item.step)
      if (ids.has(item.id) || paths.has(path) || steps < 1 || !fits(item, item.max) || !inRange(item, value)) {
        return { reason: 'Each size needs its own number and a valid range and step.' }
      }
      ids.add(item.id)
      paths.add(path)
      const { id, label, path: keys, unit, min, max, step, points } = item
      sizes.push({ id, label, path: keys, unit, min, max, step, ...(points === undefined ? {} : { points }), value })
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

export function changedSizes(projects: string, project: Project, values: Record<string, number>) {
  const read = readSizes(projects, project)
  if (read.reason !== undefined) return read
  const { params, sizes, folder } = read
  let changed = false
  for (const [id, value] of Object.entries(values)) {
    const item = sizes.find((s) => s.id === id)
    if (!item) return { reason: 'This size is no longer adjustable. Open the sizes again.' }
    if (value === item.value) continue
    if (!fits(item, value)) return { reason: `Choose ${item.label} between ${item.min} and ${item.max} mm in steps of ${item.step} mm.` }
    const { object, key } = parameter(params, item.path)
    object[key] = value
    item.value = value
    changed = true
  }
  if (!changed) return { reason: 'Choose a different size first.' }
  return { folder, sizes, params: JSON.stringify(params, null, 2) + '\n' }
}

/** Keep only measurement points the rebuilt model still supports. The script cannot change the allowed ranges. */
export function rebuiltSizes(stage: string, sizes: Size[], params: string, rewritten = true): Size[] {
  if (!regular(stage, 'params.json') || readFileSync(join(stage, 'params.json'), 'utf8') !== params) {
    throw new Error('The build changed its inputs.')
  }
  if (!rewritten) return sizes.map(({ points, ...item }) => item)
  let input: unknown
  try {
    input = json(stage, 'sizes.json')
  } catch {
    throw new Error('The build produced invalid size definitions.')
  }
  if (!manifest.check(input)) throw new Error('The build produced invalid size definitions.')
  return sizes.map(({ points, ...item }) => {
    const fresh = input.sizes.find((s) => s.id === item.id)?.points
    if (!fresh) return item
    const [[x, y, z], [u, v, w]] = fresh
    const distance = Math.hypot(x - u, y - v, z - w)
    return Math.abs(distance - item.value) <= POINT_TOLERANCE_MM ? { ...item, points: fresh } : item
  })
}
