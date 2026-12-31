import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js'
import { ThreeMFLoader } from 'three/examples/jsm/loaders/3MFLoader.js'
import { createBuildAnimator, type BuildAnimationState, type BuildAnimator } from './buildAnimation'
import { inspect, type Inspection } from './modelInspection'
import { measureModel } from './modelMeasurements'
import { readPrintModel } from './printModel'
import { projectSizeLines, type ProjectedSizeLine } from './sizeLines'
import SizeOverlay, { type SizeOverlaySpec } from './SizeOverlay'
import { useTheme, type Theme } from './theme'

/**
 * The scene's background and grid lines in each theme. Dark is true black, the app's `--s-bg`. The light background is
 * the scene's own color, which no `studio.css` token holds.
 */
const SCENE: Record<Theme, { background: number; axis: number; line: number }> = {
  light: { background: 0xf6f6f4, axis: 0xc9c6bf, line: 0xe2e0db },
  dark: { background: 0x000000, axis: 0x3d3d3d, line: 0x1f1f1f },
}

/** The camera's vertical view, in degrees, in a view at least as wide as it is tall. */
const FOV = 40

const clay = () => new THREE.MeshStandardMaterial({ color: 0xd8d4cc, roughness: 0.65, metalness: 0.05 })

/** The file a URL names, without its version: a rebuilt part is the same file. A saved version is a file of its own. */
function sourceOf(url: string) {
  const [path, query = ''] = url.split('?')
  const saved = /(?:^|&)saved=\d+(?=&|$)/.exec(query)?.[0]?.replace(/^&/, '')
  return saved ? `${path}?${saved}` : path
}

async function parseModel(url: string, ext: string, data: ArrayBuffer): Promise<THREE.Object3D> {
  const material = clay()
  if (ext === 'stl') {
    const geometry = new STLLoader().parse(data)
    geometry.computeVertexNormals()
    return zUp(new THREE.Mesh(geometry, material))
  }
  if (ext === '3mf') {
    const group = new ThreeMFLoader().parse(data)
    let meshes = 0
    group.traverse((node) => {
      if (node instanceof THREE.Mesh) {
        meshes += 1
        node.material = material
      }
    })
    if (meshes === 0) throw new Error('This 3MF holds no shapes the viewer can read.')
    return zUp(group)
  }
  // A glTF's buffers and textures sit beside it. Keep any `?saved=<N>` query on companion files too.
  const [cleanUrl, query = ''] = url.split('?')
  const savedMatch = /(?:^|&)saved=\d+(?=&|$)/.exec(query)
  const manager = new THREE.LoadingManager()
  if (savedMatch) {
    const suffix = savedMatch[0].replace(/^&/, '')
    manager.setURLModifier((resource) =>
      resource.startsWith('data:') || resource.startsWith('blob:') || resource.includes('?') ? resource : `${resource}?${suffix}`,
    )
  }
  const gltf = await new GLTFLoader(manager).parseAsync(data, cleanUrl.slice(0, cleanUrl.lastIndexOf('/') + 1))
  return gltf.scene
}

function disposeModel(object: THREE.Object3D) {
  object.traverse((node) => {
    if (node instanceof THREE.Mesh || node instanceof THREE.Line || node instanceof THREE.Points) {
      node.geometry.dispose()
      const materials = Array.isArray(node.material) ? node.material : [node.material]
      materials.forEach((m: THREE.Material) => m.dispose())
    }
  })
}

export type ModelCopy = 'loading' | 'failed' | { file: File; line?: string }

/** Normalized spherical orbit pose shared between two compared 3D views so turning one turns the other. */
export type CameraPose = { theta: number; phi: number; radiusRatio: number }

export type CameraSync = {
  onCamera: (pose: CameraPose) => void
  subscribe: (apply: (pose: CameraPose) => void) => () => void
}

