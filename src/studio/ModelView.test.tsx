// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Box3, BoxGeometry, Mesh, PerspectiveCamera, Vector3, type Camera, type Color, type Scene } from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { STLExporter } from 'three/examples/jsm/exporters/STLExporter.js'
import ViewerTools from '../mobile/ViewerTools'
import { partsFile } from '../mobile/modelFixture'
import { box, flawed, item, object, printFile, type Flaw } from '../mobile/printFixtures'

const { drawn, cameras, disposed } = vi.hoisted(() => ({ drawn: [] as Scene[], cameras: [] as Camera[], disposed: vi.fn() }))
// jsdom has no WebGL. This renderer keeps each scene it is asked to draw.
vi.mock('three', async (importOriginal) => {
  const three = await importOriginal<typeof import('three')>()
  class WebGLRenderer {
    domElement = document.createElement('canvas')
    setPixelRatio() {}
    setSize() {}
    dispose() { disposed() }
    render(scene: Scene, camera: Camera) {
      cameras.push(camera)
      drawn.push(scene)
    }
  }
  return { ...three, WebGLRenderer }
})

import ModelView from './ModelView'
import { inspect, type Inspection } from './modelInspection'
import { useTheme } from './theme'

// The model never arrives, so only the empty scene is drawn.
const neverArrives = () => new Promise(() => {})
vi.stubGlobal('fetch', neverArrives)

afterEach(() => {
  vi.stubGlobal('fetch', neverArrives)
  cleanup()
  drawn.length = 0
  cameras.length = 0
  disposed.mockClear()
  useTheme.setState({ theme: 'light' })
})

const background = () => (drawn[drawn.length - 1].background as Color).getHex()

