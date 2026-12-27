// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { BoxGeometry, Mesh, MeshBasicMaterial } from 'three'
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js'
import { partsFile } from './modelFixture'
import { box, item, object, printFile } from './printFixtures'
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

  const sizes = (file: Parameters<typeof printFile>[0]) => {
    const print = readPrintModel(new Uint8Array(printFile(file)).buffer, new MeshBasicMaterial())
    print.object.rotation.x = -Math.PI / 2
    const { whole, parts } = measureModel(print.object, '3mf', print)
    return { whole: whole.line, parts: parts.map((part) => part.line) }
  }
  /** Two 20 mm parts, the second `x` to the right and `z` up from the first. */
  const two = (x: number, z = 0) => ({
    objects: [object(1, box(20, 20, 20), 'name="Lid"'), object(2, box(20, 20, 20), 'name="Base"')],
    items: [item(1), item(2, `1 0 0 0 1 0 0 0 1 ${x} 0 ${z}`)],
  })
  const own = (name: string) => `${name}: 20 wide × 20 deep × 20 high, in mm`

  /** What each slicer adds to a project it has laid out. */
  const laidOut = ['Metadata/model_settings.config', 'Metadata/Slic3r_PE_model.config'].map((name) => ({ [name]: '<config/>' }))

  it.each(laidOut)('gives no size for a part that a slicer left below the bed, nor for the whole with it', (extra) => {
    for (const z of [-4, -0.05]) {
      expect(sizes({ ...two(30, z), extra })).toEqual({ whole: undefined, parts: [own('Lid'), undefined] })
    }
  })

  it('keeps the size of a part whose numbers leave it a hair under the bed', () => {
    expect(sizes({ ...two(30, -0.005), extra: laidOut[0] }).parts).toEqual([own('Lid'), own('Base')])
  })

  // Bambu Studio 02.08.02.61 puts such a file's part on the bed when it opens it, so all of it prints.
  it('keeps the size of a part below zero in a file that no slicer laid out', () => {
    expect(sizes({ objects: [object(1, box(20, 20, 20), 'name="Cube"')], items: [item(1, '1 0 0 0 1 0 0 0 1 0 0 -10')] }).whole)
      .toBe('20 wide × 20 deep × 20 high, in mm')
  })

  // Bambu Studio moves a part that started below the bed up by its component and its item together.
  it('keeps the size of a part a slicer lifted onto the bed', () => {
    const cube = '<mesh><vertices><vertex x="-10" y="-10" z="-10"/><vertex x="10" y="-10" z="-10"/><vertex x="-10" y="10" z="-10"/><vertex x="-10" y="-10" z="10"/></vertices>' +
      '<triangles><triangle v1="0" v2="2" v3="1"/><triangle v1="0" v2="1" v3="3"/><triangle v1="0" v2="3" v3="2"/><triangle v1="1" v2="2" v3="3"/></triangles></mesh>'
    const lifted = '<components><component objectid="1" transform="1 0 0 0 1 0 0 0 1 10 10 2"/></components>'
    const at = (height: number) => sizes({ objects: [object(1, cube), object(2, lifted, 'name="Cube"')], items: [item(2, `1 0 0 0 1 0 0 0 1 90 90 ${height}`)], extra: laidOut[0] }).whole
    expect(at(8)).toBe('20 wide × 20 deep × 20 high, in mm')
    expect(at(7)).toBeUndefined()
  })

  /** As PrusaSlicer writes it: one element a bed, and no element around them. */
  const beds = (count: number) => ({
    'Metadata/Prusa_Slicer_wipe_tower_information.xml': '<?xml version="1.0" encoding="utf-8"?>\n' +
      Array.from({ length: count }, (_, bed) => `<wipe_tower_information bed_idx="${bed}" position_x="180" position_y="140" rotation_deg="0"/>\n`).join(''),
  })

  it('gives no combined size for parts on several PrusaSlicer beds, and each part its own', () => {
    expect(sizes({ ...two(275), extra: beds(2) })).toEqual({ whole: undefined, parts: [own('Lid'), own('Base')] })
  })

  it('gives the combined size for parts on one PrusaSlicer bed', () => {
    expect(sizes({ ...two(30), extra: beds(1) }).whole).toBe('50 wide × 20 deep × 20 high, in mm')
  })

  it.each(['glb', 'gltf'])('makes no print size claim for %s', (ext) => {
    const { whole, parts } = measureModel(new Mesh(new BoxGeometry()), ext)
    expect(whole.line).toBeUndefined()
    expect(whole.square).toBeUndefined()
    expect(parts).toEqual([])
  })
})
