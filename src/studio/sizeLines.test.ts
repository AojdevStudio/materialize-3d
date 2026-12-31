import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import type { Size } from '../../sidecar/src/protocol'
import { previewEndpoints, projectSizeLines } from './sizeLines'

const opening: Size = {
  id: 'opening',
  label: 'Opening',
  path: ['opening'],
  unit: 'mm',
  min: 20,
  max: 60,
  step: 1,
  points: [
    [-18, 0, 4],
    [18, 0, 4],
  ],
  value: 36,
}

describe('previewEndpoints', () => {
  it('returns the original points unchanged when draft equals built value', () => {
    const pts = previewEndpoints(opening.points!, 36, 36)
    expect(pts).toBe(opening.points)
  })

  it('expands and contracts endpoints symmetrically around their midpoint for unbuilt preview values', () => {
    const wider = previewEndpoints(opening.points!, 36, 44)
    expect(wider[0][0]).toBeCloseTo(-22, 6)
    expect(wider[1][0]).toBeCloseTo(22, 6)
    expect(wider[0][2]).toBeCloseTo(4, 6)

    const narrower = previewEndpoints(opening.points!, 36, 20)
    expect(narrower[0][0]).toBeCloseTo(-10, 6)
    expect(narrower[1][0]).toBeCloseTo(10, 6)
  })
})

describe('projectSizeLines', () => {
  it('projects model-space points through Z-up rotation and moves endpoints when previewing a wider value', () => {
    const camera = new THREE.PerspectiveCamera(40, 800 / 600, 0.1, 1000)
    camera.position.set(0, 20, 120)
    camera.lookAt(0, 4, 0)
    camera.updateMatrixWorld()
    camera.updateProjectionMatrix()

    const zUp = new THREE.Matrix4().makeRotationX(-Math.PI / 2)

    const built = projectSizeLines([opening], { opening: 36 }, null, zUp, camera, 800, 600)
    expect(built).toHaveLength(1)
    expect(built[0].previewing).toBe(false)
    expect(built[0].active).toBe(false)
    expect(built[0].value).toBe(36)
    const builtSpan = Math.hypot(built[0].x2 - built[0].x1, built[0].y2 - built[0].y1)

    const preview = projectSizeLines([opening], { opening: 48 }, 'opening', zUp, camera, 800, 600)
    expect(preview).toHaveLength(1)
    expect(preview[0].previewing).toBe(true)
    expect(preview[0].active).toBe(true)
    expect(preview[0].value).toBe(48)
    const previewSpan = Math.hypot(preview[0].x2 - preview[0].x1, preview[0].y2 - preview[0].y1)
    expect(previewSpan).toBeGreaterThan(builtSpan * 1.25)
  })

  it('skips sizes without points', () => {
    const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 1000)
    camera.position.set(0, 0, 100)
    camera.lookAt(0, 0, 0)
    camera.updateMatrixWorld()
    camera.updateProjectionMatrix()
    const noPoints: Size = { ...opening, id: 'holes', label: 'Screw holes', points: undefined }
    expect(projectSizeLines([noPoints], { holes: 4 }, null, new THREE.Matrix4(), camera, 800, 600)).toEqual([])
  })

  it('keeps every label clear of the others and inside the stage, from any side', () => {
    const sizes = [opening, { ...opening, id: 'depth', value: 40 }, { ...opening, id: 'plate', value: 92 }, { ...opening, id: 'wall', value: 4 }]
    for (let turn = 0; turn < 24; turn++) {
      const camera = new THREE.PerspectiveCamera(40, 800 / 600, 0.1, 1000)
      camera.position.set(120 * Math.sin(turn / 4), 20, 120 * Math.cos(turn / 4))
      camera.lookAt(0, 4, 0)
      camera.updateMatrixWorld()
      camera.updateProjectionMatrix()
      const lines = projectSizeLines(sizes, { opening: 38 }, null, new THREE.Matrix4(), camera, 800, 600)
      // `opening` is not built yet, so its label stands above its line.
      const boxes = lines.map((line) => line.my - (line.previewing ? 24 : 0)).sort((a, b) => a - b)
      for (const [i, y] of boxes.entries()) {
        expect(y).toBeGreaterThanOrEqual(20)
        expect(y).toBeLessThanOrEqual(580)
        if (i > 0) expect(y - boxes[i - 1]).toBeGreaterThanOrEqual(28)
      }
    }
  })
})