describe('ModelView', () => {
  it('draws its scene on the theme background, and again when the theme changes', () => {
    render(<ModelView url="m3dfile://2026-11-06-dock/parts.stl" ext="stl" />)
    expect(background()).toBe(0xf6f6f4)
    act(() => useTheme.getState().toggle())
    expect(background()).toBe(0x000000)
    act(() => useTheme.getState().toggle())
    expect(background()).toBe(0xf6f6f4)
  })

  it('names itself as loading until the model is drawn, which the mobile UI test waits on', async () => {
    const triangle = 'solid t\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid t\n'
    let arrive: (response: Response) => void = () => {}
    vi.stubGlobal('fetch', () => new Promise<Response>((resolve) => (arrive = resolve)))
    render(<ModelView url="m3dfile://2026-11-06-dock/parts.stl" ext="stl" />)
    expect(screen.getByRole('group', { name: 'Loading the 3D model' })).toBe(screen.getByTestId('model-view'))
    arrive(new Response(triangle))
    await waitFor(() => expect(screen.getByRole('img', { name: '3D model parts.stl' })).toBe(screen.getByTestId('model-view')))
  })

  it('draws only the chosen part, fits it on each axis and frees even hidden parts', async () => {
    vi.stubGlobal('fetch', () => Promise.resolve(new Response(new Uint8Array(partsFile()))))
    const mobile = { full: true, tools: (view: Inspection) => <ViewerTools view={view} title="Wings" ask={() => {}} /> }
    const { unmount } = render(<ModelView url="wings.3mf" ext="3mf" mobile={mobile} />)
    await screen.findByRole('img')
    const scene = drawn[drawn.length - 1]
    const camera = cameras[cameras.length - 1]
    const freed = vi.fn()
    scene.traverse((node) => {
      if (node instanceof Mesh) node.geometry.addEventListener('dispose', freed)
    })
    const tap = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
    tap('Part 2')
    const visible: Mesh[] = []
    scene.traverseVisible((node) => { if (node instanceof Mesh) visible.push(node) })
    expect(visible).toHaveLength(1)
    scene.updateMatrixWorld()
    const box = new Box3().setFromObject(visible[0], true)
    const center = box.getCenter(new Vector3())
    expect(center.x).toBeCloseTo(0)
    expect(center.z).toBeCloseTo(0)
    expect(box.min.y).toBeCloseTo(0)
    for (const [name, direction] of Object.entries({ Front: [0, 0, -1], Back: [0, 0, 1], Side: [-1, 0, 0], Top: [0, -1, 0], Under: [0, 1, 0] })) {
      tap(name)
      expect(camera.getWorldDirection(new Vector3()).distanceTo(new Vector3(...direction))).toBeLessThan(0.001)
      for (const point of [box.min, box.max]) {
        const { x, y, z } = point.clone().project(camera)
        expect(Math.max(Math.abs(x), Math.abs(y), Math.abs(z)), name).toBeLessThan(1)
      }
    }
    const frames = drawn.length
    await new Promise(requestAnimationFrame)
    expect(drawn).toHaveLength(frames)
    unmount()
    expect(freed).toHaveBeenCalledTimes(2)
    expect(disposed).toHaveBeenCalledTimes(1)
  })

  it('keeps every corner of a solid block inside the small preview', async () => {
    const block = new STLExporter().parse(new Mesh(new BoxGeometry()))
    vi.stubGlobal('fetch', () => Promise.resolve(new Response(block)))
    render(<ModelView url="block.stl" ext="stl" mobile={{ full: false, tools: () => null }} />)
    await screen.findByRole('img')
    const camera = cameras[cameras.length - 1]
    camera.updateMatrixWorld()
    const corners = [-0.5, 0.5].flatMap((x) => [0, 1].flatMap((y) => [-0.5, 0.5].map((z) => new Vector3(x, y, z).project(camera))))
    expect(Math.max(...corners.flatMap(({ x, y }) => [Math.abs(x), Math.abs(y)]))).toBeLessThan(1)
  })

  it('keeps a solid block inside the frame on reset and the camera outside it at the closest zoom', async () => {
    const block = new STLExporter().parse(new Mesh(new BoxGeometry()))
    vi.stubGlobal('fetch', () => Promise.resolve(new Response(block)))
    const mobile = { full: true, tools: (view: Inspection) => <ViewerTools view={view} title="Block" ask={() => {}} /> }
    render(<ModelView url="block.stl" ext="stl" mobile={mobile} />)
    await screen.findByRole('img')
    const camera = cameras[cameras.length - 1]
    camera.updateMatrixWorld()
    const blockBox = new Box3(new Vector3(-0.5, 0, -0.5), new Vector3(0.5, 1, 0.5))
    expect.soft(Math.abs(new Vector3(0.5, 0, 0.5).project(camera).y)).toBeLessThan(1)
    const closer = screen.getByRole('button', { name: 'Zoom in' })
    expect(closer.getAttribute('aria-disabled')).toBe('false')
    for (let i = 0; i < 12 && closer.getAttribute('aria-disabled') === 'false'; i++) fireEvent.click(closer)
    expect(closer.getAttribute('aria-disabled')).toBe('true')
    expect(blockBox.containsPoint(camera.position)).toBe(false)
  })

  describe('a model moved aside with two fingers', () => {
    const solid = new Box3(new Vector3(-0.5, 0, -0.5), new Vector3(0.5, 1, 0.5))
    const start = (...meshes: Mesh[]) => {
      const camera = new PerspectiveCamera(40, 1, 0.1, 1000)
      const controls = new OrbitControls(camera, document.createElement('div'))
      const parts = meshes.map((object) => ({ name: '', object, box: new Box3().setFromObject(object) }))
      const shown = { view: undefined as unknown as Inspection }
      inspect(meshes[0], { whole: parts[0], parts }, camera, controls, true, () => {}, (next) => { shown.view = next })
      const move = (x: number, y: number, z: number) => {
        const aside = new Vector3(x, y, z)
        camera.position.add(aside)
        controls.target.add(aside)
        controls.update()
      }
      const turn = (degrees: number) => {
        camera.position.sub(controls.target).applyAxisAngle(new Vector3(0, 1, 0), (degrees * Math.PI) / 180).add(controls.target)
        controls.update()
      }
      return { camera, controls, shown, move, turn }
    }
    const block = () => {
      const mesh = new Mesh(new BoxGeometry())
      mesh.position.y = 0.5
      mesh.updateMatrixWorld()
      return mesh
    }

    it.each([[0.45, 0, 0], [0, 0.4, 0.45], [-0.8, 0.3, 0], [2, 0, 0], [40, 0, 0]])('never lets the camera in, jump or get stuck, moved by %f %f %f', (x, y, z) => {
      const { camera, controls, shown, move, turn } = start(block())
      move(x, y, z)
      for (let n = 0; n < 60 && shown.view.zoomIn; n++) shown.view.zoomIn()
      expect(shown.view.zoomIn, 'Zoom in reaches its limit').toBeUndefined()
      let before = controls.getDistance()
      for (let i = 0; i < 180; i++) {
        turn(2)
        expect(solid.containsPoint(camera.position), `turned ${i * 2} degrees`).toBe(false)
        const now = controls.getDistance()
        expect(Math.abs(now - before), `turned ${i * 2} degrees`).toBeLessThan(0.1)
        before = now
      }
      shown.view.zoomOut!()
      expect(controls.getDistance()).toBeGreaterThan(before * 1.2)
    })

    it('brings the model back whole with each fixed angle', () => {
      const { controls, shown, move, turn } = start(block())
      const away = () => Number(controls.getDistance().toFixed(4))
      const [first, front] = (['Turn', 'Front'] as const).map((angle) => (shown.view.turn(angle), away()))
      for (const [angle, distance] of [['Front', front], ['Turn', first]] as const) {
        // Now the model lies between the camera and the point it turns around.
        shown.view.turn('Front')
        move(9, 0, 0)
        turn(270)
        shown.view.turn(angle)
        expect(away()).toBe(distance)
      }
    })

    it('fits a small part chosen after a tall one', () => {
      const [tall, small] = [100, 2].map((size) => {
        const mesh = new Mesh(new BoxGeometry(size, size, size))
        mesh.position.y = size / 2
        mesh.updateMatrixWorld()
        return mesh
      })
      const { controls, shown } = start(tall, small)
      shown.view.turn('Under')
      shown.view.select(1)
      expect(controls.getDistance()).toBeCloseTo(2 * Math.hypot(1.2, 0.9, 1.6), 4)
    })
  })

  it('starts on true black in dark', () => {
    useTheme.setState({ theme: 'dark' })
    render(<ModelView url="m3dfile://2026-11-06-dock/parts.stl" ext="stl" />)
    expect(background()).toBe(0x000000)
  })
})

