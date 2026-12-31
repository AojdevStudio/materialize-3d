// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { createBuildAnimator, evaluateLongBuildMotion, HIGH_POLY_TRIANGLE_THRESHOLD } from './buildAnimation'

afterEach(() => {
  vi.restoreAllMocks()
})

function makeRig(triangles: number) {
  const host = document.createElement('div')
  Object.defineProperty(host, 'clientWidth', { value: 800, configurable: true })
  Object.defineProperty(host, 'clientHeight', { value: 600, configurable: true })
  document.body.appendChild(host)

  // Construct a BufferGeometry with exact triangle count.
  const positions = new Float32Array(triangles * 9)
  for (let i = 0; i < triangles; i++) {
    const o = i * 9
    positions[o] = 0
    positions[o + 1] = 0
    positions[o + 2] = 0
    positions[o + 3] = 50
    positions[o + 4] = 0
    positions[o + 5] = 0
    positions[o + 6] = 25
    positions[o + 7] = 40
    positions[o + 8] = 30
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geo.computeVertexNormals()
  const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial())
  const scene = new THREE.Scene()
  scene.add(mesh)
  const camera = new THREE.PerspectiveCamera(40, 800 / 600, 0.1, 1000)
  camera.position.set(80, 60, 100)
  const controls = new OrbitControls(camera, host)
  controls.target.set(25, 20, 15)
  controls.update()
  const renderBase = vi.fn()
  const renderer = { domElement: document.createElement('canvas') } as unknown as THREE.WebGLRenderer
  const animator = createBuildAnimator({
    element: host,
    renderer,
    scene,
    camera,
    controls,
    object: mesh,
    bounds: new THREE.Box3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(50, 40, 30)),
    dims: ['50', '30', '40'],
    renderBase,
  })
  return { host, scene, mesh, camera, controls, renderBase, animator }
}

describe('buildAnimation', () => {
  it('runs zero RAF when idle and chooses GPU blueprint shader above the high-poly threshold', () => {
    const raf = vi.spyOn(window, 'requestAnimationFrame')
    const small = makeRig(120)
    expect(small.animator.snapshot().useGpuBlueprint).toBe(false)
    small.animator.sync({ mode: 'idle', stage: 'getting-started', rebuild: false, revision: 0, reducedMotion: false })
    expect(raf).not.toHaveBeenCalled()
    expect(small.animator.snapshot().running).toBe(false)
    small.animator.dispose()
    small.host.remove()

    const dense = makeRig(HIGH_POLY_TRIANGLE_THRESHOLD + 100)
    expect(dense.animator.snapshot().useGpuBlueprint).toBe(true)
    dense.animator.dispose()
    dense.host.remove()
  })

  it('pauses all drawing when the document is hidden and freezes completely when stopped', () => {
    let hidden = false
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
    const callbacks: FrameRequestCallback[] = []
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      callbacks.push(cb)
      return callbacks.length
    })
    const cancel = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})

    const rig = makeRig(60)
    rig.animator.sync({ mode: 'building', stage: 'shaping', rebuild: false, revision: 0, reducedMotion: false })
    expect(rig.animator.snapshot().running).toBe(true)

    // Hide the window -> cancels RAF and stops drawing.
    hidden = true
    document.dispatchEvent(new Event('visibilitychange'))
    expect(cancel).toHaveBeenCalled()
    expect(rig.animator.snapshot().running).toBe(false)

    // Show window again -> resumes building.
    hidden = false
    document.dispatchEvent(new Event('visibilitychange'))
    expect(rig.animator.snapshot().running).toBe(true)

    // Advance a few frames to reach mid-rise, then freeze on stop.
    callbacks[callbacks.length - 1]?.(16)
    callbacks[callbacks.length - 1]?.(500)
    const beforeFreeze = rig.animator.snapshot().riseY
    rig.animator.sync({ mode: 'frozen', stage: 'shaping', rebuild: false, revision: 0, reducedMotion: false })
    expect(rig.animator.snapshot().running).toBe(false)
    expect(rig.animator.snapshot().riseY).toBeCloseTo(beforeFreeze, 4)

    rig.animator.dispose()
    rig.host.remove()
  })

  it('uses fades only under Reduce Motion and stops RAF once faded', () => {
    const callbacks: FrameRequestCallback[] = []
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      callbacks.push(cb)
      return callbacks.length
    })

    const rig = makeRig(60)
    const startPos = rig.camera.position.clone()
    rig.animator.sync({ mode: 'building', stage: 'shaping', rebuild: false, revision: 0, reducedMotion: true })

    // Run ~1.2 s of frames -> camera must never move, cut never activates, and RAF stops once fade lands.
    for (let t = 50; t <= 1500 && rig.animator.snapshot().running; t += 50) {
      callbacks[callbacks.length - 1]?.(t)
    }
    expect(rig.camera.position.distanceTo(startPos)).toBe(0)
    expect(rig.animator.snapshot().cutActive).toBe(0)
    expect(rig.animator.snapshot().running).toBe(false)

    rig.animator.dispose()
    rig.host.remove()
  })

  it('introduces slow turn, close look, and section cut when a build runs long', () => {
    const settledPos = new THREE.Vector3(100, 80, 120)
    const settledTarget = new THREE.Vector3(0, 35, 0)
    const box = new THREE.Box3(new THREE.Vector3(-45, 0, -25), new THREE.Vector3(45, 70, 25))

    const hero = evaluateLongBuildMotion(1, settledPos, settledTarget, box, 0.78, 'shaping')
    const turn = evaluateLongBuildMotion(9, settledPos, settledTarget, box, 0.78, 'shaping')
    const close = evaluateLongBuildMotion(21, settledPos, settledTarget, box, 0.78, 'shaping')
    const cut = evaluateLongBuildMotion(32, settledPos, settledTarget, box, 0.78, 'shaping')
    const opp = evaluateLongBuildMotion(44, settledPos, settledTarget, box, 0.78, 'shaping')

    expect(hero.chapter).toBe('hero')
    expect(turn.chapter).toBe('slow-turn')
    expect(close.chapter).toBe('close-look')
    expect(close.cameraPos.distanceTo(close.cameraTarget)).toBeLessThan(settledPos.distanceTo(settledTarget) * 0.8)
    expect(cut.chapter).toBe('section-cut')
    expect(cut.cutActive).toBeGreaterThan(0.5)
    expect(cut.cutY).toBeLessThan(0.78)
    expect(opp.chapter).toBe('opposite-turn')
  })
})
