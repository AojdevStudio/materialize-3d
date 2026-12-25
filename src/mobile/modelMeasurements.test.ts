// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { BoxGeometry, Mesh, MeshBasicMaterial } from 'three'
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js'
import { partsFile } from './modelFixture'
import { measureModel } from '../studio/modelMeasurements'
import { readPrintModel } from '../studio/printModel'

describe('model measurements', () => {
  it('reads STL printer axes in mm, with tenths for small dimensions', () => {
    const data = new TextEncoder().encode('solid t\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 120 0 0\nvertex 0 28.3 4.12\nendloop\nendfacet\nendsolid t\n').buffer
    const model = new Mesh(new STLLoader().parse(data))
    model.rotation.x = -Math.PI / 2
    expect(measureModel(model, 'stl')).toMatchObject({
      whole: { line: '120 wide × 28 deep × 4.1 high, in mm', square: 20, step: 20 },
      parts: [],
    })
  })

  it('includes build transforms, names and the unit of a zipped inch file in both sizes and grid spacing', () => {
    const data = new Uint8Array(partsFile('inch')).buffer
    const print = readPrintModel(data, new MeshBasicMaterial())
    print.object.rotation.x = -Math.PI / 2
    const { whole, parts } = measureModel(print.object, '3mf', print)
    expect(whole.line).toBe('127 wide × 51 deep × 6.4 high, in mm')
    expect(whole.square).toBe(20)
    expect(whole.step! * 25.4).toBeCloseTo(20)
    expect(parts).toMatchObject([
      { name: 'Wing', line: 'Wing: 51 wide × 25 deep × 6.4 high, in mm', square: 10 },
      { name: 'Part 2', line: 'Part 2: 25 wide × 51 deep × 6.4 high, in mm', square: 10 },
    ])
  })

  it.each(['glb', 'gltf'])('makes no print size claim for %s', (ext) => {
    const { whole, parts } = measureModel(new Mesh(new BoxGeometry()), ext)
    expect(whole.line).toBeUndefined()
    expect(whole.square).toBeUndefined()
    expect(parts).toEqual([])
  })
})
