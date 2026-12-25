import { Box3, BufferAttribute, BufferGeometry, Group, Matrix4, Mesh, type Material, type Object3D } from 'three'
import { unzipSync } from 'three/examples/jsm/libs/fflate.module.js'

// The phone's reading of a 3MF, for a screen people print by. three's ThreeMFLoader keys shapes by id alone, so ids
// that repeat across the files of a split 3MF, as Bambu Studio splits them, overwrite each other. It also draws what
// is never printed. The Mac's viewer still uses it.

export type PrintPart = {
  name: string
  object: Object3D
  box: Box3
}

export type PrintModel = {
  object: Group
  parts: PrintPart[]
}

const PRODUCTION = 'http://schemas.microsoft.com/3dmanufacturing/production/2015/06'
/** Objects that guide the printer and are no part of the design. */
const NOT_A_PART = new Set(['support', 'solidsupport', 'other'])

const damaged = () => new Error('This 3MF is damaged.')
/** The elements called `name` under `node`, whatever prefix the file gives them. */
const all = (node: Element | Document, name: string) => [...node.getElementsByTagNameNS('*', name)]
const children = (node: Element, name: string) => [...node.children].filter((child) => child.localName === name)
/** Part names in a zip differ only in case and a leading slash from the names that point at them. */
const partName = (name: string) => name.replace(/^\/+/, '').toLowerCase()

function place(object: Object3D, matrix: Matrix4) {
  // Set whole, so a skew survives. Object3D's position, turn and scale cannot hold one.
  object.matrixAutoUpdate = false
  object.matrix.copy(matrix)
  object.matrixWorldNeedsUpdate = true
}

function transformOf(node: Element) {
  const text = node.getAttribute('transform')?.trim()
  if (!text) return new Matrix4()
  const t = text.split(/\s+/).map(Number)
  if (t.length !== 12 || !t.every(place32)) throw damaged()
  return new Matrix4().set(t[0], t[3], t[6], t[9], t[1], t[4], t[7], t[10], t[2], t[5], t[8], t[11], 0, 0, 0, 1)
}

/** Whether a number is a place at all in the 32 bits the graphics card keeps. */
const place32 = (value: number) => Number.isFinite(Math.fround(value))

/** A count as XML writes it. A missing one is no count, not zero. */
function whole(text: string | null) {
  if (!/^\s*\+?\d+\s*$/.test(text ?? '')) throw damaged()
  return Number(text)
}

function geometryOf(mesh: Element) {
  const vertices = all(mesh, 'vertex')
  const triangles = all(mesh, 'triangle')
  if (triangles.length === 0) return
  // Only the corners a triangle uses, so a stray vertex cannot widen the box.
  const used = new Map<number, number>()
  const positions: number[] = []
  const index = new Uint32Array(triangles.length * 3)
  triangles.forEach((triangle, i) => {
    ;['v1', 'v2', 'v3'].forEach((name, corner) => {
      const at = whole(triangle.getAttribute(name))
      let next = used.get(at)
      if (next === undefined) {
        const vertex = vertices[at]
        if (!vertex) throw damaged()
        next = used.size
        used.set(at, next)
        for (const axis of ['x', 'y', 'z']) {
          const value = parseFloat(vertex.getAttribute(axis) ?? '')
          if (!place32(value)) throw damaged()
          positions.push(value)
        }
      }
      index[i * 3 + corner] = next
    })
  })
  // With no normals, three shades each face flat.
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3))
  geometry.setIndex(new BufferAttribute(index, 1))
  return geometry
}

function partNames(read: (name: string) => Element | undefined) {
  const names = new Map<string, string>()
  // The model is still usable if its optional slicer settings are damaged.
  let config
  try {
    config = read('Metadata/model_settings.config')
  } catch {
    return names
  }
  for (const object of config ? children(config, 'object') : []) {
    const id = object.getAttribute('id') ?? ''
    const name = children(object, 'metadata').find((data) => data.getAttribute('key') === 'name')?.getAttribute('value')?.trim()
    if (name) names.set(id, name)
  }
  return names
}

