import { Box3, BufferAttribute, BufferGeometry, Group, Matrix4, Mesh, Vector3, type Material, type Object3D } from 'three'
import { unzipSync } from 'three/examples/jsm/libs/fflate.module.js'

// The phone's reading of a 3MF, for a screen people print by. three's ThreeMFLoader keys shapes by id alone, so ids
// that repeat across the files of a split 3MF, as Bambu Studio splits them, overwrite each other. It also draws what
// is never printed. The Mac's viewer still uses it.

export type PrintPart = {
  name: string
  object: Object3D
  /** Where the part lies on the plate, on the printer's axes, in the file's unit. */
  box: Box3
  /** Its width, depth and height in the file's unit, unless this reading cannot be sure of them. */
  size?: Vector3
}

export type PrintModel = {
  object: Group
  parts: PrintPart[]
  /** Millimetres per unit of the file, unless this reading cannot be sure of it. */
  unit?: number
  /** The size of all parts as they lie together. Parts on separate plates are never together. */
  size?: Vector3
}

const millimetres = new Map([
  ['micron', 0.001], ['millimeter', 1], ['centimeter', 10], ['inch', 25.4], ['foot', 304.8], ['meter', 1000],
])

const PRODUCTION = 'http://schemas.microsoft.com/3dmanufacturing/production/2015/06'
/** Extensions that change no shape this reading draws. Any other one a file requires may, so it gets no size. */
const READ = new Set([PRODUCTION, 'http://schemas.microsoft.com/3dmanufacturing/material/2015/02'])
/** Objects that guide the printer and are no part of the design. */
const NOT_A_PART = new Set(['support', 'solidsupport', 'other'])

const damaged = () => new Error('This 3MF is damaged.')
/** The elements called `name` under `node`, whatever prefix the file gives them. */
const all = (node: Element | Document, name: string) => [...node.getElementsByTagNameNS('*', name)]
const children = (node: Element, name: string) => [...node.children].filter((child) => child.localName === name)
/** Part names in a zip differ only in case and a leading slash from the names that point at them. */
const partName = (name: string) => name.replace(/^\/+/, '').toLowerCase()

/** How far the ends of a part may stray, in millimetres, while it still counts as square to the axes. No size shows it. */
const STRAY = 0.01

/**
 * Whether a piece stands square to the axes, by quarter turns, mirrors and scales alone. A file writes its numbers
 * rounded, so this measures how far its lean carries across the whole part, `span`. Both are in the file's unit.
 */
function square(piece: Mesh, span: Vector3, stray: number) {
  const e = piece.matrixWorld.elements
  const along = new Set<number>()
  const strays = [0, 0, 0]
  for (const axis of [0, 4, 8]) {
    const column = [e[axis], e[axis + 1], e[axis + 2]].map(Math.abs)
    const longest = Math.max(...column)
    if (longest === 0) return false
    const main = column.indexOf(longest)
    along.add(main)
    column.forEach((value, row) => { if (row !== main) strays[row] += (value / longest) * span.getComponent(main) })
  }
  return along.size === 3 && Math.max(...strays) <= stray
}

function place(object: Object3D, matrix: Matrix4) {
  // Set whole, so a skew survives. Object3D's position, turn and scale cannot hold one.
  object.matrixAutoUpdate = false
  object.matrix.copy(matrix)
  object.matrixWorldNeedsUpdate = true
}

/** The box around a part as it stands, and whether each piece is square in it. Only a turned one needs every vertex walked. */
function standing(part: Object3D, stray: number) {
  part.updateMatrixWorld(true)
  const box = new Box3().setFromObject(part)
  const span = box.getSize(new Vector3())
  let upright = true
  part.traverse((node) => { upright &&= !(node instanceof Mesh) || square(node, span, stray) })
  return { upright, box: upright ? box : new Box3().setFromObject(part, true) }
}

/**
 * `matrix` with its turn about the printer's upright axis undone. The longest of the sides that lie flat tells the turn,
 * since rounding turns a short one further. The first of them then runs along the width.
 */
function straightened(matrix: Matrix4) {
  const e = matrix.elements
  const flat = [0, 4, 8]
    .map((axis) => ({ length: Math.hypot(e[axis], e[axis + 1]), angle: Math.atan2(e[axis + 1], e[axis]), rise: Math.abs(e[axis + 2]) }))
    .filter(({ length, rise }) => length > rise)
  if (flat.length === 0) return matrix
  const { angle } = flat.reduce((longest, side) => (side.length > longest.length ? side : longest))
  const quarter = Math.PI / 2
  return new Matrix4().makeRotationZ(-angle - Math.round((flat[0].angle - angle) / quarter) * quarter).multiply(matrix)
}

/**
 * The width, depth and height a part prints with, or nothing when nobody can be sure. Bambu Studio turns a long part on
 * the plate by any angle to fit it, and the box around that is not the part's size. So the part is measured as it lies
 * and with that turn undone, and the tighter box is its size. Such a turn never changes the height. A part that leans,
 * or is skewed, or whose pieces are each turned, has no width, depth and height of its own. The caller places the part
 * again after this.
 */
