import { Triangle, Vector3 } from 'three'
import { zipSync } from 'three/examples/jsm/libs/fflate.module.js'

type Ring = [radius: number, height: number, rib?: number, turn?: number]
type Shape = { vertices: Vector3[]; faces: [number, number, number][] }

/** Follow the cross section from underneath, up the outside and back down the inside.
 * An opening at the base joins the two ends. A solid floor ends each at a single vertex. */
function vessel(ribs: number, profile: Ring[]): Shape {
  const vertices: Vector3[] = []
  const faces: Shape['faces'] = []
  const count = Math.max(64, ribs * 4)
  const rings = profile.map(([radius, z, rib = 0, turn = 0]) => {
    const first = vertices.length
    for (let i = 0; i < (radius ? count : 1); i++) {
      const phase = i * Math.PI * 2 / count
      const angle = phase + turn
      const r = radius + rib * (Math.cos(ribs * phase) - 1) / 2
      vertices.push(new Vector3(r * Math.cos(angle), r * Math.sin(angle), z))
    }
    return (i: number) => radius ? first + i % count : first
  })
  for (let j = 0; j < rings.length; j++) {
    const lower = rings[j]
    const upper = rings[(j + 1) % rings.length]
    for (let i = 0; i < count; i++) {
      const a = lower(i), b = lower(i + 1), c = upper(i + 1), d = upper(i)
      if (a !== b) faces.push([a, b, c])
      if (c !== d) faces.push([a, c, d])
    }
  }
  return { vertices, faces }
}

function stl({ vertices, faces }: Shape) {
  const bytes = new Uint8Array(84 + faces.length * 50)
  const view = new DataView(bytes.buffer)
  view.setUint32(80, faces.length, true)
  let at = 84
  const normal = new Vector3()
  for (const [a, b, c] of faces) {
    Triangle.getNormal(vertices[a], vertices[b], vertices[c], normal)
    for (const point of [normal, vertices[a], vertices[b], vertices[c]]) {
      view.setFloat32(at, point.x, true)
      view.setFloat32(at + 4, point.y, true)
      view.setFloat32(at + 8, point.z, true)
      at += 12
    }
    at += 2
  }
  return bytes
}

