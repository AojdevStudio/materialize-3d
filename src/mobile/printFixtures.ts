/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { Zip, ZipDeflate, ZipPassThrough, zipSync } from 'three/examples/jsm/libs/fflate.module.js'

// Small 3MF files for tests, each built to show one thing a real file does.

const encode = (text: string) => new Uint8Array(new TextEncoder().encode(text))

/** A real Bambu Studio 02.08.02.61 file, cut down to the XML the viewer reads. */
export const fixture = (name: string) => new Uint8Array(readFileSync(resolve(__dirname, 'fixtures', name)))

/** A tetrahedron whose bounding box has these sides. */
export function box(x: number, y: number, z: number) {
  const corners = [[0, 0, 0], [x, 0, 0], [0, y, 0], [0, 0, z]]
  const faces = [[0, 2, 1], [0, 1, 3], [0, 3, 2], [1, 2, 3]]
  return `<mesh><vertices>${corners.map(([x, y, z]) => `<vertex x="${x}" y="${y}" z="${z}"/>`).join('')}</vertices>` +
    `<triangles>${faces.map(([a, b, c]) => `<triangle v1="${a}" v2="${b}" v3="${c}"/>`).join('')}</triangles></mesh>`
}
export const object = (id: number, shape: string, attributes = '') => `<object id="${id}" ${attributes}>${shape}</object>`
export const item = (id: number, transform = '', attributes = '') =>
  `<item objectid="${id}" ${transform && `transform="${transform}"`} ${attributes}/>`

type PrintFile = {
  unit?: string
  /** Attributes of each model's opening tag. */
  root?: string
  objects: string[]
  items: string[]
  /** Objects of the other model files a split 3MF holds. */
  parts?: Record<string, string[]>
  extra?: Record<string, string>
}

function entries({ unit = 'millimeter', root = '', objects, items, parts = {}, extra = {} }: PrintFile) {
  const model = (objects: string[], build: string) =>
    `<model unit="${unit}" ${root} xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources>${objects.join('')}</resources>${build}</model>`
  const files: Record<string, string> = {
    '_rels/.rels': '<Relationships><Relationship Id="model" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel" Target="/3D/3dmodel.model"/></Relationships>',
    ...extra,
    '3D/3dmodel.model': model(objects, `<build>${items.join('')}</build>`),
  }
  for (const [path, objects] of Object.entries(parts)) files[path] = model(objects, '')
  return Object.fromEntries(Object.entries(files).map(([name, text]) => [name, encode(text)]))
}

export const printFile = (file: PrintFile) => zipSync(entries(file))

export type Flaw = 'data descriptors' | 'a rooted rels name' | 'an upper-case model name' | 'zip signatures before the model'

/** A zip written without knowing each entry's length ahead, as Bambu Studio writes it: the sizes follow the data. */
function streamed(files: Record<string, Uint8Array>, stored?: Uint8Array) {
  const chunks: Uint8Array[] = []
  const zip = new Zip((error, chunk) => {
    if (error) throw error
    chunks.push(chunk)
  })
  const add = (entry: ZipDeflate | ZipPassThrough, data: Uint8Array) => {
    zip.add(entry)
    entry.push(data, true)
  }
  if (stored) add(new ZipPassThrough('Metadata/nested.zip'), stored)
  for (const [name, data] of Object.entries(files)) add(new ZipDeflate(name), data)
  zip.end()
  return new Uint8Array(chunks.flatMap((chunk) => [...chunk]))
}

/** A valid file that a scan from the front of the zip could misread. */
export function flawed(flaw: Flaw, file: PrintFile): Uint8Array {
  const files = entries(file)
  if (flaw === 'data descriptors') return streamed(files)
  if (flaw === 'zip signatures before the model') {
    // Stored and of unknown length, so a scan from the front meets these as if they were the zip's own headers.
    const signatures = encode('PK\x03\x04PK\x07\x08PK\x01\x02PK\x05\x06'.repeat(8))
    return streamed(files, signatures)
  }
  const [from, to] = flaw === 'a rooted rels name' ? ['_rels/.rels', '/_rels/.rels'] : ['3D/3dmodel.model', '3D/3DMODEL.MODEL']
  const renamed = Object.fromEntries(Object.entries(files).map(([name, data]) => [name === from ? to : name, data]))
  if (flaw === 'an upper-case model name') {
    renamed['_rels/.rels'] = encode(new TextDecoder().decode(files['_rels/.rels']).replace(from, to))
  }
  return zipSync(renamed)
}
