import * as THREE from 'three'
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import type { BuildStageKind } from './buildStage'
import { useTheme, type Theme } from './theme'

export type BuildAnimationMode = 'building' | 'settling' | 'frozen' | 'idle'

export type BuildAnimationState = {
  mode: BuildAnimationMode
  stage: BuildStageKind
  /** True when the build began with an existing model already on screen. */
  rebuild: boolean
  /** Increments when the model file changes mid-build, smoothly restarting the reveal. */
  revision: number
  /** When true, only calm opacity fades run — nothing moves across the screen. */
  reducedMotion: boolean
  /** Optional callback fired once a settling transition lands cleanly on the finished pose. */
  onSettled?: () => void
}

export type BuildAnimatorOptions = {
  element: HTMLElement
  renderer: THREE.WebGLRenderer
  scene: THREE.Scene
  camera: THREE.PerspectiveCamera
  controls: OrbitControls
  object: THREE.Object3D
  bounds?: THREE.Box3
  dims?: [string, string, string]
  renderBase: () => void
}

export type BuildAnimator = {
  sync: (state: BuildAnimationState | undefined) => void
  resize: () => void
  dispose: () => void
  /** Read-only snapshot for tests and verification. */
  snapshot: () => {
    mode: BuildAnimationMode
    running: boolean
    riseY: number
    sweepX: number
    wireOpacity: number
    cutActive: number
    cutY: number
    dimsAlpha: number
    triangles: number
    useGpuBlueprint: boolean
  }
}

/**
 * Meshes above this triangle count skip CPU EdgesGeometry and use the zero-allocation GPU
 * blueprint contour/crease/Fresnel shader so 200k-triangle parts stay at 60 fps with < 1 ms prep.
 */
export const HIGH_POLY_TRIANGLE_THRESHOLD = 12_000

const ACCENT_HEX: Record<Theme, number> = {
  light: 0x0066d6,
  dark: 0x60a5fa,
}

const easeOutCubic = (t: number) => 1 - Math.pow(1 - Math.max(0, Math.min(1, t)), 3)
const easeInOutCubic = (t: number) => {
  const x = Math.max(0, Math.min(1, t))
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2
}
const smoothMove = (current: number, target: number, rate: number, dt: number) => {
  const alpha = 1 - Math.exp(-rate * dt)
  const next = current + (target - current) * alpha
  return Math.abs(target - next) < 0.0005 ? target : next
}

export type LongMotionPose = {
  cameraPos: THREE.Vector3
  cameraTarget: THREE.Vector3
  cutActive: number
  cutY: number
  chapter: 'hero' | 'slow-turn' | 'close-look' | 'section-cut' | 'opposite-turn' | 'low-orbit'
}

/**
 * Pure choreography evaluator for builds that run long.
 * Combines slow turns, close looks at detail zones, and a clean cross-section cut through the middle,
 * shifting focus across cycles so it never loops the exact same motion or implies unreached progress.
 */