type Props = {
  url: string
  ext: string
  studio?: boolean
  /** Shows the 3D/Front/Side/Top and Sizes controls in studio mode. Defaults to true when `studio` is set. */
  controls?: boolean
  /** Optional live build animation state for the studio building screen. */
  build?: BuildAnimationState
  /** Told while a new version of the part is on its way in, when the part on screen is not the newest. */
  onUpdating?: (updating: boolean) => void
  /** Optional peer camera synchronization for side-by-side compare views. */
  sync?: CameraSync
  still?: { fallback: ReactNode; onFail?: () => void }
  reset?: number
  retry?: boolean
  sizeOverlay?: SizeOverlaySpec
  /**
   * `away` is why the model's file cannot be asked for now: the phone's computer is out of reach, or its file list is not
   * read again yet. No file is asked for then, no retry is offered, and these words stand in for a failure's.
   *
   * `changed` is told that the computer holds another file than the listed one, which is not shown.
   */
  mobile?: { full: boolean; tools: (view: Inspection) => ReactNode; panel?: (copy: ModelCopy) => ReactNode; away?: string; changed?: () => void }
}

type DimSegment = {
  key: 'width' | 'depth' | 'height'
  x1: number
  y1: number
  x2: number
  y2: number
  mx: number
  my: number
  tx: number
  ty: number
  label: string
}

/** Projects the model's real overall width, depth, and height bounding edges into 2D screen coordinates. */
function projectDims(
  bounds: THREE.Box3,
  dims: [string, string, string],
  camera: THREE.PerspectiveCamera,
  width: number,
  height: number,
): DimSegment[] {
  if (width < 40 || height < 40) return []
  const size = bounds.getSize(new THREE.Vector3())
  const span = Math.max(size.x, size.y, size.z)
  if (span <= 0) return []
  const pad = span * 0.09
  const { min, max } = bounds
  const cam = camera.position
  const topView = Math.abs(cam.y - (min.y + max.y) / 2) > Math.max(Math.abs(cam.x), Math.abs(cam.z)) * 2.5

  const wZ = topView ? min.z - pad : cam.z >= 0 ? min.z : max.z
  const wY = topView ? max.y : max.y + pad
  const dX = cam.x >= 0 ? min.x - (topView ? pad : 0) : max.x + (topView ? pad : 0)
  const dY = topView ? max.y : max.y + pad
  // The height stands beside the part, along whichever upright edge is farthest right in this view.
  const right = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion)
  const upright = [min.x, max.x].flatMap((x) => [min.z, max.z].map((z) => new THREE.Vector3(x, 0, z)))
    .reduce((best, edge) => (edge.dot(right) > best.dot(right) ? edge : best))
    .addScaledVector(right, pad)

  const axes: { key: DimSegment['key']; a: THREE.Vector3; b: THREE.Vector3; label: string }[] = [
    { key: 'width', a: new THREE.Vector3(min.x, wY, wZ), b: new THREE.Vector3(max.x, wY, wZ), label: `${dims[0]} mm` },
    { key: 'depth', a: new THREE.Vector3(dX, dY, min.z), b: new THREE.Vector3(dX, dY, max.z), label: `${dims[1]} mm` },
    { key: 'height', a: upright.clone().setY(min.y), b: upright.clone().setY(max.y), label: `${dims[2]} mm` },
  ]

  const project = (point: THREE.Vector3) => {
    const p = point.clone().project(camera)
    return { x: ((p.x + 1) / 2) * width, y: ((1 - p.y) / 2) * height, z: p.z }
  }

  const out: DimSegment[] = []
  for (const axis of axes) {
    const p1 = project(axis.a)
    const p2 = project(axis.b)
    if (p1.z > 1 || p2.z > 1) continue
    const dx = p2.x - p1.x
    const dy = p2.y - p1.y
    const len = Math.hypot(dx, dy)
    if (len < 36) continue
    const tx = (-dy / len) * 6
    const ty = (dx / len) * 6
    const mx = Math.max(46, Math.min(width - 46, (p1.x + p2.x) / 2))
    const my = Math.max(22, Math.min(height - 22, (p1.y + p2.y) / 2))
    out.push({ key: axis.key, x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y, mx, my, tx, ty, label: axis.label })
  }
  return out
}

