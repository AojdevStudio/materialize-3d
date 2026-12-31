import * as THREE from 'three'
import type { Size } from '../../sidecar/src/protocol'

export type ProjectedSizeLine = {
  id: string
  label: string
  value: number
  committedValue: number
  x1: number
  y1: number
  x2: number
  y2: number
  mx: number
  my: number
  tx: number
  ty: number
  /** Whether the displayed value differs from the last rebuilt model on disk. */
  previewing: boolean
  /** Whether this size is currently open or highlighted by the person. */
  active: boolean
}

type Vec3 = [number, number, number]

/**
 * Scales a size's two model-space endpoints symmetrically around their midpoint when the person drags to a draft value
 * that has not been rebuilt yet. Keeps the real endpoints untouched when built and draft values match.
 */
export function previewEndpoints(points: [Vec3, Vec3], builtValue: number, draftValue: number): [Vec3, Vec3] {
  const [a, b] = points
  if (Math.abs(draftValue - builtValue) <= 1e-8) return points
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const dz = b[2] - a[2]
  const dist = Math.hypot(dx, dy, dz)
  if (dist <= 1e-8 || draftValue <= 0) return points
  const half = draftValue / 2
  const ux = dx / dist
  const uy = dy / dist
  const uz = dz / dist
  const mx = (a[0] + b[0]) / 2
  const my = (a[1] + b[1]) / 2
  const mz = (a[2] + b[2]) / 2
  return [
    [mx - ux * half, my - uy * half, mz - uz * half],
    [mx + ux * half, my + uy * half, mz + uz * half],
  ]
}

/**
 * Projects every adjustable size that carries 3D model-space mm endpoints into 2D screen coordinates on the viewer.
 * `modelMatrix` is the loaded mesh's world matrix (including STL Z-up rotation and centering offset).
 */
export function projectSizeLines(
  sizes: Size[],
  draftValues: Record<string, number>,
  activeId: string | null,
  modelMatrix: THREE.Matrix4,
  camera: THREE.PerspectiveCamera,
  width: number,
  height: number,
): ProjectedSizeLine[] {
  if (width < 40 || height < 40 || sizes.length === 0) return []

  const project = (pt: Vec3) => {
    const world = new THREE.Vector3(pt[0], pt[1], pt[2]).applyMatrix4(modelMatrix)
    const ndc = world.project(camera)
    return {
      x: ((ndc.x + 1) / 2) * width,
      y: ((1 - ndc.y) / 2) * height,
      z: ndc.z,
    }
  }

  const out: ProjectedSizeLine[] = []
  for (const size of sizes) {
    if (!size.points) continue
    const draft = draftValues[size.id] ?? size.value
    const previewing = Math.abs(draft - size.value) > 1e-8
    const [a, b] = previewEndpoints(size.points, size.value, draft)
    const p1 = project(a)
    const p2 = project(b)
    if (p1.z > 1 || p2.z > 1) continue
    const dx = p2.x - p1.x
    const dy = p2.y - p1.y
    const len = Math.hypot(dx, dy)
    if (len < 12) continue
    const tx = (-dy / len) * 7
    const ty = (dx / len) * 7
    const mx = Math.max(48, Math.min(width - 48, (p1.x + p2.x) / 2))
    const my = Math.max(24, Math.min(height - 24, (p1.y + p2.y) / 2))
    out.push({
      id: size.id,
      label: size.label,
      value: draft,
      committedValue: size.value,
      x1: p1.x,
      y1: p1.y,
      x2: p2.x,
      y2: p2.y,
      mx,
      my,
      tx,
      ty,
      previewing,
      active: activeId === size.id,
    })
  }
  return out
}