const viewer = (full: boolean, ext = '3mf') => (
  <ModelView url={`print.${ext}`} ext={ext} mobile={{ full, tools: (view: Inspection) => <ViewerTools view={view} title="Print" ask={() => {}} /> }} />
)

/** Opens a file in the phone's full screen, and waits for the model or the reason it cannot show. */
async function open(data: Uint8Array | string, ext = '3mf') {
  vi.stubGlobal('fetch', () => Promise.resolve(new Response(typeof data === 'string' ? data : new Uint8Array(data))))
  const view = render(viewer(true, ext))
  await waitFor(() => expect(screen.getByTestId('model-view').getAttribute('aria-busy')).toBe('false'))
  return view
}

function partNames() {
  const parts = screen.queryByRole('group', { name: 'Parts' })
  return parts ? [...parts.querySelectorAll('button')].slice(1).map((button) => button.textContent) : []
}
const choose = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const meshes = () => {
  const found: Mesh[] = []
  drawn[drawn.length - 1]?.traverseVisible((node) => { if (node instanceof Mesh) found.push(node) })
  return found.length
}
const failure = () => screen.queryByText(/Could not show this model/)?.textContent ?? null

/** Two parts of different sizes. */
const pair = [object(1, box(20, 10, 5), 'name="Wing"'), object(2, box(30, 12, 8), 'name="Post"')]