export function evaluateLongBuildMotion(
  elapsedSec: number,
  settledPos: THREE.Vector3,
  settledTarget: THREE.Vector3,
  box: THREE.Box3,
  riseY: number,
  stage: BuildStageKind,
): LongMotionPose {
  const size = box.getSize(new THREE.Vector3())
  const baseOffset = settledPos.clone().sub(settledTarget)
  const baseRadius = Math.hypot(baseOffset.x, baseOffset.z)
  const baseAzimuth = Math.atan2(baseOffset.x, baseOffset.z)
  const baseY = baseOffset.y

  // First 3.5 seconds hold the clean hero angle while the initial stage transition reads clearly.
  if (elapsedSec <= 3.5) {
    return {
      cameraPos: settledPos.clone(),
      cameraTarget: settledTarget.clone(),
      cutActive: 0,
      cutY: 1,
      chapter: 'hero',
    }
  }

  const cycleTime = elapsedSec - 3.5
  const cycleDuration = 54
  const cycleIndex = Math.floor(cycleTime / cycleDuration)
  const t = cycleTime % cycleDuration
  // Shift azimuth and close-look side slightly on subsequent passes so long builds never feel like a short loop.
  const cycleSign = cycleIndex % 2 === 0 ? 1 : -1
  const cycleDrift = ((cycleIndex % 3) - 1) * 0.14

  let azimuthDelta = 0
  let radiusScale = 1
  let elevationScale = 1
  const target = settledTarget.clone()
  let cutActive = 0
  let cutY = 1
  let chapter: LongMotionPose['chapter'] = 'hero'

  if (t < 12) {
    // Chapter 1: Slow turn (12s)
    chapter = 'slow-turn'
    const u = easeInOutCubic(t / 12)
    azimuthDelta = cycleSign * 0.72 * Math.sin(u * Math.PI) + cycleDrift * Math.sin(u * Math.PI)
    elevationScale = 1 + 0.08 * Math.sin(u * Math.PI)
  } else if (t < 23) {
    // Chapter 2: Close look (11s) — glide closer to inspect an upper feature zone, then pull back smoothly.
    chapter = 'close-look'
    const local = (t - 12) / 11
    const envelope = local < 0.28 ? easeInOutCubic(local / 0.28) : local > 0.72 ? easeInOutCubic((1 - local) / 0.28) : 1
    const pan = Math.sin(((local - 0.28) / 0.44) * Math.PI) * 0.22 * cycleSign
    azimuthDelta = (0.34 * cycleSign + pan) * envelope
    radiusScale = 1 - 0.34 * envelope
    elevationScale = 1 + 0.18 * envelope
    target.x += cycleSign * size.x * 0.14 * envelope
    target.y = THREE.MathUtils.lerp(settledTarget.y, box.min.y + size.y * 0.72, envelope)
  } else if (t < 35) {
    // Chapter 3: Cut through the middle (12s) — elevated 3/4 view with a clean horizontal section sweep.
    const local = (t - 23) / 12
    const camEnv = local < 0.2 ? easeInOutCubic(local / 0.2) : local > 0.8 ? easeInOutCubic((1 - local) / 0.2) : 1
    azimuthDelta = -0.28 * cycleSign * camEnv
    elevationScale = 1 + 0.32 * camEnv
    radiusScale = 1 - 0.08 * camEnv
    // Only cut into actual revealed solid geometry (skip empty cut during pure wireframe outline stage).
    const canCut = riseY >= 0.35 && stage !== 'outline' && stage !== 'getting-started'
    if (canCut) {
      chapter = 'section-cut'
      const topY = Math.min(1, riseY)
      const midY = Math.max(0.28, topY * 0.46)
      if (local < 0.3) {
        const p = easeInOutCubic(local / 0.3)
        cutActive = Math.min(1, p * 2.5)
        cutY = THREE.MathUtils.lerp(topY, midY, p)
      } else if (local < 0.68) {
        cutActive = 1
        // Gentle slow breathing inspection around the middle section.
        cutY = midY + Math.sin(((local - 0.3) / 0.38) * Math.PI) * 0.04
      } else {
        const p = easeInOutCubic((local - 0.68) / 0.32)
        cutActive = Math.max(0, 1 - Math.max(0, (p - 0.65) / 0.35))
        cutY = THREE.MathUtils.lerp(midY, topY, p)
      }
    } else {
      chapter = 'slow-turn'
      azimuthDelta = -0.52 * cycleSign * camEnv
    }
  } else if (t < 46) {
    // Chapter 4: Opposite-side slow turn (11s)
    chapter = 'opposite-turn'
    const u = easeInOutCubic((t - 35) / 11)
    azimuthDelta = -cycleSign * 0.68 * Math.sin(u * Math.PI)
    elevationScale = 1 - 0.06 * Math.sin(u * Math.PI)
  } else {
    // Chapter 5: Calm low-angle contour orbit (8s)
    chapter = 'low-orbit'
    const u = easeInOutCubic((t - 46) / 8)
    azimuthDelta = cycleSign * 0.36 * Math.sin(u * Math.PI)
    elevationScale = 1 - 0.28 * Math.sin(u * Math.PI)
    radiusScale = 1 - 0.06 * Math.sin(u * Math.PI)
  }

  const az = baseAzimuth + azimuthDelta
  const r = baseRadius * radiusScale
  const cameraPos = new THREE.Vector3(
    target.x + Math.sin(az) * r,
    target.y + baseY * elevationScale,
    target.z + Math.cos(az) * r,
  )

  return { cameraPos, cameraTarget: target, cutActive, cutY, chapter }
}

type BuildUniforms = {
  uMinX: { value: number }
  uMaxX: { value: number }
  uMinY: { value: number }
  uMaxY: { value: number }
  uSweepX: { value: number }
  uRiseY: { value: number }
  uFrontGlow: { value: number }
  uWireOpacity: { value: number }
  uCutActive: { value: number }
  uCutY: { value: number }
  uAccent: { value: THREE.Color }
  uSolidOpacity: { value: number }
}

