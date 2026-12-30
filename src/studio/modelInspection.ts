import { Quaternion, Sphere, Vector3, type Object3D, type PerspectiveCamera } from 'three'
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import type { Measurement, measureModel } from './modelMeasurements'

export const plateView = { width: 3.6, aspect: 1.5, zoom: 2.25 }
export const angles = ['Turn', 'Front', 'Back', 'Side', 'Top', 'Under'] as const
type Angle = typeof angles[number]

export type Inspection = {
  parts: string[]
  part: number | null
  select: (part: number | null) => void
  line?: string
  square?: number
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
  floor: (span: number, step?: number) => void,
  publish: (view: Inspection) => void,
  onPlate = false,
) {
  const origin = object.position.clone()
  const names = parts.map((item) => item.name)
  const fixed = new Quaternion()
  let part: number | null = null
  let shown: Measurement = whole
  let angle: Angle = 'Turn'
  let modelZoom = 1
  let closer = true
  let farther = true
  /** The sphere around the model that the camera stays outside of in full screen. */
  const keepOut = new Sphere()

  /**
   * How near the camera may come to the point it turns around, on its line of sight. Two fingers can move that point,
   * but only inside the sphere, so there is always one way out and it changes smoothly as the model turns.
   */
  function limit() {
    const offset = controls.target.clone().sub(keepOut.center)
    const along = camera.position.clone().sub(controls.target).normalize().dot(offset)
    controls.minDistance = full ? Math.sqrt(along * along - offset.lengthSq() + keepOut.radius ** 2) - along : 0
  }

  function zoom(factor: number) {
    camera.position.sub(controls.target).multiplyScalar(factor).add(controls.target)
    controls.update()
  }

  function update() {
    publish({
      parts: names, part, select, line: shown.line, square: shown.square, angle, turn,
      zoomIn: closer ? () => zoom(0.8) : undefined,
      zoomOut: farther ? () => zoom(1.25) : undefined,
    })
  }

  // Pinching changes distance but keeps the selected angle. An orbit changes the camera's direction.
  controls.addEventListener('change', () => {
    limit()
    if (controls.getDistance() < controls.minDistance * 0.9999) {
      // This moves the camera back out, and brings the event again.
      controls.update()
      return
    }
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
      Turn: onPlate ? [span * 5, span * 5.5, span * 9] : [span * 1.2, span * 0.9, span * 1.6],
      Front: [0, 0, front], Back: [0, 0, -front], Side: [side, 0, 0],
      Top: [0, top, 0], Under: [0, -top, 0],
    }
    const showPlate = onPlate && next === 'Turn'
    controls.target.set(0, showPlate ? 0 : y / 2, 0)
    if (onPlate) camera.zoom = showPlate ? plateView.zoom : modelZoom
    camera.position.set(...offsets[next]).add(controls.target)
    camera.near = span / 100
    camera.far = span * 100
    camera.updateProjectionMatrix()
    limit()
    controls.update()
    fixed.copy(camera.quaternion)
    angle = next
    update()
  }

  // The first angle can crop a cube, so leave room for its diagonal.
  // In full screen the camera stays outside the sphere around it, even at the closest zoom.
  function present() {
    const size = shown.box.getSize(new Vector3())
    const span = Math.max(size.x, size.y, size.z)
    const radius = size.length() / 2
    modelZoom = Math.min(1, (0.7 * span) / radius)
    camera.zoom = modelZoom
    keepOut.set(new Vector3(0, size.y / 2, 0), radius + span / 100)
    controls.cursor.copy(keepOut.center)
    controls.maxTargetRadius = radius * 0.9
    controls.target.sub(keepOut.center).clampLength(0, controls.maxTargetRadius).add(keepOut.center)
    limit()
    controls.maxDistance = full ? span * 8 : Infinity
    camera.updateProjectionMatrix()
    controls.update()
    floor(span, shown.step)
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