describe('the parts of a printed file on the phone', () => {
  it.each(['support', 'other', 'solidsupport'])('leaves out an object of type %s', async (type) => {
    await open(printFile({ objects: [pair[0], object(2, box(90, 90, 90), `type="${type}"`)], items: [item(1), item(2)] }))
    expect(partNames()).toEqual([])
    expect(meshes()).toBe(1)
  })

  it('leaves out an item marked as not printed, and a component that only guides the printer', async () => {
    const assembled = object(3, '<components><component objectid="1"/><component objectid="4"/></components>', 'name="Wing"')
    const modifier = object(4, box(90, 90, 90), 'type="other"')
    await open(printFile({ objects: [...pair, modifier, assembled], items: [item(3), item(2, '', 'printable="0"')] }))
    expect(partNames()).toEqual([])
    expect(meshes()).toBe(1)
  })

  it('skips an empty build item, and still chooses the right part after it', async () => {
    const empty = object(3, '<mesh><vertices/><triangles/></mesh>')
    await open(printFile({ objects: [empty, ...pair], items: [item(3), item(1), item(2, '1 0 0 0 1 0 0 0 1 40 0 0')] }))
    expect(partNames()).toEqual(['Wing', 'Post'])
    choose('Post')
    expect(screen.getByRole('button', { name: 'Post' }).getAttribute('aria-pressed')).toBe('true')
    expect(meshes()).toBe(1)
  })

  it('says why when nothing is left to show', async () => {
    await open(printFile({ objects: pair, items: [item(1, '', 'printable="0"')] }))
    expect(failure()).toContain('holds no shapes')
  })

  it.each<Flaw>(['data descriptors', 'a rooted rels name', 'an upper-case model name', 'zip signatures before the model'])(
    'reads the parts of a file with %s',
    async (flaw) => {
      await open(flawed(flaw, { objects: pair, items: [item(1), item(2)] }))
      expect(partNames()).toEqual(['Wing', 'Post'])
    },
  )

  it.each([
    ['a corner at no real place', '<vertex x="Infinity" y="0" z="0"/>', '<triangle v1="0" v2="1" v3="2"/>'],
    ['a corner too far to draw', '<vertex x="1e39" y="0" z="0"/>', '<triangle v1="0" v2="1" v3="2"/>'],
    ['a triangle with two corners', '<vertex x="1" y="0" z="0"/>', '<triangle v1="0" v2="1"/>'],
  ])('calls a file with %s damaged', async (_name, vertex, triangle) => {
    const mesh = `<mesh><vertices>${vertex}<vertex x="0" y="5" z="0"/><vertex x="0" y="0" z="5"/></vertices><triangles>${triangle}</triangles></mesh>`
    await open(printFile({ objects: [object(1, mesh)], items: [item(1)] }))
    expect(failure()).toContain('damaged')
  })

  it('reads ids that repeat across the files of a split 3MF as different shapes', async () => {
    const linked = (path: string) => `<components><component p:path="/3D/Objects/${path}" objectid="1"/></components>`
    await open(printFile({
      root: 'xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06" requiredextensions="p"',
      objects: [object(1, linked('a.model'), 'name="Wing"'), object(2, linked('b.model'), 'name="Post"')],
      items: [item(1), item(2, '1 0 0 0 1 0 0 0 1 40 0 0')],
      parts: { '3D/Objects/a.model': [object(1, box(20, 10, 5))], '3D/Objects/b.model': [object(1, box(30, 12, 8))] },
    }))
    const width = () => {
      const box = new Box3()
      drawn[drawn.length - 1].traverseVisible((node) => { if (node instanceof Mesh) box.expandByObject(node, true) })
      return box.getSize(new Vector3()).x
    }
    choose('Wing')
    expect(width()).toBeCloseTo(20)
    choose('Post')
    expect(width()).toBeCloseTo(30)
  })

  it('numbers parts that share a name', async () => {
    const wing = object(1, box(20, 10, 5), 'name="Wing"')
    await open(printFile({ objects: [wing], items: [item(1), item(1, '1 0 0 0 1 0 0 0 1 40 0 0')] }))
    expect(partNames()).toEqual(['Wing 1', 'Wing 2'])
  })

  it('leaves nothing in the scene when a model cannot be measured', async () => {
    const point = 'vertex 1 1 1\n'.repeat(3)
    await open(`solid dot\nfacet normal 0 0 1\nouter loop\n${point}endloop\nendfacet\nendsolid dot\n`, 'stl')
    expect(failure()).toContain('no shape')
    expect(meshes()).toBe(0)
  })

  it('shows every part in the small preview after full screen closes, and opens on all of them again', async () => {
    const view = await open(printFile({ objects: pair, items: [item(1), item(2, '1 0 0 0 1 0 0 0 1 40 0 0')] }))
    choose('Post')
    expect(meshes()).toBe(1)
    view.rerender(viewer(false))
    expect(meshes()).toBe(2)
    view.rerender(viewer(true))
    expect(screen.getByRole('button', { name: 'Both parts' }).getAttribute('aria-pressed')).toBe('true')
  })
})