function createSolidBuildMaterial(u: BuildUniforms): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    color: 0xd8d4cc,
    roughness: 0.65,
    metalness: 0.05,
    side: THREE.DoubleSide,
  })
  mat.customProgramCacheKey = () => 'm3d-build-solid-v1'
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uMinY = u.uMinY
    shader.uniforms.uMaxY = u.uMaxY
    shader.uniforms.uRiseY = u.uRiseY
    shader.uniforms.uFrontGlow = u.uFrontGlow
    shader.uniforms.uCutActive = u.uCutActive
    shader.uniforms.uCutY = u.uCutY
    shader.uniforms.uAccent = u.uAccent
    shader.uniforms.uSolidOpacity = u.uSolidOpacity

    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vBuildWorldPos;')
      .replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\nvBuildWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;',
      )

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uMinY;
uniform float uMaxY;
uniform float uRiseY;
uniform float uFrontGlow;
uniform float uCutActive;
uniform float uCutY;
uniform vec3 uAccent;
uniform float uSolidOpacity;
varying vec3 vBuildWorldPos;`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
float m3dNormY = clamp((vBuildWorldPos.y - uMinY) / max(0.0001, uMaxY - uMinY), 0.0, 1.0);
if (uSolidOpacity <= 0.001 || (uRiseY < 0.999 && m3dNormY > uRiseY)) discard;
if (uCutActive > 0.01 && m3dNormY > uCutY) discard;
if (!gl_FrontFacing && uCutActive > 0.01) {
  diffuseColor.rgb *= 0.72;
}
diffuseColor.a *= uSolidOpacity;`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
float m3dFrontBand = smoothstep(0.042, 0.0, abs(m3dNormY - uRiseY)) * uFrontGlow;
float m3dCutBand = smoothstep(0.024, 0.0, abs(m3dNormY - uCutY)) * uCutActive;
totalEmissiveRadiance += uAccent * (m3dFrontBand * 1.15 + m3dCutBand * 0.95);`,
      )
  }
  return mat
}

function createLineWireMaterial(u: BuildUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      uMinX: u.uMinX,
      uMaxX: u.uMaxX,
      uMinY: u.uMinY,
      uMaxY: u.uMaxY,
      uSweepX: u.uSweepX,
      uRiseY: u.uRiseY,
      uWireOpacity: u.uWireOpacity,
      uAccent: u.uAccent,
    },
    vertexShader: `
      varying vec3 vWorldPos;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform float uMinX;
      uniform float uMaxX;
      uniform float uMinY;
      uniform float uMaxY;
      uniform float uSweepX;
      uniform float uRiseY;
      uniform float uWireOpacity;
      uniform vec3 uAccent;
      varying vec3 vWorldPos;
      void main() {
        if (uWireOpacity <= 0.005) discard;
        float normX = clamp((vWorldPos.x - uMinX) / max(0.0001, uMaxX - uMinX), 0.0, 1.0);
        if (normX > uSweepX) discard;
        float normY = clamp((vWorldPos.y - uMinY) / max(0.0001, uMaxY - uMinY), 0.0, 1.0);
        if (uRiseY > 0.002 && normY < uRiseY - 0.006) discard;
        float leadEdge = smoothstep(0.08, 0.0, abs(normX - uSweepX)) * step(uSweepX, 0.995);
        vec3 col = mix(uAccent, vec3(1.0), leadEdge * 0.35);
        gl_FragColor = vec4(col, uWireOpacity);
      }
    `,
  })
}

/**
 * Zero-allocation GPU blueprint shader for high-poly meshes (> 12k triangles).
 * Draws silhouette rims, sharp creases, and crisp drafting contours directly on the shared BufferGeometry.
 */
function createGpuBlueprintMaterial(u: BuildUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: {
      uMinX: u.uMinX,
      uMaxX: u.uMaxX,
      uMinY: u.uMinY,
      uMaxY: u.uMaxY,
      uSweepX: u.uSweepX,
      uRiseY: u.uRiseY,
      uWireOpacity: u.uWireOpacity,
      uAccent: u.uAccent,
    },
    vertexShader: `
      varying vec3 vWorldPos;
      varying vec3 vViewNormal;
      varying vec3 vViewPos;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        vec4 mv = viewMatrix * wp;
        vViewPos = mv.xyz;
        vViewNormal = normalize(normalMatrix * normal);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: `
      uniform float uMinX;
      uniform float uMaxX;
      uniform float uMinY;
      uniform float uMaxY;
      uniform float uSweepX;
      uniform float uRiseY;
      uniform float uWireOpacity;
      uniform vec3 uAccent;
      varying vec3 vWorldPos;
      varying vec3 vViewNormal;
      varying vec3 vViewPos;
      void main() {
        if (uWireOpacity <= 0.005) discard;
        float normX = clamp((vWorldPos.x - uMinX) / max(0.0001, uMaxX - uMinX), 0.0, 1.0);
        if (normX > uSweepX) discard;
        float normY = clamp((vWorldPos.y - uMinY) / max(0.0001, uMaxY - uMinY), 0.0, 1.0);
        if (uRiseY > 0.002 && normY < uRiseY - 0.006) discard;

        vec3 n = normalize(vViewNormal);
        vec3 v = normalize(-vViewPos);
        float rim = pow(1.0 - abs(dot(n, v)), 2.2);
        float crease = smoothstep(0.16, 0.52, length(fwidth(n)));

        float cy = normY * 16.0;
        float fy = abs(fract(cy - 0.5) - 0.5) / max(0.0005, fwidth(cy));
        float lineY = 1.0 - smoothstep(0.0, 1.35, fy);

        float cx = normX * 12.0;
        float fx = abs(fract(cx - 0.5) - 0.5) / max(0.0005, fwidth(cx));
        float lineX = 1.0 - smoothstep(0.0, 1.35, fx);

        float contour = max(lineY, lineX * 0.7);
        float alpha = clamp(max(max(rim * 0.85, crease * 0.9), contour * 0.52), 0.0, 1.0) * uWireOpacity;
        if (alpha < 0.04) discard;
        gl_FragColor = vec4(uAccent, alpha);
      }
    `,
  })
}

