import { Box3, Vector3, type Object3D } from 'three'
import type { PrintModel } from './printModel'

export type Measurement = {
  /** Where the drawn shape stands in the scene, for the camera. */
  box: Box3
  line?: string
  /** Overall width (X), depth (printer Y / scene Z), and height (printer Z / scene Y) in mm, when known. */
  dims?: [string, string, string]
  /** Square in millimetres and the corresponding step in scene units. */
  square?: number
  step?: number
}

/** `size` is width, depth and height on the printer's axes, and is left out when nobody can be sure of it. */
function measure(box: Box3, unit?: number, size?: Vector3, name?: string): Measurement {
  const drawn = box.getSize(new Vector3())
  if (box.isEmpty() || !drawn.length()) throw new Error('This file has no shape to show.')
  if (!unit) return { box }
  // Drop rotation noise before rounding, so the same quarter inch reads 6.4 mm at every angle.
  const inMillimetres = (length: Vector3) => length.toArray().map((n) => Number((n * unit).toPrecision(12)))
  const square = [1, 2, 5, 10, 20, 50, 100].find((n) => n * 8 >= Math.max(...inMillimetres(drawn))) ?? 100
  const grid = { box, square, step: square / unit }
  if (!size) return grid
  const mm = (value: number) => {
    const tenths = Math.round(value * 10) / 10
    return tenths < 10 ? tenths.toFixed(1) : value.toFixed(0)
  }
  const dims = inMillimetres(size).map(mm) as [string, string, string]
  const [width, depth, height] = dims
  const line = `${width} wide × ${depth} deep × ${height} high, in mm`
  return { ...grid, line: name ? `${name}: ${line}` : line, dims }
}

export function measureModel(object: Object3D, ext: string, print?: PrintModel) {
  if (!print) {
    const box = new Box3().setFromObject(object)
    // The viewer has turned the printer's Z axis up onto Y. A glTF states no unit anyone prints by.
    const { x, y, z } = box.getSize(new Vector3())
    return { whole: measure(box, ext === 'stl' ? 1 : undefined, new Vector3(x, z, y)), parts: [] }
  }
  object.updateMatrixWorld()
  const all = new Box3()
  const parts = print.parts.map(({ name, object, box, size }) => {
    const stands = box.clone().applyMatrix4(object.parent!.matrixWorld)
    all.union(stands)
    return { name, object, ...measure(stands, print.unit, size, name) }
  })
  return { whole: measure(all, print.unit, print.size), parts }
}