function sizeOf(part: Object3D, matrix: Matrix4, stray: number) {
  const [lies, straight] = [matrix, straightened(matrix)].map((placed) => {
    place(part, placed)
    const { upright, box } = standing(part, stray)
    return { upright, size: box.getSize(new Vector3()) }
  })
  if (!lies.upright && !straight.upright) return
  // Two boxes can cover the same area. Then a part square to the plate reads as it lies, and any other in its own frame.
  const [first, other] = lies.upright ? [lies.size, straight.size] : [straight.size, lies.size]
  return other.x * other.y < first.x * first.y * 0.999 ? other : first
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

/** Bambu Studio's and PrusaSlicer's own settings: part names, plates, and volumes that cut into a part. */
function slicerSettings(read: (name: string) => Element | undefined, text: (name: string) => string | undefined) {
  const names = new Map<string, string>()
  const cut = new Set<string>()
  /** The plate each copy of an object stands on, by object id and copy number. */
  const plates = new Map<string, number>()
  let unsure = false
  try {
    const config = read('Metadata/model_settings.config')
    const value = (node: Element, key: string) =>
      children(node, 'metadata').find((data) => data.getAttribute('key') === key)?.getAttribute('value') ?? undefined
    for (const object of config ? children(config, 'object') : []) {
      const id = object.getAttribute('id') ?? ''
      const name = value(object, 'name')?.trim()
      if (name) names.set(id, name)
      if (children(object, 'part').some((part) => part.getAttribute('subtype') === 'negative_part')) cut.add(id)
    }
    for (const [plate, node] of (config ? children(config, 'plate') : []).entries()) {
      for (const instance of children(node, 'model_instance')) {
        plates.set(`${value(instance, 'object_id')} ${value(instance, 'instance_id')}`, plate)
      }
    }
  } catch {
    unsure = true
  }
  // PrusaSlicer keeps its modifiers inside the part's own mesh, so their triangles cannot be left out of its box.
  unsure ||= /NegativeVolume|ParameterModifier|SupportBlocker|SupportEnforcer/.test(text('Metadata/Slic3r_PE_model.config') ?? '')
  // PrusaSlicer lays its beds side by side in one build, and writes one element a bed with none around them. No XML
  // parser takes that, so the bed numbers are read from the text.
  const beds = text('Metadata/Prusa_Slicer_wipe_tower_information.xml')?.matchAll(/\bbed_idx="(\d+)"/g) ?? []
  const severalBeds = new Set(Array.from(beds, (bed) => bed[1])).size > 1
  const laidOut = ['Metadata/model_settings.config', 'Metadata/Slic3r_PE_model.config'].some((name) => text(name) !== undefined)
  return { names, cut, plates, severalBeds, laidOut, unsure }
}

/** Reads the parts a 3MF prints: what lies where, and how large each is. */
export function readPrintModel(data: ArrayBuffer, material: Material): PrintModel {
  // Through the zip's central directory, and only the XML read here: the G-code and pictures stay packed.
  const files = new Map(
    Object.entries(unzipSync(new Uint8Array(data), { filter: ({ name }) => /\.(rels|model|config)$|wipe_tower_information\.xml$/i.test(name) }))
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

  let unsure = false
  let rootUnit: number | undefined
  const models = new Map<string, { root: Element; objects: Map<string, Element> }>()
  function model(path: string) {
    let found = models.get(path)
    if (found) return found
    const root = xml(path) ?? fail()
    // The parsed tree holds it all now.
    files.delete(path)
    const unit = millimetres.get(root.getAttribute('unit') ?? 'millimeter')
    if (path === rootPath) rootUnit = unit
    else if (unit !== rootUnit) unsure = true
    for (const prefix of (root.getAttribute('requiredextensions') ?? '').split(/\s+/).filter(Boolean)) {
      if (!READ.has(root.lookupNamespaceURI(prefix) ?? '')) unsure = true
    }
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
  const settings = slicerSettings(xml, text)
  const stray = STRAY / (rootUnit ?? 1)
  const group = new Group()
  const parts: PrintPart[] = []
  const stoodOn = new Set<number | undefined>()
  const copies = new Map<string, number>()
  for (const item of children(root, 'build').flatMap((build) => children(build, 'item'))) {
    const id = item.getAttribute('objectid') ?? ''
    const copy = copies.get(id) ?? 0
    copies.set(id, copy + 1)
    if (item.getAttribute('printable') === '0') continue
    const found = target(item, rootPath)
    const object = shape(found)
    if (!object) continue
    const matrix = transformOf(item)
    const size = settings.cut.has(id) ? undefined : sizeOf(object, matrix, stray)
    place(object, matrix)
    group.add(object)
    stoodOn.add(settings.plates.get(`${id} ${copy}`))
    const { box } = standing(object, stray)
    // What a slicer's project keeps under the bed is not printed, so the part's box is then larger than what comes off
    // the printer. A part in any other file is put on the bed when a slicer opens it.
    const sunk = settings.laidOut && box.min.z < -stray
    parts.push({ name: settings.names.get(id) ?? found.object.getAttribute('name')?.trim() ?? '', object, box, size: sunk ? undefined : size })
  }
  if (parts.length === 0) throw new Error('This 3MF holds no shapes the viewer can read.')

  nameParts(parts)
  // Where Bambu Studio names its plates, parts lie together only when every one of them stands on the same plate.
  const onePlate = !settings.severalBeds && (settings.plates.size === 0 || (stoodOn.size === 1 && !stoodOn.has(undefined)))
  const together = () => parts.reduce((box, part) => box.union(part.box), new Box3()).getSize(new Vector3())
  const size = parts.length === 1 ? parts[0].size
    : onePlate && parts.every((part) => part.size) ? together() : undefined
  return { object: group, parts, unit: unsure || settings.unsure ? undefined : rootUnit, size }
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