/** The file a model URL names, for the view's label. */
const fileName = (url: string) => decodeURIComponent(url.split('?')[0].split('/').pop() ?? '')

/** STL and 3MF files are Z-up like the printer. three.js is Y-up. */
function zUp(object: THREE.Object3D): THREE.Object3D {
  object.rotation.x = -Math.PI / 2
  return object
}

/**
 * A simple orbit viewer. It draws only when the view or the theme changes, so an idle
 * preview costs nothing.
 */
export default function ModelView({ url, ext, reset = 0, retry = false, mobile, still, studio = false, controls: showControls = studio, sizeOverlay, build, sync, onUpdating }: Props) {
  const preview = still !== undefined
  const onStillFail = useRef(still?.onFail)
  onStillFail.current = still?.onFail
  const host = useRef<HTMLDivElement>(null)
  /** The viewer's controls, so a reset turns the same view back without loading the model again. */
  const controlling = useRef<OrbitControls | null>(null)
  const away = mobile?.away
  /** Why no model shows. A viewer opened while its file cannot be asked for starts with that, so it loads once it can. */
  const [error, setError] = useState<string | null>(away ?? null)
  /** Bumped when a reset finds the model never loaded, which loads it again. */
  const [attempt, setAttempt] = useState(0)
  // A model that failed while it could not be asked for loads again by itself once it can. That is decided while
  // drawing, so no frame says it could not be shown.
  const [wasAway, setWasAway] = useState(away)
  if (wasAway !== away) {
    setWasAway(away)
    if (!away && error !== null) {
      setError(null)
      setAttempt((n) => n + 1)
    }
  }
  // Whether the file stopped being askable at some point since the newest download began, and whether it still is not.
  const interrupted = useRef(false)
  const unreachable = useRef(away)
  useLayoutEffect(() => {
    unreachable.current = away
    if (away) interrupted.current = true
  }, [away])
  const [loaded, setLoaded] = useState(false)
  // A new version of the part on screen comes into the same view, so the camera and a build's animation go on. Anything
  // else starts a new view.
  const swap = useRef<((url: string) => void) | null>(null)
  /** A new version is on its way in. The animation waits for it, so it does not start again on the old part first. */
  const swapping = useRef(false)
  const [updating, setUpdating] = useState(false)
  // Taken back from the listener that heard it, as Compare moves the current part from one side to the other.
  useEffect(() => {
    onUpdating?.(updating)
    return () => onUpdating?.(false)
  }, [updating, onUpdating])
  const [wanted, setWanted] = useState(url)
  if (wanted !== url) {
    setWanted(url)
    if (!(studio && loaded && error === null && sourceOf(url) === sourceOf(wanted))) setAttempt((n) => n + 1)
  }
  const [copy, setCopy] = useState<ModelCopy>('loading')
  const keepCopy = !!mobile?.panel
  const [view, setView] = useState<Inspection>()
  const [sizes, setSizes] = useState(true)
  const [dimLines, setDimLines] = useState<DimSegment[]>([])
  const [sizeLines, setSizeLines] = useState<ProjectedSizeLine[]>([])
  const viewRef = useRef<Inspection | undefined>(undefined)
  viewRef.current = view
  const sizeOverlayRef = useRef(sizeOverlay)
  sizeOverlayRef.current = sizeOverlay
  const savedCamera = useRef<{ baseUrl: string; position: THREE.Vector3; target: THREE.Vector3; zoom: number } | null>(null)
  const updateSizeOverlay = useRef<(() => void) | null>(null)
  const showControlsRef = useRef(showControls)
  showControlsRef.current = showControls
  const buildRef = useRef(build)
  buildRef.current = build
  const syncRef = useRef(sync)
  syncRef.current = sync
  const animatorRef = useRef<BuildAnimator | null>(null)
  const refreshDimsRef = useRef<(() => void) | null>(null)
  const phone = mobile !== undefined
  const full = useRef(false)
  const present = useRef<((full: boolean) => void) | null>(null)
  useLayoutEffect(() => {
    full.current = mobile?.full ?? false
    present.current?.(full.current)
  }, [mobile?.full])

  useEffect(() => {
    const element = host.current
    if (!element) return
    setError(away ?? null)
    setLoaded(false)
    setCopy('loading')
    setView(undefined)
    setDimLines([])
    setSizeLines([])
    const baseUrl = sourceOf(url)
    let modelMatrix: THREE.Matrix4 | null = null
    let modelReady = false
    let baseRadius = 0
    let applyingSync = false
    let unsubSync: (() => void) | undefined
    // The computer sends the file as it is now, which need not be what an old list says.
    if (away) return
    interrupted.current = false
    let renderer: THREE.WebGLRenderer
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: studio || preview })
    } catch (err) {
      setError(`This ${phone ? 'device' : 'Mac'} could not start 3D drawing. ${err instanceof Error ? err.message : String(err)}`)
      onStillFail.current?.()
      return
    }
    renderer.setPixelRatio(window.devicePixelRatio)
    element.appendChild(renderer.domElement)
    // The system can take the drawing context back, as when a graphics card resets. The view would stay blank.
    const lost = () => {
      setError('The 3D view stopped drawing.')
      onStillFail.current?.()
    }
    renderer.domElement.addEventListener('webglcontextlost', lost)
    const scene = new THREE.Scene()
    // Match the relit clay look on both the home still and live studio viewer so faces separate clearly in light and dark.
    const lit = studio || preview
    scene.add(lit ? new THREE.HemisphereLight(0xffffff, 0x77736b, 1.3) : new THREE.HemisphereLight(0xffffff, 0xb8b4ac, 2.2))
    const sun = new THREE.DirectionalLight(0xffffff, lit ? 3 : 1.6)
    scene.add(sun)
    const camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 100000)
    let controls = new OrbitControls(camera, renderer.domElement)
    controls.enabled = !preview
    controlling.current = controls
    /** The model in the scene now. */
    let shown: THREE.Object3D | undefined
    const updateSizesOverlay = () => {
      if (!studio || !showControlsRef.current) return
      const overlay = sizeOverlayRef.current
      if (!overlay || !modelMatrix) {
        setSizeLines([])
        return
      }
      setSizeLines(
        projectSizeLines(overlay.sizes, overlay.draft, overlay.activeId, modelMatrix, camera, element.clientWidth, element.clientHeight),
      )
    }
    updateSizeOverlay.current = updateSizesOverlay
    const updateDims = () => {
      if (!studio || !showControlsRef.current) return
      const current = viewRef.current
      if (current?.dims && current.bounds) {
        setDimLines(projectDims(current.bounds, current.dims, camera, element.clientWidth, element.clientHeight))
      }
      updateSizesOverlay()
    }
    refreshDimsRef.current = updateDims
    const render = () => {
      sun.position.copy(camera.position)
      if (lit) sun.position.normalize().add(new THREE.Vector3(-0.85, 1, 0))
      // Only a view the person can turn is worth keeping. A build moves the camera by itself.
      if (modelReady && showControlsRef.current) {
        savedCamera.current = { baseUrl, position: camera.position.clone(), target: controls.target.clone(), zoom: camera.zoom }
      }
      if (modelReady && !applyingSync && baseRadius > 0 && syncRef.current) {
        const offset = camera.position.clone().sub(controls.target)
        const spherical = new THREE.Spherical().setFromVector3(offset)
        syncRef.current.onCamera({ theta: spherical.theta, phi: spherical.phi, radiusRatio: spherical.radius / baseRadius })
      }
      renderer.render(scene, camera)
      updateDims()
    }
    controls.addEventListener('change', render)
    const resize = () => {
      const { clientWidth: width, clientHeight: height } = element
      if (width === 0 || height === 0) return
      renderer.setSize(width, height)
      camera.aspect = width / height
      // A view taller than it is wide, as on a phone, keeps the same width of view, so the part still fits across it.
      camera.fov = camera.aspect >= 1 ? FOV : THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(FOV / 2)) / camera.aspect))
      camera.updateProjectionMatrix()
      render()
      animatorRef.current?.resize()
    }
    const observer = new ResizeObserver(resize)
    observer.observe(element)

    // The grid is sized to the model, so it comes once the model loads.
    let span = 0
    let step: number | undefined
    let grid: THREE.GridHelper | undefined
    const paint = (theme: Theme) => {
      if (studio || preview) return render()
      const colors = SCENE[theme]
      scene.background = new THREE.Color(phone && theme === 'light' ? 0xf0eee9 : colors.background)
      if (grid) {
        scene.remove(grid)
        grid.dispose()
      }
      const cell = full.current ? step : undefined
      const gridSize = cell ? span * 2.5 : Math.ceil((span * 2.5) / 10) * 10
      const divisions = cell ? Math.min(200, Math.ceil(gridSize / (2 * cell)) * 2) : 20
      grid = gridSize > 0 ? new THREE.GridHelper(cell ? cell * divisions : gridSize, divisions, colors.axis, colors.line) : undefined
      if (grid) scene.add(grid)
      render()
    }
    paint(useTheme.getState().theme)
    const unsubscribe = useTheme.subscribe(({ theme }) => paint(theme))

    let disposed = false
    /** The version asked for last. An older one that answers late is dropped. */
    let asked = url
    const load = async (from: string) => {
      const response = await fetch(from)
      if (disposed || asked !== from) return
      if (!response.ok) {
        // The phone's answer for a file that is not the listed size (`src-mobile/src/remote.rs`).
        if (response.status === 412) mobile?.changed?.()
        throw new Error((await response.text()) || 'There was no answer.')
      }
      const data = await response.arrayBuffer()
      if (disposed || asked !== from) return
      // The phone reads a 3MF itself: it gives sizes to print by, so it must know what is printed and how large.
      const print = phone && ext === '3mf' ? readPrintModel(data, clay()) : undefined
      const object = print ? zUp(print.object) : await parseModel(from, ext, data)
      if (disposed || asked !== from) return disposeModel(object)
      if (phone || studio || preview) {
        let measurements: ReturnType<typeof measureModel>
        try {
          measurements = measureModel(object, ext, print)
        } catch (err) {
          disposeModel(object)
          throw err
        }
        const building = buildRef.current !== undefined && buildRef.current.mode !== 'idle'
        const pose = shown && building ? { position: camera.position.clone(), target: controls.target.clone() } : undefined
        if (shown) {
          animatorRef.current?.dispose()
          animatorRef.current = null
          unsubSync?.()
          unsubSync = undefined
          scene.remove(shown)
          disposeModel(shown)
          // The old controls still report the old part's size.
          controls.dispose()
          controls = new OrbitControls(camera, renderer.domElement)
          controls.addEventListener('change', render)
          controlling.current = controls
          modelReady = false
        }
        shown = object
        scene.add(object)
        present.current = inspect(object, measurements, camera, controls, full.current, (size, cell) => {
          span = size
          step = cell
          paint(useTheme.getState().theme)
        }, (next) => {
          viewRef.current = next
          setView(next)
        })
        object.updateMatrixWorld(true)
        modelMatrix = object.matrixWorld.clone()
        baseRadius = Math.max(1e-3, camera.position.distanceTo(controls.target))
        if (savedCamera.current?.baseUrl === baseUrl) {
          camera.position.copy(savedCamera.current.position)
          controls.target.copy(savedCamera.current.target)
          camera.zoom = savedCamera.current.zoom
          camera.updateProjectionMatrix()
          controls.update()
        }
        if (syncRef.current) {
          unsubSync = syncRef.current.subscribe((pose) => {
            if (!modelReady || baseRadius <= 0) return
            applyingSync = true
            try {
              const spherical = new THREE.Spherical(
                Math.max(1e-3, pose.radiusRatio * baseRadius),
                Math.max(0.02, Math.min(Math.PI - 0.02, pose.phi)),
                pose.theta,
              )
              camera.position.copy(controls.target).add(new THREE.Vector3().setFromSpherical(spherical))
              camera.lookAt(controls.target)
              controls.update()
            } finally {
              applyingSync = false
            }
          })
        }
        modelReady = true
        resize()
        updateDims()
        if (studio) {
          const animator = createBuildAnimator({
            element,
            scene,
            camera,
            controls,
            object,
            bounds: viewRef.current?.bounds,
            dims: viewRef.current?.dims,
            renderBase: render,
          })
          animatorRef.current = animator
          if (pose) {
            camera.position.copy(pose.position)
            controls.target.copy(pose.target)
            camera.lookAt(pose.target)
          }
          swapping.current = false
          animator.sync(buildRef.current)
        }
        if (keepCopy) {
          // Only the File survives parsing. The share sheet uses it directly, even after a cancelled share.
          const type = ext === 'glb' ? 'model/gltf-binary' : ext === 'gltf' ? 'model/gltf+json' : `model/${ext}`
          setCopy({ file: new File([data], fileName(url), { type }), line: measurements.whole.line })
        }
        setLoaded(true)
        setUpdating(false)
        return
      }
      scene.add(object)
      const box = new THREE.Box3().setFromObject(object)
      const center = box.getCenter(new THREE.Vector3())
      const size = box.getSize(new THREE.Vector3())
      object.position.sub(new THREE.Vector3(center.x, box.min.y, center.z))
      span = Math.max(size.x, size.y, size.z)
      paint(useTheme.getState().theme)
      controls.target.set(0, size.y / 2, 0)
      camera.position.set(span * 1.2, span * 0.9 + size.y / 2, span * 1.6)
      camera.near = span / 100
      camera.far = span * 100
      camera.updateProjectionMatrix()
      controls.update()
      // The first angle, which a reset goes back to.
      controls.saveState()
      resize()
      setLoaded(true)
    }
    const start = (from: string) => load(from).catch((err: unknown) => {
      if (disposed || asked !== from) return
      swapping.current = false
      setLoaded(false)
      setUpdating(false)
      // A download the link cut can give up only after the link is back, so nothing else would ask for it again.
      if (interrupted.current && !unreachable.current) setAttempt((n) => n + 1)
      else {
        setError(err instanceof Error ? err.message : String(err))
        onStillFail.current?.()
      }
    })
    void start(url)
    swap.current = (next) => {
      if (next === asked) return
      asked = next
      swapping.current = true
      setUpdating(true)
      void start(next)
    }

    return () => {
      disposed = true
      swap.current = null
      swapping.current = false
      setUpdating(false)
      unsubSync?.()
      animatorRef.current?.dispose()
      animatorRef.current = null
      refreshDimsRef.current = null
      unsubscribe()
      observer.disconnect()
      grid?.dispose()
      controls.dispose()
      present.current = null
      updateSizeOverlay.current = null
      disposeModel(scene)
      renderer.domElement.removeEventListener('webglcontextlost', lost)
      // dispose() alone leaves the drawing context to the garbage collector, and quick tab switches run out of them.
      renderer.forceContextLoss()
      renderer.dispose()
      element.removeChild(renderer.domElement)
    }
  }, [ext, attempt, phone, keepCopy, studio, preview])

  useEffect(() => {
    swap.current?.(url)
  }, [url])

  useEffect(() => {
    if (!swapping.current) animatorRef.current?.sync(build)
  }, [build])

  useEffect(() => {
    if (showControls) refreshDimsRef.current?.()
    else {
      setDimLines([])
      setSizeLines([])
    }
  }, [showControls])

  useEffect(() => {
    updateSizeOverlay.current?.()
  }, [sizeOverlay?.sizes, sizeOverlay?.draft, sizeOverlay?.activeId, sizeOverlay?.panelMode])

  // Each new `reset` turns the view back to its first angle, and the model stays loaded. A model that failed to load
  // is loaded again.
  useEffect(() => {
    if (reset === 0) return
    if (error !== null) setAttempt((n) => n + 1)
    else controlling.current?.reset()
  }, [reset])

  return (
    <>
      <div className="model-view" ref={host} tabIndex={retry ? -1 : undefined} data-testid="model-view" role={loaded ? 'img' : 'group'} aria-label={error ? undefined : loaded ? `3D model ${fileName(url)}` : 'Loading the 3D model'} aria-busy={(!loaded || updating) && !error} data-stale={updating || (error !== null && !preview) || undefined}>
        {updating && <p className="model-updating" role="status">Loading the new part…</p>}
        {still && !loaded && still.fallback}
        {!still && error && (
          <p className="preview-note">
            {away ?? `Could not show this model. ${error}`}
            {retry && !away && <button type="button" onClick={() => {
              // This button goes away, so the focus moves to the view around it.
              host.current?.focus()
              setAttempt((n) => n + 1)
            }}>Try again</button>}
          </p>
        )}
        {loaded && studio && showControls && sizes && (!sizeOverlay || sizeOverlay.panelMode === 'closed') && dimLines.length > 0 && (
          <svg className="model-dims" aria-hidden="true">
            {dimLines.map((seg) => (
              <g key={seg.key}>
                <line x1={seg.x1} y1={seg.y1} x2={seg.x2} y2={seg.y2} />
                <line x1={seg.x1 - seg.tx} y1={seg.y1 - seg.ty} x2={seg.x1 + seg.tx} y2={seg.y1 + seg.ty} />
                <line x1={seg.x2 - seg.tx} y1={seg.y2 - seg.ty} x2={seg.x2 + seg.tx} y2={seg.y2 + seg.ty} />
              </g>
            ))}
          </svg>
        )}
        {loaded && studio && showControls && sizes && (!sizeOverlay || sizeOverlay.panelMode === 'closed') && dimLines.map((seg) => (
          <span key={seg.key} className="model-dim-label" style={{ left: seg.mx, top: seg.my }} aria-hidden="true">
            {seg.label}
          </span>
        ))}
        {loaded && studio && showControls && sizeOverlay && (sizes || sizeOverlay.panelMode !== 'closed') && (
          <SizeOverlay
            lines={sizeLines}
            panelMode={sizeOverlay.panelMode}
            rebuilding={sizeOverlay.rebuilding}
            onPick={sizeOverlay.onPickSize}
          />
        )}
      </div>
      {loaded && view && mobile?.full && mobile.tools(view)}
      {loaded && view && studio && showControls && (
        <ViewControls view={view} sizes={sizes} projected={dimLines.length > 0} onSizes={() => setSizes((on) => !on)} />
      )}
      {mobile?.panel?.(error ? 'failed' : copy)}
    </>
  )
}

const STUDIO_ANGLES = [
  ['Turn', '3D'],
  ['Front', 'Front'],
  ['Side', 'Side'],
  ['Top', 'Top'],
] as const

function ViewControls({
  view,
  sizes,
  projected,
  onSizes,
}: {
  view: Inspection
  sizes: boolean
  projected: boolean
  onSizes: () => void
}) {
  return (
    <>
      <div className="view-controls" role="group" aria-label="Model view">
        {STUDIO_ANGLES.map(([angle, label]) => (
          <button key={angle} type="button" aria-pressed={view.angle === angle} onClick={() => view.turn(angle)}>
            {label}
          </button>
        ))}
        {view.line && (
          <>
            <span className="view-sep" aria-hidden="true" />
            <button type="button" className="sizes" aria-pressed={sizes} onClick={onSizes}>
              {sizes ? 'Sizes on' : 'Sizes off'}
            </button>
          </>
        )}
      </div>
      {sizes && view.line && <output className={projected ? 'model-size sr-only' : 'model-size'}>{view.line}</output>}
    </>
  )
}
