import { Quaternion, Vector3, type Object3D, type PerspectiveCamera } from 'three'
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import type { Measurement, measureModel } from './modelMeasurements'

export const angles = ['Turn', 'Front', 'Back', 'Side', 'Top', 'Under'] as const
type Angle = typeof angles[number]

export type Inspection = {
  parts: string[]
  part: number | null
  select: (part: number | null) => void
  angle: Angle
  turn: (angle: Angle) => void
  zoomIn?: () => void
  zoomOut?: () => void
}

// Keep the camera and selection with the loaded object. Changing the screen layout never reloads it.
export function inspect(
  object: Object3D,
  { whole, parts }: ReturnType<typeof measureModel>,
  camera: PerspectiveCamera,
  controls: OrbitControls,
  full: boolean,
  floor: (span: number) => void,
  publish: (view: Inspection) => void,
) {
  const origin = object.position.clone()
  const names = parts.map((item) => item.name)
  const fixed = new Quaternion()
  let part: number | null = null
  let shown: Measurement = whole
  let angle: Angle = 'Turn'
  let closer = true
  let farther = true

  function zoom(factor: number) {
    camera.position.sub(controls.target).multiplyScalar(factor).add(controls.target)
    controls.update()
  }

  function update() {
    publish({
      parts: names, part, select, angle, turn,
      zoomIn: closer ? () => zoom(0.8) : undefined,
      zoomOut: farther ? () => zoom(1.25) : undefined,
    })
  }

  // Pinching changes distance but keeps the selected angle. An orbit changes the camera's direction.
  controls.addEventListener('change', () => {
    const turned = angle !== 'Turn' && fixed.angleTo(camera.quaternion) > 0.0001
    const distance = controls.getDistance()
    const canApproach = distance > controls.minDistance * 1.0001
    const canRetreat = distance < controls.maxDistance * 0.9999
    if (!turned && closer === canApproach && farther === canRetreat) return
    if (turned) angle = 'Turn'
    closer = canApproach
    farther = canRetreat
    update()
  })

  function turn(next: Angle) {
    const { x, y, z } = shown.box.getSize(new Vector3())
    const span = Math.max(x, y, z)
    // The narrow edge always has a 40 degree field of view. Fit the nearest face with a margin.
    const front = z / 2 + Math.max(x, y) * 1.55
    const side = x / 2 + Math.max(y, z) * 1.55
    const top = y / 2 + Math.max(x, z) * 1.55
    const offsets: Record<Angle, [number, number, number]> = {
      Turn: [span * 1.2, span * 0.9, span * 1.6],
      Front: [0, 0, front], Back: [0, 0, -front], Side: [side, 0, 0],
      Top: [0, top, 0], Under: [0, -top, 0],
    }
    controls.target.set(0, y / 2, 0)
    camera.position.set(...offsets[next]).add(controls.target)
    camera.near = span / 100
    camera.far = span * 100
    camera.updateProjectionMatrix()
    controls.update()
    fixed.copy(camera.quaternion)
    angle = next
    update()
  }

  // The preview's angle can crop a cube. Allow room for its diagonal in full screen,
  // and keep the camera outside the sphere around it even at the closest zoom.
  function present() {
    const size = shown.box.getSize(new Vector3())
    const span = Math.max(size.x, size.y, size.z)
    const radius = size.length() / 2
    camera.zoom = full ? Math.min(1, (0.7 * span) / radius) : 1
    controls.minDistance = full ? radius + span / 100 : 0
    controls.maxDistance = full ? span * 8 : Infinity
    camera.updateProjectionMatrix()
    controls.update()
    floor(span)
  }

  function select(index: number | null) {
    part = index
    shown = index === null ? whole : parts[index]
    parts.forEach((item, i) => { item.object.visible = index === null || index === i })
    const center = shown.box.getCenter(new Vector3())
    object.position.copy(origin).sub(center.setY(shown.box.min.y))
    present()
    turn('Turn')
  }

  select(null)
  return (expanded: boolean) => {
    full = expanded
    // The small preview says nothing about a chosen part, so it shows them all.
    if (!full && part !== null) select(null)
    else present()
  }
}