function createFrontHaloMaterial(u: BuildUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: {
      uFrontGlow: u.uFrontGlow,
      uAccent: u.uAccent,
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uFrontGlow;
      uniform vec3 uAccent;
      varying vec2 vUv;
      void main() {
        if (uFrontGlow <= 0.01) discard;
        vec2 p = vUv * 2.0 - 1.0;
        float r = length(p);
        float ring = smoothstep(1.0, 0.28, r);
        float rim = smoothstep(0.86, 0.62, r) * smoothstep(0.25, 0.62, r);
        float alpha = (ring * 0.14 + rim * 0.24) * uFrontGlow;
        if (alpha < 0.005) discard;
        gl_FragColor = vec4(uAccent, alpha);
      }
    `,
  })
}

type DimDomNode = {
  key: 'width' | 'depth' | 'height'
  g: SVGGElement
  main: SVGLineElement
  tickA: SVGLineElement
  tickB: SVGLineElement
  pill: HTMLSpanElement
}

function createDimsOverlay(host: HTMLElement) {
  const layer = document.createElement('div')
  layer.className = 'build-dims-layer'
  layer.setAttribute('aria-hidden', 'true')
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('class', 'build-dims-svg')
  layer.appendChild(svg)

  const keys: ('width' | 'depth' | 'height')[] = ['width', 'depth', 'height']
  const nodes: DimDomNode[] = keys.map((key) => {
    const g = document.createElementNS('http://www.w3.org/2000/svg', 'g')
    const main = document.createElementNS('http://www.w3.org/2000/svg', 'line')
    const tickA = document.createElementNS('http://www.w3.org/2000/svg', 'line')
    const tickB = document.createElementNS('http://www.w3.org/2000/svg', 'line')
    g.append(main, tickA, tickB)
    svg.appendChild(g)
    const pill = document.createElement('span')
    pill.className = 'build-dim-pill'
    layer.appendChild(pill)
    return { key, g, main, tickA, tickB, pill }
  })

  host.appendChild(layer)
  return {
    layer,
    nodes,
    dispose() {
      layer.remove()
    },
  }
}

export function createBuildAnimator({
  element,
  scene,
  camera,
  controls,
  object,
  bounds,
  dims,
  renderBase,
}: BuildAnimatorOptions): BuildAnimator {
  object.updateMatrixWorld(true)
  const box = new THREE.Box3().setFromObject(object)
  const size = box.getSize(new THREE.Vector3())
  const settledPos = camera.position.clone()
  const settledTarget = controls.target.clone()

  // Count triangles once up front to decide crisp EdgesGeometry vs zero-alloc GPU blueprint shader.
  let totalTriangles = 0
  const meshes: THREE.Mesh[] = []
  object.traverse((node) => {
    if (node instanceof THREE.Mesh && node.geometry) {
      meshes.push(node)
      const geo = node.geometry
      totalTriangles += geo.index ? geo.index.count / 3 : (geo.attributes.position?.count ?? 0) / 3
    }
  })
  const useGpuBlueprint = totalTriangles > HIGH_POLY_TRIANGLE_THRESHOLD

  const uniforms: BuildUniforms = {
    uMinX: { value: box.min.x },
    uMaxX: { value: box.max.x },
    uMinY: { value: box.min.y },
    uMaxY: { value: box.max.y },
    uSweepX: { value: 1 },
    uRiseY: { value: 1 },
    uFrontGlow: { value: 0 },
    uWireOpacity: { value: 0 },
    uCutActive: { value: 0 },
    uCutY: { value: 1 },
    uAccent: { value: new THREE.Color(ACCENT_HEX[useTheme.getState().theme]) },
    uSolidOpacity: { value: 1 },
  }

  let rigReady = false
  let solidMat: THREE.MeshStandardMaterial | null = null
  let wireMat: THREE.ShaderMaterial | null = null
  let haloMat: THREE.ShaderMaterial | null = null
  let wireGroup: THREE.Group | null = null
  let frontHalo: THREE.Mesh | null = null
  const ownedGeometries: THREE.BufferGeometry[] = []
  const originalMaterials = new Map<THREE.Mesh, THREE.Material | THREE.Material[]>()
  let dimsOverlay: ReturnType<typeof createDimsOverlay> | null = null

  const ensureRig = () => {
    if (rigReady) return
    rigReady = true
    solidMat = createSolidBuildMaterial(uniforms)
    wireMat = useGpuBlueprint ? createGpuBlueprintMaterial(uniforms) : createLineWireMaterial(uniforms)
    haloMat = createFrontHaloMaterial(uniforms)

    wireGroup = new THREE.Group()
    wireGroup.name = 'm3d-build-wire'
    object.updateMatrixWorld(true)

    for (const mesh of meshes) {
      originalMaterials.set(mesh, mesh.material)
      mesh.material = solidMat
      if (useGpuBlueprint) {
        const overlay = new THREE.Mesh(mesh.geometry, wireMat)
        overlay.matrixAutoUpdate = false
        overlay.matrix.copy(mesh.matrixWorld)
        overlay.renderOrder = 2
        wireGroup.add(overlay)
      } else {
        const edges = new THREE.EdgesGeometry(mesh.geometry, 14)
        ownedGeometries.push(edges)
        const lines = new THREE.LineSegments(edges, wireMat)
        lines.matrixAutoUpdate = false
        lines.matrix.copy(mesh.matrixWorld)
        lines.renderOrder = 2
        wireGroup.add(lines)
      }
    }
    scene.add(wireGroup)

    const haloGeo = new THREE.PlaneGeometry(Math.max(1, size.x * 1.5), Math.max(1, size.z * 1.5))
    haloGeo.rotateX(-Math.PI / 2)
    ownedGeometries.push(haloGeo)
    frontHalo = new THREE.Mesh(haloGeo, haloMat)
    frontHalo.position.set((box.min.x + box.max.x) / 2, box.min.y, (box.min.z + box.max.z) / 2)
    frontHalo.visible = false
    frontHalo.renderOrder = 3
    scene.add(frontHalo)
  }

  const restoreOriginalMaterials = () => {
    if (!rigReady) return
    for (const [mesh, mat] of originalMaterials) {
      mesh.material = mat
    }
    if (wireGroup) wireGroup.visible = false
    if (frontHalo) frontHalo.visible = false
    if (dimsOverlay) {
      dimsOverlay.layer.style.opacity = '0'
      dimsOverlay.layer.style.display = 'none'
    }
  }

  const activateBuildMaterials = () => {
    ensureRig()
    if (!solidMat) return
    for (const mesh of meshes) {
      mesh.material = solidMat
    }
    if (wireGroup) wireGroup.visible = true
  }

  // Internal animation state
  let state: BuildAnimationState = {
    mode: 'idle',
    stage: 'getting-started',
    rebuild: false,
    revision: 0,
    reducedMotion: false,
  }
  let rafId = 0
  let disposed = false
  let lastFrameMs = 0
  let buildElapsedSec = 0
  let settleElapsedSec = 0
  let settleStartPos = settledPos.clone()
  let settleStartTarget = settledTarget.clone()
  let freshReveal = true
  let dimsDraw = 0
  let dimsAlpha = 0
  let lastRevision = -1

  // Reusable vectors for zero-GC dimension projection during animation.
  const tmpRight = new THREE.Vector3()
  const tmpPoint = new THREE.Vector3()

  const updateBuildDims = () => {
    if (!bounds || !dims || dimsAlpha <= 0.005) {
      if (dimsOverlay) {
        dimsOverlay.layer.style.opacity = '0'
        dimsOverlay.layer.style.display = 'none'
      }
      return
    }
    if (!dimsOverlay) dimsOverlay = createDimsOverlay(element)
    const width = element.clientWidth
    const height = element.clientHeight
    if (width < 40 || height < 40) return

    dimsOverlay.layer.style.display = 'block'
    dimsOverlay.layer.style.opacity = dimsAlpha.toFixed(3)

    const bSize = bounds.getSize(new THREE.Vector3())
    const span = Math.max(bSize.x, bSize.y, bSize.z)
    if (span <= 0) return
    const pad = span * 0.09
    const { min, max } = bounds
    const cam = camera.position
    const topView = Math.abs(cam.y - (min.y + max.y) / 2) > Math.max(Math.abs(cam.x), Math.abs(cam.z)) * 2.5

    const wZ = topView ? min.z - pad : cam.z >= 0 ? min.z : max.z
    const wY = topView ? max.y : max.y + pad
    const dX = cam.x >= 0 ? min.x - (topView ? pad : 0) : max.x + (topView ? pad : 0)
    const dY = topView ? max.y : max.y + pad

    tmpRight.set(1, 0, 0).applyQuaternion(camera.quaternion)
    let bestEdgeX = max.x
    let bestEdgeZ = max.z
    let bestDot = -Infinity
    for (const x of [min.x, max.x]) {
      for (const z of [min.z, max.z]) {
        const dot = x * tmpRight.x + z * tmpRight.z
        if (dot > bestDot) {
          bestDot = dot
          bestEdgeX = x
          bestEdgeZ = z
        }
      }
    }
    const upX = bestEdgeX + tmpRight.x * pad
    const upZ = bestEdgeZ + tmpRight.z * pad

    const segs: [THREE.Vector3, THREE.Vector3, string][] = [
      [new THREE.Vector3(min.x, wY, wZ), new THREE.Vector3(max.x, wY, wZ), `${dims[0]} mm`],
      [new THREE.Vector3(dX, dY, min.z), new THREE.Vector3(dX, dY, max.z), `${dims[1]} mm`],
      [new THREE.Vector3(upX, min.y, upZ), new THREE.Vector3(upX, max.y, upZ), `${dims[2]} mm`],
    ]

    const drawFrac = state.reducedMotion ? 1 : easeOutCubic(dimsDraw)
    const pillOpacity = state.reducedMotion ? dimsAlpha : Math.max(0, Math.min(1, (dimsDraw - 0.45) / 0.45)) * dimsAlpha

    for (let i = 0; i < 3; i++) {
      const node = dimsOverlay.nodes[i]
      const [a, b, label] = segs[i]
      tmpPoint.copy(a).project(camera)
      const p1x = ((tmpPoint.x + 1) / 2) * width
      const p1y = ((1 - tmpPoint.y) / 2) * height
      const p1z = tmpPoint.z
      tmpPoint.copy(b).project(camera)
      const p2x = ((tmpPoint.x + 1) / 2) * width
      const p2y = ((1 - tmpPoint.y) / 2) * height
      const p2z = tmpPoint.z
      const len = Math.hypot(p2x - p1x, p2y - p1y)
      if (p1z > 1 || p2z > 1 || len < 36) {
        node.g.style.display = 'none'
        node.pill.style.display = 'none'
        continue
      }
      node.g.style.display = ''
      node.pill.style.display = ''
      const tx = (-(p2y - p1y) / len) * 6
      const ty = ((p2x - p1x) / len) * 6

      node.main.setAttribute('x1', p1x.toFixed(1))
      node.main.setAttribute('y1', p1y.toFixed(1))
      node.main.setAttribute('x2', p2x.toFixed(1))
      node.main.setAttribute('y2', p2y.toFixed(1))
      node.main.setAttribute('stroke-dasharray', len.toFixed(1))
      node.main.setAttribute('stroke-dashoffset', (len * (1 - drawFrac)).toFixed(1))

      node.tickA.setAttribute('x1', (p1x - tx).toFixed(1))
      node.tickA.setAttribute('y1', (p1y - ty).toFixed(1))
      node.tickA.setAttribute('x2', (p1x + tx).toFixed(1))
      node.tickA.setAttribute('y2', (p1y + ty).toFixed(1))
      node.tickA.style.opacity = drawFrac > 0.05 ? '1' : '0'

      node.tickB.setAttribute('x1', (p2x - tx).toFixed(1))
      node.tickB.setAttribute('y1', (p2y - ty).toFixed(1))
      node.tickB.setAttribute('x2', (p2x + tx).toFixed(1))
      node.tickB.setAttribute('y2', (p2y + ty).toFixed(1))
      node.tickB.style.opacity = drawFrac > 0.92 ? '1' : '0'

      const mx = Math.max(46, Math.min(width - 46, (p1x + p2x) / 2))
      const my = Math.max(22, Math.min(height - 22, (p1y + p2y) / 2))
      node.pill.textContent = label
      node.pill.style.left = `${mx.toFixed(1)}px`
      node.pill.style.top = `${my.toFixed(1)}px`
      node.pill.style.opacity = pillOpacity.toFixed(3)
    }
  }

  const updateHaloTransform = () => {
    if (!frontHalo) return
    const show = uniforms.uFrontGlow.value > 0.01 && uniforms.uRiseY.value > 0.01 && uniforms.uRiseY.value < 0.995
    frontHalo.visible = show
    if (show) {
      frontHalo.position.y = THREE.MathUtils.lerp(box.min.y, box.max.y, uniforms.uRiseY.value)
    }
  }

  const syncSolidTransparency = () => {
    if (!solidMat) return
    const needTransparent = uniforms.uSolidOpacity.value < 0.999
    if (solidMat.transparent !== needTransparent) {
      solidMat.transparent = needTransparent
      solidMat.needsUpdate = true
    }
  }

  const stopLoop = () => {
    if (rafId !== 0) {
      window.cancelAnimationFrame(rafId)
      rafId = 0
    }
  }

  const startLoop = () => {
    if (disposed || rafId !== 0) return
    if (typeof document !== 'undefined' && document.hidden) return
    lastFrameMs = 0
    rafId = window.requestAnimationFrame(tick)
  }

  const stepReducedMotion = (dt: number): boolean => {
    // Reduce Motion: fades only. Camera never moves, no sweeps, no glowing moving edge, no cuts.
    camera.position.copy(settledPos)
    controls.target.copy(settledTarget)
    camera.lookAt(settledTarget)
    uniforms.uSweepX.value = 1
    uniforms.uRiseY.value = 1
    uniforms.uFrontGlow.value = 0
    uniforms.uCutActive.value = 0
    uniforms.uCutY.value = 1

    let targetWire = 0
    let targetSolid = 1
    let targetDims = 0
    if (state.mode === 'building') {
      if (!freshReveal) {
        targetWire = state.stage === 'outline' || state.stage === 'shaping' ? 0.3 : 0
        targetSolid = 1
        targetDims = state.stage === 'checking' || state.stage === 'writing-guide' || state.stage === 'print-file' ? 1 : 0
      } else if (state.stage === 'getting-started' || state.stage === 'outline') {
        targetWire = 0.88
        targetSolid = 0
      } else if (state.stage === 'shaping') {
        targetWire = 0.38
        targetSolid = 0.72
      } else {
        targetWire = 0
        targetSolid = 1
        targetDims = 1
      }
    }

    uniforms.uWireOpacity.value = smoothMove(uniforms.uWireOpacity.value, targetWire, 9, dt)
    uniforms.uSolidOpacity.value = smoothMove(uniforms.uSolidOpacity.value, targetSolid, 9, dt)
    dimsDraw = 1
    dimsAlpha = smoothMove(dimsAlpha, targetDims, 9, dt)
    syncSolidTransparency()
    updateHaloTransform()

    const settled =
      Math.abs(uniforms.uWireOpacity.value - targetWire) < 0.002 &&
      Math.abs(uniforms.uSolidOpacity.value - targetSolid) < 0.002 &&
      Math.abs(dimsAlpha - targetDims) < 0.002

    if (state.mode === 'settling' && settled) {
      finishSettle()
      return false
    }
    // Under Reduce Motion, stop RAF as soon as the fade reaches its target!
    return !settled
  }

  const finishSettle = () => {
    stopLoop()
    state = { ...state, mode: 'idle' }
    uniforms.uRiseY.value = 1
    uniforms.uSweepX.value = 1
    uniforms.uFrontGlow.value = 0
    uniforms.uWireOpacity.value = 0
    uniforms.uCutActive.value = 0
    uniforms.uCutY.value = 1
    uniforms.uSolidOpacity.value = 1
    dimsAlpha = 0
    restoreOriginalMaterials()
    camera.position.copy(settledPos)
    controls.target.copy(settledTarget)
    controls.enabled = true
    controls.update()
    renderBase()
    state.onSettled?.()
  }

  const tick = (nowMs: number) => {
    rafId = 0
    if (disposed) return
    if (typeof document !== 'undefined' && document.hidden) return

    const dt = lastFrameMs === 0 ? 1 / 60 : Math.min(0.05, Math.max(0.001, (nowMs - lastFrameMs) / 1000))
    lastFrameMs = nowMs

    if (state.mode === 'idle' || state.mode === 'frozen') return

    if (state.reducedMotion) {
      const keepRunning = stepReducedMotion(dt)
      renderBase()
      updateBuildDims()
      if (keepRunning) rafId = window.requestAnimationFrame(tick)
      return
    }

    if (state.mode === 'settling') {
      settleElapsedSec += dt
      const p = easeOutCubic(Math.min(1, settleElapsedSec / 0.65))
      uniforms.uRiseY.value = smoothMove(uniforms.uRiseY.value, 1, 10, dt)
      uniforms.uSweepX.value = 1
      uniforms.uFrontGlow.value = smoothMove(uniforms.uFrontGlow.value, 0, 12, dt)
      uniforms.uWireOpacity.value = smoothMove(uniforms.uWireOpacity.value, 0, 12, dt)
      uniforms.uCutActive.value = smoothMove(uniforms.uCutActive.value, 0, 12, dt)
      uniforms.uCutY.value = smoothMove(uniforms.uCutY.value, 1, 12, dt)
      uniforms.uSolidOpacity.value = 1
      dimsAlpha = smoothMove(dimsAlpha, 0, 14, dt)
      syncSolidTransparency()
      updateHaloTransform()

      camera.position.lerpVectors(settleStartPos, settledPos, p)
      controls.target.lerpVectors(settleStartTarget, settledTarget, p)
      camera.lookAt(controls.target)
      renderBase()
      updateBuildDims()

      if (p >= 1 && uniforms.uRiseY.value >= 0.998 && uniforms.uWireOpacity.value <= 0.005) {
        finishSettle()
        return
      }
      rafId = window.requestAnimationFrame(tick)
      return
    }

    // Active building animation
    buildElapsedSec += dt
    uniforms.uSolidOpacity.value = 1
    syncSolidTransparency()

    if (!freshReveal) {
      // Rebuild starting from the part the person already has: solid stays visible with calm blueprint accent.
      uniforms.uSweepX.value = 1
      uniforms.uRiseY.value = 1
      uniforms.uFrontGlow.value = 0
      const targetWire = state.stage === 'outline' || state.stage === 'shaping' ? 0.32 : 0
      uniforms.uWireOpacity.value = smoothMove(uniforms.uWireOpacity.value, targetWire, 4, dt)
      const showDims = state.stage === 'checking' || state.stage === 'writing-guide' || state.stage === 'print-file'
      dimsDraw = showDims ? Math.min(1, dimsDraw + dt * 1.1) : 0
      dimsAlpha = smoothMove(dimsAlpha, showDims ? 1 : 0, 5, dt)
    } else {
      const s = state.stage
      if (s === 'getting-started' || s === 'outline') {
        uniforms.uSweepX.value = Math.min(1, uniforms.uSweepX.value + dt * 0.56)
        uniforms.uRiseY.value = 0
        uniforms.uFrontGlow.value = 0
        uniforms.uWireOpacity.value = smoothMove(uniforms.uWireOpacity.value, 0.92, 6, dt)
        dimsDraw = 0
        dimsAlpha = 0
      } else if (s === 'shaping') {
        if (uniforms.uSweepX.value < 1) {
          uniforms.uSweepX.value = Math.min(1, uniforms.uSweepX.value + dt * 1.5)
        } else {
          // Rise smoothly from bottom to ~0.78 while shaping runs — never fakes 100% before checking.
          const targetRise = 0.78
          uniforms.uRiseY.value = Math.min(targetRise, uniforms.uRiseY.value + dt * 0.24)
        }
        const rising = uniforms.uRiseY.value > 0.01
        const pulse = 0.86 + 0.1 * Math.sin(buildElapsedSec * 2.4)
        uniforms.uFrontGlow.value = smoothMove(uniforms.uFrontGlow.value, rising ? pulse : 0, 7, dt)
        uniforms.uWireOpacity.value = smoothMove(uniforms.uWireOpacity.value, 0.86, 6, dt)
        dimsDraw = 0
        dimsAlpha = 0
      } else {
        // checking, writing-guide, print-file: finish rising to 1.0, fade wire/front, draw real overall sizes.
        uniforms.uSweepX.value = 1
        uniforms.uRiseY.value = Math.min(1, uniforms.uRiseY.value + dt * 0.75)
        const fullySolid = uniforms.uRiseY.value >= 0.99
        uniforms.uFrontGlow.value = smoothMove(uniforms.uFrontGlow.value, fullySolid ? 0 : 0.9, 8, dt)
        uniforms.uWireOpacity.value = smoothMove(uniforms.uWireOpacity.value, fullySolid ? 0 : 0.55, 6, dt)
        if (fullySolid) {
          dimsDraw = Math.min(1, dimsDraw + dt * 0.95)
          dimsAlpha = smoothMove(dimsAlpha, s === 'checking' ? 1 : 0.78, 5, dt)
        }
      }
    }

    // Long-build movements: slow turn, close look, cut through the middle.
    const pose = evaluateLongBuildMotion(buildElapsedSec, settledPos, settledTarget, box, uniforms.uRiseY.value, state.stage)
    camera.position.lerp(pose.cameraPos, 1 - Math.exp(-5 * dt))
    controls.target.lerp(pose.cameraTarget, 1 - Math.exp(-5 * dt))
    camera.lookAt(controls.target)
    uniforms.uCutActive.value = smoothMove(uniforms.uCutActive.value, pose.cutActive, 6, dt)
    uniforms.uCutY.value = pose.cutY

    updateHaloTransform()
    renderBase()
    updateBuildDims()
    rafId = window.requestAnimationFrame(tick)
  }

  const onVisibility = () => {
    if (document.hidden) {
      stopLoop()
    } else if (state.mode === 'building' || state.mode === 'settling') {
      startLoop()
    }
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibility)
  }

  const unsubscribeTheme = useTheme.subscribe(({ theme }) => {
    uniforms.uAccent.value.setHex(ACCENT_HEX[theme])
    if (state.mode === 'frozen' || (state.mode === 'building' && state.reducedMotion)) {
      renderBase()
      updateBuildDims()
    }
  })

  return {
    sync(next) {
      const target: BuildAnimationState = next ?? {
        mode: 'idle',
        stage: 'getting-started',
        rebuild: false,
        revision: 0,
        reducedMotion: false,
      }
      const prevMode = state.mode
      const revisionChanged = lastRevision !== -1 && target.revision !== lastRevision
      lastRevision = target.revision
      state = target

      if (target.mode === 'idle') {
        stopLoop()
        if (rigReady) {
          restoreOriginalMaterials()
          camera.position.copy(settledPos)
          controls.target.copy(settledTarget)
          controls.enabled = true
          controls.update()
          renderBase()
        }
        return
      }

      if (target.mode === 'frozen') {
        // Freeze right at the exact layer & camera pose reached. Zero further RAF.
        stopLoop()
        controls.enabled = false
        if (rigReady) {
          renderBase()
          updateBuildDims()
        }
        return
      }

      if (target.mode === 'settling') {
        if (!rigReady) {
          state = { ...target, mode: 'idle' }
          target.onSettled?.()
          return
        }
        controls.enabled = false
        settleElapsedSec = 0
        settleStartPos = camera.position.clone()
        settleStartTarget = controls.target.clone()
        startLoop()
        return
      }

      // mode === 'building'
      activateBuildMaterials()
      controls.enabled = false

      if (prevMode !== 'building' || revisionChanged) {
        buildElapsedSec = 0
        dimsDraw = 0
        dimsAlpha = 0
        // A mid-build file change always runs a fresh reveal smoothly; a rebuild before any change starts from the existing solid.
        freshReveal = !target.rebuild || revisionChanged
        if (freshReveal) {
          uniforms.uSweepX.value = target.reducedMotion ? 1 : 0
          uniforms.uRiseY.value = target.reducedMotion ? 1 : 0
          uniforms.uFrontGlow.value = 0
          uniforms.uWireOpacity.value = 0.88
          uniforms.uSolidOpacity.value = target.reducedMotion ? 0 : 1
          uniforms.uCutActive.value = 0
          uniforms.uCutY.value = 1
        } else {
          uniforms.uSweepX.value = 1
          uniforms.uRiseY.value = 1
          uniforms.uFrontGlow.value = 0
          uniforms.uWireOpacity.value = 0
          uniforms.uSolidOpacity.value = 1
          uniforms.uCutActive.value = 0
          uniforms.uCutY.value = 1
        }
        syncSolidTransparency()
        updateHaloTransform()
        renderBase()
        updateBuildDims()
      }
      startLoop()
    },

    resize() {
      if (rigReady && (state.mode === 'building' || state.mode === 'settling' || state.mode === 'frozen')) {
        updateBuildDims()
      }
    },

    dispose() {
      disposed = true
      stopLoop()
      unsubscribeTheme()
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility)
      }
      restoreOriginalMaterials()
      if (wireGroup) scene.remove(wireGroup)
      if (frontHalo) scene.remove(frontHalo)
      for (const geo of ownedGeometries) geo.dispose()
      ownedGeometries.length = 0
      solidMat?.dispose()
      wireMat?.dispose()
      haloMat?.dispose()
      dimsOverlay?.dispose()
      dimsOverlay = null
      rigReady = false
    },

    snapshot() {
      return {
        mode: state.mode,
        running: rafId !== 0,
        riseY: uniforms.uRiseY.value,
        sweepX: uniforms.uSweepX.value,
        wireOpacity: uniforms.uWireOpacity.value,
        cutActive: uniforms.uCutActive.value,
        cutY: uniforms.uCutY.value,
        dimsAlpha,
        triangles: totalTriangles,
        useGpuBlueprint,
      }
    },
  }
}