export function readPrintModel(data: ArrayBuffer, material: Material): PrintModel {
  // Through the zip's central directory, and only the XML: the G-code and pictures stay packed.
  const files = new Map(
    Object.entries(unzipSync(new Uint8Array(data), { filter: ({ name }) => /\.(rels|model|config)$/i.test(name) }))
      .map(([name, bytes]) => [partName(name), bytes]),
  )
  const decoder = new TextDecoder()
  const text = (name: string) => {
    const bytes = files.get(partName(name))
    return bytes && decoder.decode(bytes)
  }
  const xml = (name: string) => {
    const source = text(name)
    if (source === undefined) return
    const document = new DOMParser().parseFromString(source, 'application/xml')
    if (document.getElementsByTagName('parsererror').length > 0) throw damaged()
    return document.documentElement
  }

  const relationships = all(xml('_rels/.rels') ?? fail(), 'Relationship').filter((r) => /\.model$/i.test(r.getAttribute('Target') ?? ''))
  const main = relationships.find((r) => r.getAttribute('Type')?.endsWith('/3dmodel')) ?? relationships[0]
  const rootPath = partName(main?.getAttribute('Target') ?? fail())

  const models = new Map<string, { root: Element; objects: Map<string, Element> }>()
  function model(path: string) {
    let found = models.get(path)
    if (found) return found
    const root = xml(path) ?? fail()
    // The parsed tree holds it all now.
    files.delete(path)
    found = { root, objects: new Map(all(root, 'object').map((object) => [object.getAttribute('id') ?? '', object])) }
    models.set(path, found)
    return found
  }

  const geometries = new Map<Element, BufferGeometry | undefined>()
  const building = new Set<Element>()
  /** The object a `<component>` or `<item>` points at, in this file or the one its `p:path` names. */
  function target(node: Element, from: string) {
    const linked = node.getAttributeNS(PRODUCTION, 'path')
    const path = linked ? partName(linked) : from
    const object = model(path).objects.get(node.getAttribute('objectid') ?? '') ?? fail()
    return { path, object }
  }
  /** A fresh node for one object, or nothing when it prints nothing. */
  function shape({ path, object }: { path: string; object: Element }): Object3D | undefined {
    if (NOT_A_PART.has(object.getAttribute('type') ?? 'model')) return
    const [mesh] = children(object, 'mesh')
    if (mesh) {
      if (!geometries.has(object)) geometries.set(object, geometryOf(mesh))
      const geometry = geometries.get(object)
      return geometry && new Mesh(geometry, material)
    }
    if (building.has(object)) throw damaged()
    building.add(object)
    const group = new Group()
    for (const component of children(object, 'components').flatMap((list) => children(list, 'component'))) {
      const child = shape(target(component, path))
      if (!child) continue
      place(child, transformOf(component))
      group.add(child)
    }
    building.delete(object)
    return group.children.length > 0 ? group : undefined
  }

  const root = model(rootPath).root
  const names = partNames(xml)
  const group = new Group()
  const parts: PrintPart[] = []
  for (const item of children(root, 'build').flatMap((build) => children(build, 'item'))) {
    const id = item.getAttribute('objectid') ?? ''
    if (item.getAttribute('printable') === '0') continue
    const found = target(item, rootPath)
    const object = shape(found)
    if (!object) continue
    place(object, transformOf(item))
    group.add(object)
    const name = names.get(id) ?? found.object.getAttribute('name')?.trim() ?? ''
    parts.push({ name, object, box: new Box3().setFromObject(object, true) })
  }
  if (parts.length === 0) throw new Error('This 3MF holds no shapes the viewer can read.')

  nameParts(parts)
  return { object: group, parts }
}

function fail(): never {
  throw damaged()
}

/** Names a part that has none, and numbers the ones that share a name, so each button says which it picks. */
function nameParts(parts: PrintPart[]) {
  parts.forEach((part, i) => { part.name ||= `Part ${i + 1}` })
  const names = parts.map((part) => part.name)
  const shared = new Set(names.filter((name, i) => names.indexOf(name) !== i))
  const taken = new Set(names.filter((name) => !shared.has(name)))
  for (const part of parts.filter((part) => shared.has(part.name))) {
    let n = 1
    while (taken.has(`${part.name} ${n}`)) n++
    part.name = `${part.name} ${n}`
    taken.add(part.name)
  }
}
