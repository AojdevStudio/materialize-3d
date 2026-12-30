// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { MeshBasicMaterial, Vector3 } from 'three'
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js'
import type { ChatView, ModelFile } from '../../sidecar/src/protocol'
import { readPrintModel } from '../studio/printModel'
import { demoDevice } from './demo'

const device = demoDevice()

async function file(id: string, name: string) {
  const path = '/api/v1/chats/' + id
  const listing = await device.request(path + '/files')
  expect(listing.ok, id).toBe(true)
  const files: ModelFile[] = await listing.json()
  const found = files.find((file) => file.rel === name)
  expect(found, name).toBeDefined()
  const url = device.url(path + '/files/' + name + '?v=' + found!.modifiedMs)
  const data = Uint8Array.from(atob(url.split(',')[1].split('#')[0]), (c) => c.charCodeAt(0))
  expect(data.length).toBe(found!.size)
  expect(data.length).toBeLessThan(1_000_000)
  return data.buffer
}

// Exhaust the finite set of samples. Opposite directions along every edge give consistent winding.
// With that winding, each closed shell must enclose a positive signed volume.
it.each([
  ['planter', 'planter.stl', 120, 88],
  ['planter', 'saucer.stl', 120, 14],
  ['vase', 'vase.stl', 84, 96],
  ['cup', 'cup.stl', 76, 100],
  ['bowl', 'bowl.stl', 144, 48],
] as const)('%s has a closed, outward-facing %s at the size in its chat', async (id, name, diameter, height) => {
  const geometry = new STLLoader().parse(await file(id, name))
  const { position, normal } = geometry.attributes
  const edges = new Set<string>()
  let volume = 0
  const point = (i: number) => new Vector3().fromBufferAttribute(position, i)
  for (let i = 0; i < position.count; i += 3) {
    const a = point(i), b = point(i + 1), c = point(i + 2)
    const cross = b.clone().sub(a).cross(c.clone().sub(a))
    volume += a.dot(cross) / 6
    if (cross.normalize().dot(new Vector3().fromBufferAttribute(normal, i)) < 0.99999) throw new Error('Bad normal at vertex ' + i)
    for (const [start, end] of [[a, b], [b, c], [c, a]]) {
      const key = start.toArray() + '/' + end.toArray()
      if (edges.has(key)) throw new Error('Repeated edge ' + key)
      edges.add(key)
    }
  }
  for (const key of edges) {
    if (!edges.has(key.split('/').reverse().join('/'))) throw new Error('Open edge ' + key)
  }
  expect(volume).toBeGreaterThan(0)
  geometry.computeBoundingBox()
  expect(geometry.boundingBox!.getSize(new Vector3()).toArray()).toEqual([diameter, diameter, height])
  const view: ChatView = await (await device.request('/api/v1/chats/' + id)).json()
  const words = view.entries.filter((entry) => entry.kind === 'assistant' || entry.kind === 'user').map((entry) => entry.text).join(' ')
  expect(words).toContain(diameter + ' mm')
  expect(words).toContain(height + ' mm')
})

// jsdom reads the print file's large XML slowly, and that reading is what this proves, so it has a limit of its own.
it('opens the assembled planter print file with the two named STL meshes in millimetres', { timeout: 15_000 }, async () => {
  const print = readPrintModel(await file('planter', 'planter.3mf'), new MeshBasicMaterial())
  expect(print.unit).toBe(1)
  expect(print.size?.toArray()).toEqual([120, 120, 92])
  expect(print.parts.map((part) => part.name)).toEqual(['Planter', 'Saucer'])
  for (const part of print.parts) {
    const stl = new STLLoader().parse(await file('planter', part.name.toLowerCase() + '.stl'))
    stl.computeBoundingBox()
    expect(part.size?.toArray()).toEqual(stl.boundingBox!.getSize(new Vector3()).toArray())
  }
})