/** A Core 3MF assembly. The planter rests on the saucer's 4 mm floor. */
function assembly(planter: Shape, saucer: Shape) {
  function object(id: number, name: string, shape: Shape) {
    const vertices = shape.vertices.map(({ x, y, z }) => `<vertex x="${x.toFixed(5)}" y="${y.toFixed(5)}" z="${z}"/>`).join('')
    const faces = shape.faces.map(([a, b, c]) => `<triangle v1="${a}" v2="${b}" v3="${c}"/>`).join('')
    return `<object id="${id}" type="model" name="${name}"><mesh><vertices>${vertices}</vertices><triangles>${faces}</triangles></mesh></object>`
  }
  const encode = (xml: string) => new Uint8Array(new TextEncoder().encode(xml))
  return zipSync({
    '[Content_Types].xml': encode(`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>
    </Types>`),
    '_rels/.rels': encode(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="model" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel" Target="/3D/3dmodel.model"/>
    </Relationships>`),
    '3D/3dmodel.model': encode(`<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
      <resources>${object(1, 'Planter', planter)}${object(2, 'Saucer', saucer)}</resources>
      <build><item objectid="1" transform="1 0 0 0 1 0 0 0 1 0 0 4"/><item objectid="2"/></build>
    </model>`),
  }, { level: 1 })
}

function file(rel: string, data: Uint8Array) {
  // A whole STL can exceed the argument limit of String.fromCharCode.
  let binary = ''
  for (let i = 0; i < data.length; i += 8192) binary += String.fromCharCode(...data.subarray(i, i + 8192))
  const type = rel.endsWith('.3mf') ? '3mf' : 'stl'
  return { rel, size: data.length, url: `data:model/${type};base64,${btoa(binary)}#/${rel}` }
}

export function sampleModels() {
  const spiral = Array.from({ length: 25 }, (_, i): Ring => [48 + i / 2, 4 + i * 3.5, 3, i * Math.PI / 144])
  const planter = vessel(36, [[5, 0], [44, 0], ...spiral, [54, 88, 0, Math.PI / 6], [42, 6, 0, Math.PI / 6], [5, 6]])
  const saucer = vessel(0, [[0, 0], [52, 0], [56, 2], [60, 11], [60, 14], [57, 14], [53, 4], [0, 4]])
  const vase = vessel(16, [
    [0, 0], [25, 0], [34, 10, 2, -0.1], [40, 24, 3, -0.2], [42, 40, 3, -Math.PI / 8],
    [41, 52, 3, -0.5], [36, 66, 3, -0.6], [26, 80, 2, -0.7], [19, 92, 1, -0.75], [19, 96, 0, -0.75],
    [16, 96, 0, -0.75], [16, 91, 0, -0.75], [22, 78, 0, -0.7], [31, 64, 0, -0.6], [36, 51, 0, -0.5],
    [37, 40, 0, -0.4], [35, 25, 0, -0.3], [29, 12, 0, -0.2], [23, 4], [0, 4],
  ])
  const cup = vessel(16, [[0, 0], [35, 0], [38, 3, 2], [38, 100, 2], [33, 100], [33, 5], [0, 5]])
  const bowl = vessel(32, [
    [0, 0], [33, 0], [49, 6, 2], [62, 17, 3], [70, 31, 3], [72, 44, 3], [72, 48, 3],
    [66, 48], [65, 34], [58, 21], [46, 11], [32, 5], [0, 5],
  ])
  thumbnails({
    planter: [{ ...planter, vertices: planter.vertices.map((v) => new Vector3(v.x, v.y, v.z + 4)) }, saucer],
    vase: [vase], cup: [cup], bowl: [bowl],
  })
  return {
    planter: [file('planter.3mf', assembly(planter, saucer)), file('planter.stl', stl(planter)), file('saucer.stl', stl(saucer))],
    vase: [file('vase.stl', stl(vase))],
    cup: [file('cup.stl', stl(cup))],
    bowl: [file('bowl.stl', stl(bowl))],
  }
}

const pictures = new Map<string, string>()
export const samplePicture = (id: string) => pictures.get(id)

/** Reuse one 2D surface to shade the actual triangles for the list. No WebGL context per tile. */
function thumbnails(shapes: Record<string, Shape[]>) {
  if (typeof CanvasRenderingContext2D === 'undefined') return
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 384
  const pen = canvas.getContext('2d')
  if (!pen) return
  const light = new Vector3(-0.6, -0.4, 0.7).normalize()
  const eye = new Vector3(0, -0.88, 0.475).normalize()
  for (const [id, parts] of Object.entries(shapes)) {
    const points = parts.flatMap((part) => part.vertices)
    const top = Math.max(...points.map((v) => v.z))
    const scale = 340 / Math.max(top * 1.26, 2 * Math.max(...points.map((v) => v.x)))
    pen.clearRect(0, 0, 384, 384)
    const faces = parts.flatMap(({ vertices, faces }) => faces.map(([i, j, k]) => {
      const a = vertices[i], b = vertices[j], c = vertices[k]
      const normal = Triangle.getNormal(a, b, c, new Vector3())
      return { a, b, c, normal, depth: a.y + b.y + c.y }
    }))
    for (const { a, b, c, normal } of faces.sort((p, q) => q.depth - p.depth)) {
      if (normal.dot(eye) <= 0) continue
      const shade = Math.round(182 + 68 * normal.dot(light))
      pen.fillStyle = pen.strokeStyle = `rgb(${shade + 4},${shade},${shade - 8})`
      pen.beginPath()
      for (const { x, y, z } of [a, b, c]) pen.lineTo(192 + x * scale, 192 - (y * eye.z - (z - top / 2) * eye.y) * scale)
      pen.closePath()
      pen.stroke()
      pen.fill()
    }
    pictures.set(id, canvas.toDataURL())
  }
}
