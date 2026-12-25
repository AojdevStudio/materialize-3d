import { Box3, Vector3, type Object3D } from 'three'
import type { PrintModel } from './printModel'

export type Measurement = {
  /** Where the drawn shape stands in the scene, for the camera. */
  box: Box3
}

function measure(box: Box3): Measurement {
  if (box.isEmpty() || !box.getSize(new Vector3()).length()) throw new Error('This file has no shape to show.')
  return { box }
}

export function measureModel(object: Object3D, print?: PrintModel) {
  if (!print) return { whole: measure(new Box3().setFromObject(object)), parts: [] }
  object.updateMatrixWorld()
  const all = new Box3()
  const parts = print.parts.map(({ name, object, box }) => {
    const stands = box.clone().applyMatrix4(object.parent!.matrixWorld)
    all.union(stands)
    return { name, object, ...measure(stands) }
  })
  return { whole: measure(all), parts }
}
