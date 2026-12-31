import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js'
import { ThreeMFLoader } from 'three/examples/jsm/loaders/3MFLoader.js'
import { inspect, type Inspection } from './modelInspection'
import { measureModel } from './modelMeasurements'
import { readPrintModel } from './printModel'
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

async function parseModel(url: string, ext: string, data: ArrayBuffer, studio: boolean): Promise<THREE.Object3D> {
  const material = clay()
  if (studio) material.color.setHex(0xd9381e)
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
  // A glTF's buffers and textures sit beside it.
  const gltf = await new GLTFLoader().parseAsync(data, url.slice(0, url.split('?')[0].lastIndexOf('/') + 1))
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

type Props = {
  url: string
  ext: string
  studio?: boolean
  still?: { fallback: ReactNode; onFail?: () => void }
  reset?: number
  retry?: boolean
  /**
   * `away` is why the model's file cannot be asked for now: the phone's computer is out of reach, or its file list is not
   * read again yet. No file is asked for then, no retry is offered, and these words stand in for a failure's.
   *
   * `changed` is told that the computer holds another file than the listed one, which is not shown.
   */
  mobile?: { full: boolean; tools: (view: Inspection) => ReactNode; panel?: (copy: ModelCopy) => ReactNode; away?: string; changed?: () => void }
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
export default function ModelView({ url, ext, reset = 0, retry = false, mobile, still, studio = false }: Props) {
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
  const [copy, setCopy] = useState<ModelCopy>('loading')
  const keepCopy = !!mobile?.panel
  const [view, setView] = useState<Inspection>()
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
    // A still has no turn to show its shape by, so its faces take clearly different light.
    scene.add(preview ? new THREE.HemisphereLight(0xffffff, 0x77736b, 1.3) : new THREE.HemisphereLight(0xffffff, 0xb8b4ac, studio ? 1.6 : 2.2))
    const sun = new THREE.DirectionalLight(0xffffff, preview ? 3 : studio ? 2.6 : 1.6)
    scene.add(sun)
    const camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 100000)
    const controls = new OrbitControls(camera, renderer.domElement)
    controls.enabled = !preview
    controlling.current = controls
    const render = () => {
      sun.position.copy(camera.position)
      if (studio || preview) sun.position.normalize().add(new THREE.Vector3(-0.85, 1, 0))
      renderer.render(scene, camera)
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
    const load = async () => {
      const response = await fetch(url)
      if (disposed) return
      if (!response.ok) {
        // The phone's answer for a file that is not the listed size (`src-mobile/src/remote.rs`).
        if (response.status === 412) mobile?.changed?.()
        throw new Error((await response.text()) || 'There was no answer.')
      }
      const data = await response.arrayBuffer()
      if (disposed) return
      // The phone reads a 3MF itself: it gives sizes to print by, so it must know what is printed and how large.
      const print = phone && ext === '3mf' ? readPrintModel(data, clay()) : undefined
      const object = print ? zUp(print.object) : await parseModel(url, ext, data, studio)
      if (disposed) return disposeModel(object)
      if (phone || studio || preview) {
        let measurements: ReturnType<typeof measureModel>
        try {
          measurements = measureModel(object, ext, print)
        } catch (err) {
          disposeModel(object)
          throw err
        }
        scene.add(object)
        present.current = inspect(object, measurements, camera, controls, full.current, (size, cell) => {
          span = size
          step = cell
          paint(useTheme.getState().theme)
        }, setView)
        resize()
        if (keepCopy) {
          // Only the File survives parsing. The share sheet uses it directly, even after a cancelled share.
          const type = ext === 'glb' ? 'model/gltf-binary' : ext === 'gltf' ? 'model/gltf+json' : `model/${ext}`
          setCopy({ file: new File([data], fileName(url), { type }), line: measurements.whole.line })
        }
        setLoaded(true)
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
    load().catch((err: unknown) => {
      if (disposed) return
      // A download the link cut can give up only after the link is back, so nothing else would ask for it again.
      if (interrupted.current && !unreachable.current) setAttempt((n) => n + 1)
      else {
        setError(err instanceof Error ? err.message : String(err))
        onStillFail.current?.()
      }
    })

    return () => {
      disposed = true
      unsubscribe()
      observer.disconnect()
      grid?.dispose()
      controls.dispose()
      present.current = null
      disposeModel(scene)
      renderer.domElement.removeEventListener('webglcontextlost', lost)
      renderer.dispose()
      element.removeChild(renderer.domElement)
    }
  }, [url, ext, attempt, phone, keepCopy, studio, preview])

  // Each new `reset` turns the view back to its first angle, and the model stays loaded. A model that failed to load
  // is loaded again.
  useEffect(() => {
    if (reset === 0) return
    if (error !== null) setAttempt((n) => n + 1)
    else controlling.current?.reset()
  }, [reset])

  return (
    <>
      <div className="model-view" ref={host} tabIndex={retry ? -1 : undefined} data-testid="model-view" role={loaded ? 'img' : 'group'} aria-label={error ? undefined : loaded ? `3D model ${fileName(url)}` : 'Loading the 3D model'} aria-busy={!loaded && !error}>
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
      </div>
      {loaded && view && mobile?.full && mobile.tools(view)}
      {loaded && view && studio && <ViewControls view={view} />}
      {mobile?.panel?.(error ? 'failed' : copy)}
    </>
  )
}

function ViewControls({ view }: { view: Inspection }) {
  const [sizes, setSizes] = useState(true)
  return (
    <>
      <div className="view-controls" role="group" aria-label="Model view">
        {(['Turn', 'Front', 'Side', 'Top'] as const).map((angle) => (
          <button key={angle} type="button" aria-pressed={view.angle === angle} onClick={() => view.turn(angle)}>{angle}</button>
        ))}
        {view.line && <button type="button" className="sizes" aria-pressed={sizes} onClick={() => setSizes(!sizes)}>Sizes</button>}
      </div>
      {sizes && view.line && <output className="model-size">{view.line}</output>}
    </>
  )
}
