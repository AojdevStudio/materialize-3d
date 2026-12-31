// @vitest-environment jsdom
import fc from 'fast-check'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useState } from 'react'
import { flushSync } from 'react-dom'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Box3, BoxGeometry, GridHelper, Matrix4, Mesh, MeshStandardMaterial, PerspectiveCamera, Vector3, type Camera, type Color, type Scene } from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { STLExporter } from 'three/examples/jsm/exporters/STLExporter.js'
import ViewerTools from '../mobile/ViewerTools'
import { partsFile } from '../mobile/modelFixture'
import { box, fixture, flawed, item, object, printFile, type Flaw } from '../mobile/printFixtures'

const { drawn, cameras, disposed } = vi.hoisted(() => ({ drawn: [] as Scene[], cameras: [] as Camera[], disposed: vi.fn() }))
// jsdom has no WebGL. This renderer keeps each scene it is asked to draw.
vi.mock('three', async (importOriginal) => {
  const three = await importOriginal<typeof import('three')>()
  class WebGLRenderer {
    domElement = document.createElement('canvas')
    setPixelRatio() {}
    setSize() {}
    forceContextLoss() {}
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
import { readPrintModel } from './printModel'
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
  it('turns a Studio part and toggles its measured size without reloading the file', async () => {
    const block = new STLExporter().parse(new Mesh(new BoxGeometry(24, 15, 12)))
    const read = vi.fn(() => Promise.resolve(new Response(block)))
    vi.stubGlobal('fetch', read)
    render(<ModelView url="block.stl" ext="stl" studio />)
    await screen.findByRole('img')
    const size = '24 wide × 15 deep × 12 high, in mm'
    expect(screen.getByText(size)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Sizes on' }))
    expect(screen.queryByText(size)).toBeNull()
    const camera = cameras[cameras.length - 1]
    for (const [name, axis] of [['Front', [0, 0, -1]], ['Side', [-1, 0, 0]], ['Top', [0, -1, 0]]] as const) {
      fireEvent.click(screen.getByRole('button', { name }))
      expect(camera.getWorldDirection(new Vector3()).distanceTo(new Vector3(...axis))).toBeLessThan(0.001)
    }
    fireEvent.click(screen.getByRole('button', { name: '3D' }))
    expect(screen.getByRole('button', { name: '3D', pressed: true })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Sizes off' }))
    expect(screen.getByText(size)).toBeTruthy()
    expect(read).toHaveBeenCalledTimes(1)
  })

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

  it.each([['the phone', { full: false, tools: () => null }], ['the desktop', undefined]])('keeps the focus in the viewer after Try again on %s', async (_, mobile) => {
    const answers: ((response: Response) => void)[] = []
    vi.stubGlobal('fetch', () => new Promise<Response>((resolve) => answers.push(resolve)))
    render(<ModelView url="m3dfile://2026-11-06-dock/parts.stl" ext="stl" retry mobile={mobile} />)
    answers[0](new Response('The file could not be read.', { status: 500 }))
    const again = await screen.findByRole('button', { name: 'Try again' })
    again.focus()
    fireEvent.click(again)
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
    expect(document.activeElement).toBe(screen.getByTestId('model-view'))
    // The next failure offers the button again, inside what holds the focus.
    answers[1](new Response('The file could not be read.', { status: 500 }))
    const offered = await screen.findByRole('button', { name: 'Try again' })
    expect(document.activeElement).toBe(screen.getByTestId('model-view'))
    expect(document.activeElement).toContain(offered)
  })

  // Tailscale answers with an empty 502 for a Mac with the app closed.
  it('says so and offers Try again when the answer for a model is empty', async () => {
    vi.stubGlobal('fetch', () => Promise.resolve(new Response('', { status: 502 })))
    render(<ModelView url="m3dfile://2026-11-06-dock/parts.stl" ext="stl" retry mobile={{ full: false, tools: () => null }} />)
    expect(await screen.findByText(/Could not show this model\. There was no answer\./)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy()
  })

  it('says nothing of a changed file once another one is shown', async () => {
    let answer = (_: Response) => {}
    vi.stubGlobal('fetch', () => new Promise<Response>((resolve) => { answer = resolve }))
    const changed = vi.fn()
    const { unmount } = render(<ModelView url="m3dfile://2026-11-06-dock/parts.stl" ext="stl" retry mobile={{ full: false, tools: () => null, changed }} />)
    unmount()
    answer(new Response('This file changed on your computer.', { status: 412 }))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(changed).not.toHaveBeenCalled()
  })

  it('matches the phone panel and draws inch models with the stated spacing only in full screen', async () => {
    vi.stubGlobal('fetch', () => Promise.resolve(new Response(new Uint8Array(partsFile('inch')))))
    const viewer = (full: boolean) => <ModelView url="parts.3mf" ext="3mf" mobile={{ full, tools: () => null }} />
    const { rerender } = render(viewer(false))
    await screen.findByRole('img')
    expect(background()).toBe(0xf0eee9)
    const scene = drawn[drawn.length - 1]
    const spacing = () => {
      const lines = scene.children.find((item) => item instanceof GridHelper)!.geometry.getAttribute('position')
      return lines.getZ(4) - lines.getZ(0)
    }
    const preview = spacing()
    rerender(viewer(true))
    expect(spacing() * 25.4).toBeCloseTo(20)
    act(() => useTheme.getState().toggle())
    expect(background()).toBe(0)
    expect(spacing() * 25.4).toBeCloseTo(20)
    rerender(viewer(false))
    expect(spacing()).toBeCloseTo(preview)
  })

  it('draws only the chosen part, fits it on each axis and frees even hidden parts', async () => {
    vi.stubGlobal('fetch', () => Promise.resolve(new Response(new Uint8Array(partsFile('inch')))))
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
  }, 10_000)

  it('loads a model opened while the file list was read, also when the list lands at that very moment', async () => {
    const block = new STLExporter().parse(new Mesh(new BoxGeometry()))
    const asked = vi.fn(() => Promise.resolve(new Response(block)))
    vi.stubGlobal('fetch', asked)
    let show: (away: string | undefined | null) => void = () => {}
    function Host() {
      const [away, setAway] = useState<string | undefined | null>(null)
      show = setAway
      return away === null ? null : <ModelView url="block.stl" ext="stl" retry mobile={{ full: false, tools: () => null, away }} />
    }
    render(<Host />)
    // Both land in one task, so nothing that waits for a later one has run in between.
    await act(async () => {
      flushSync(() => show('Loading the model files'))
      flushSync(() => show(undefined))
    })
    expect(await screen.findByRole('img', { name: '3D model block.stl' })).toBeTruthy()
    expect(screen.queryByText(/Could not show this model/)).toBeNull()
    expect(asked).toHaveBeenCalledTimes(1)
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

/** What the screen says: the size line, the grid's square and the part buttons. */
function said() {
  const parts = screen.queryByRole('group', { name: 'Parts' })
  return {
    size: document.querySelector('.viewer-title p')?.textContent ?? null,
    square: /Each square is (\d+) mm/.exec(document.body.textContent ?? '')?.[1] ?? null,
    parts: parts ? [...parts.querySelectorAll('button')].slice(1).map((button) => button.textContent) : [],
  }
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

describe('the sizes and parts of a printed file on the phone', () => {
  it.each(['support', 'other', 'solidsupport'])('leaves out an object of type %s', async (type) => {
    await open(printFile({ objects: [pair[0], object(2, box(90, 90, 90), `type="${type}"`)], items: [item(1), item(2)] }))
    expect(said()).toEqual({ size: '20 wide × 10 deep × 5.0 high, in mm', square: '5', parts: [] })
    expect(meshes()).toBe(1)
  })

  it('leaves out an item marked as not printed, and a component that only guides the printer', async () => {
    const assembled = object(3, '<components><component objectid="1"/><component objectid="4"/></components>', 'name="Wing"')
    const modifier = object(4, box(90, 90, 90), 'type="other"')
    await open(printFile({ objects: [...pair, modifier, assembled], items: [item(3), item(2, '', 'printable="0"')] }))
    expect(said()).toEqual({ size: '20 wide × 10 deep × 5.0 high, in mm', square: '5', parts: [] })
    expect(meshes()).toBe(1)
  })

  it('skips an empty build item, and still chooses the right part after it', async () => {
    const empty = object(3, '<mesh><vertices/><triangles/></mesh>')
    await open(printFile({ objects: [empty, ...pair], items: [item(3), item(1), item(2, '1 0 0 0 1 0 0 0 1 40 0 0')] }))
    expect(said().parts).toEqual(['Wing', 'Post'])
    choose('Post')
    expect(said().size).toBe('Post: 30 wide × 12 deep × 8.0 high, in mm')
    expect(meshes()).toBe(1)
  })

  it('says why when nothing is left to show', async () => {
    await open(printFile({ objects: pair, items: [item(1, '', 'printable="0"')] }))
    expect(failure()).toContain('holds no shapes')
  })

  it.each<Flaw>(['data descriptors', 'a rooted rels name', 'an upper-case model name', 'zip signatures before the model'])(
    'reads the unit of a file with %s',
    async (flaw) => {
      await open(flawed(flaw, { unit: 'inch', objects: [object(1, box(2, 1, 0.5))], items: [item(1)] }))
      expect(failure()).toBeNull()
      expect(said()).toEqual({ size: '51 wide × 25 deep × 13 high, in mm', square: '10', parts: [] })
    },
  )

  it.each([
    ['a unit it does not know', { unit: 'furlong' }],
    ['a required extension it does not read', { root: 'xmlns:b="http://schemas.microsoft.com/3dmanufacturing/beamlattice/2017/02" requiredextensions="b"' }],
    ['Bambu settings it cannot read', { extra: { 'Metadata/model_settings.config': '<config><object' } }],
    ['a PrusaSlicer modifier inside the mesh', { extra: { 'Metadata/Slic3r_PE_model.config': '<config><metadata type="volume" key="volume_type" value="ParameterModifier"/></config>' } }],
  ])('draws a file with %s, and gives no size', async (_name, file) => {
    await open(printFile({ objects: [pair[0]], items: [item(1)], ...file }))
    expect(failure()).toBeNull()
    expect(meshes()).toBe(1)
    expect(said()).toEqual({ size: null, square: null, parts: [] })
  })

  it('gives no size for a sheared part, whose turn cannot be told from its shape', async () => {
    await open(printFile({ objects: [pair[0]], items: [item(1, '1 0 0 0.5 0.8 0 0 0 1 0 0 0')] }))
    expect(meshes()).toBe(1)
    expect(said()).toEqual({ size: null, square: '5', parts: [] })
  })

  const turn = (...by: ['x' | 'y' | 'z', number][]) =>
    by.reduce((matrix, [axis, degrees]) => {
      const angle = (degrees * Math.PI) / 180
      return matrix.multiply(axis === 'x' ? new Matrix4().makeRotationX(angle) : axis === 'y' ? new Matrix4().makeRotationY(angle) : new Matrix4().makeRotationZ(angle))
    }, new Matrix4())
  /** A matrix as a 3MF writes it. */
  const written = (matrix: Matrix4) => [0, 1, 2, 4, 5, 6, 8, 9, 10, 12, 13, 14].map((i) => matrix.elements[i]).join(' ')
  const bar = object(1, box(300, 10, 10))

  it.each([
    ['standing on its edge and turned on the plate', turn(['z', 45], ['x', 90]), '60 wide × 8.0 deep × 20 high, in mm'],
    ['standing on its end and turned on the plate', turn(['z', 30], ['y', 90]), '60 high'],
    ['leaning back', turn(['x', 45]), null],
    ['leaning back and turned on the plate', turn(['z', 20], ['x', 45]), null],
  ])('reads the size of a part %s as it prints, or gives none', async (_name, matrix, size) => {
    await open(printFile({ objects: [object(1, box(60, 20, 8))], items: [item(1, written(matrix))] }))
    if (size === null) expect(said().size).toBeNull()
    else if (size.includes('deep')) expect(said().size).toBe(size)
    else expect(said().size).toMatch(/^(20 wide × 8\.0|8\.0 wide × 20) deep × 60 high, in mm$/)
  })

  it('counts the turn of a component with the turn of its item', async () => {
    const straight = object(2, `<components><component objectid="1" transform="${written(turn(['z', -45]))}"/></components>`)
    await open(printFile({ objects: [bar, straight], items: [item(2, written(turn(['z', 45])))] }))
    expect(said().size).toBe('300 wide × 10 deep × 10 high, in mm')
  })

  const pieces = (inner: Matrix4, at: number) =>
    object(2, `<components><component objectid="1" transform="${written(inner)}"/><component objectid="1" transform="${written(new Matrix4().makeTranslation(at, 0, 0).multiply(inner))}"/></components>`)

  it('gives no size to an assembly whose pieces are turned inside it', async () => {
    await open(printFile({ objects: [object(1, box(10, 10, 10)), pieces(turn(['z', 45]), 100)], items: [item(2)] }))
    expect(said().size).toBeNull()
    expect(meshes()).toBe(2)
  })

  it('gives an assembly turned on the plate the size it has in its own frame', async () => {
    await open(printFile({ objects: [object(1, box(10, 10, 10)), pieces(new Matrix4(), 100)], items: [item(2, written(turn(['z', 45])))] }))
    expect(said().size).toBe('110 wide × 10 deep × 10 high, in mm')
  })

  it('gives a part modelled askew, and straightened by its turn on the plate, the size it lies with', async () => {
    const [c, s] = [Math.cos(Math.PI / 4), Math.sin(Math.PI / 4)]
    const corners = [[0, 0, 0], [300 * c, 300 * s, 0], [-10 * s, 10 * c, 0], [0, 0, 10], [300 * c - 10 * s, 300 * s + 10 * c, 0]]
    const faces = [[0, 2, 1], [1, 2, 4], [0, 1, 3], [0, 3, 2], [1, 4, 3], [4, 2, 3]]
    const askew = `<mesh><vertices>${corners.map(([x, y, z]) => `<vertex x="${x}" y="${y}" z="${z}"/>`).join('')}</vertices><triangles>${faces.map(([a, b, c]) => `<triangle v1="${a}" v2="${b}" v3="${c}"/>`).join('')}</triangles></mesh>`
    await open(printFile({ objects: [object(1, askew)], items: [item(1, written(turn(['z', -45])))] }))
    expect(said().size).toBe('300 wide × 10 deep × 10 high, in mm')
  })

  it('keeps a wedge in its own frame when its long side happens to lie square to the plate', async () => {
    // The box along the long side covers the same area, so only the frame tells them apart.
    const wedge = turn(['z', -(Math.atan2(20, -60) * 180) / Math.PI])
    await open(printFile({ objects: [object(1, box(60, 20, 8))], items: [item(1, written(wedge))] }))
    expect(said().size).toBe('60 wide × 20 deep × 8.0 high, in mm')
  })

  it('gives no size to a part its transform flattens, and calls a transform past any place damaged', async () => {
    const view = await open(printFile({ objects: [pair[0]], items: [item(1, '1 0 0 1 0 0 0 0 1 0 0 0')] }))
    expect(said().size).toBeNull()
    view.unmount()
    await open(printFile({ objects: [pair[0]], items: [item(1, '1e308 0 0 0 1 0 0 0 1 0 0 0')] }))
    expect(failure()).toContain('damaged')
  })

  it.each([
    ['nearly parallel axes', box(20, 10, 5), '1 0 0 1 1e-7 0 0 0 1 0 0 0', 20],
    ['skew in a long column', box(10, 1e-5, 10), '1 0 0 2e6 1 0 0 0 1 0 0 0', 20],
  ] as const)('gives no size for %s and fits the actual corners', (_name, mesh, transform, right) => {
    const file = printFile({ objects: [object(1, mesh)], items: [item(1, transform)] })
    const [part] = readPrintModel(new Uint8Array(file).buffer, new MeshStandardMaterial()).parts
    expect.soft(part.size).toBeUndefined()
    expect(part.box.max.x / right).toBeCloseTo(1, 6)
  })

  it.each([
    ['a scaled part turned by 7 degrees, to 6 decimals', box(100, 100, 10), '0.496273 0.060935 0 -0.121869 0.992546 0 0 0 1 0 0 0', [50, 100, 10]],
    ['a scaled part turned by 13 degrees, to 6 digits', box(100, 100, 10), '0.487185 0.112476 0 -0.224951 0.97437 0 0 0 1 0 0 0', [50, 100, 10]],
    ['a long part stood on end with 32-bit numbers', box(1, 1, 1), '-0.0000010927847 0 -25 0 1 0 1 0 -4.3711388e-8 0 0 0', [1, 1, 25]],
    ['a part made thin along its first side and turned by 1 degree', box(256, 256, 10), '0.009998 0.000175 0 -0.017452 0.999848 0 0 0 1 0 0 0', [2.56, 256, 10]],
    ['the same on its side', box(256, 10, 256), '0.009998 0.000175 0 0 0 1.000000 0.017452 -0.999848 0 0 0 0', [2.56, 256, 10]],
    ['the same on its end', box(10, 256, 256), '0 0 -1.000000 -0.000175 0.009998 0 0.999848 0.017452 0 0 0 0', [2.56, 256, 10]],
  ] as const)('gives %s its size', (_name, mesh, transform, sides) => {
    const file = printFile({ objects: [object(1, mesh)], items: [item(1, transform)] })
    const [part] = readPrintModel(new Uint8Array(file).buffer, new MeshStandardMaterial()).parts
    expect(part.size?.toArray().map((side) => Math.round(side * 100) / 100)).toEqual(sides)
  })

  it.each([
    ['leans', box(1, 1, 1), '200 0 0', written(turn(['y', 0.5]))],
    ['is skewed, with flat pieces', box(10, 10, 0), '0 0 200', '1 0 0 0 1 0 0.95 0 1 0 0 0'],
  ])('gives no size to an assembly of small pieces far apart that %s', (_name, mesh, apart, transform) => {
    const pieces = `<component objectid="1"/><component objectid="1" transform="1 0 0 0 1 0 0 0 1 ${apart}"/>`
    const file = printFile({ objects: [object(1, mesh), object(2, `<components>${pieces}</components>`)], items: [item(2, transform)] })
    const [part] = readPrintModel(new Uint8Array(file).buffer, new MeshStandardMaterial()).parts
    expect(part.size).toBeUndefined()
  })

  it('gives no size to a part that leans by more than anyone rounds', async () => {
    const file = printFile({ objects: [object(1, box(100, 100, 10))], items: [item(1, written(turn(['x', 0.1])))] })
    const [part] = readPrintModel(new Uint8Array(file).buffer, new MeshStandardMaterial()).parts
    expect(part.size).toBeUndefined()
  })

  // It writes and reads 200 print files, which takes about 4 of Vitest's 5 seconds on a loaded machine.
  it('gives a part its true height and sides however it is turned, or no size', () => {
    const angle = fc.oneof(fc.constantFrom(0, 90, 180, 270), fc.integer({ min: 0, max: 359 }))
    fc.assert(fc.property(angle, angle, angle, angle, (yaw, x, y, inner) => {
      const whole = object(2, `<components><component objectid="1" transform="${written(turn(['z', inner]))}"/></components>`)
      const file = printFile({ objects: [object(1, box(60, 20, 8)), whole], items: [item(2, written(turn(['z', yaw], ['x', x], ['y', y])))] })
      const [part] = readPrintModel(new Uint8Array(file).buffer, new MeshStandardMaterial()).parts
      if (!part.size) return
      expect(part.size.z).toBeCloseTo(part.box.max.z - part.box.min.z, 2)
      part.size.toArray().sort((a, b) => a - b).forEach((side, i) => expect(side).toBeCloseTo([8, 20, 60][i], 2))
    }), { numRuns: 200 })
  }, 20_000)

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
    choose('Wing')
    expect(said().size).toBe('Wing: 20 wide × 10 deep × 5.0 high, in mm')
    choose('Post')
    expect(said().size).toBe('Post: 30 wide × 12 deep × 8.0 high, in mm')
  })

  // wing.stl is 60 × 20 × 8, post.stl 12 × 14 × 35, and huge.stl, the modifier, 90 × 90 × 50.
  it('reads an assembly, its modifier, two copies and a second plate from a real Bambu Studio file', async () => {
    await open(fixture('bambu-assembly.3mf'))
    expect(said()).toMatchObject({ size: null, parts: ['assemble_1', 'post_1', 'post_2', 'wing_1'] })
    expect(meshes()).toBe(5)
    const sizes = said().parts.map((name) => {
      choose(name!)
      return said().size
    })
    expect(sizes).toEqual([
      'assemble_1: 60 wide × 20 deep × 35 high, in mm',
      'post_1: 14 wide × 12 deep × 35 high, in mm',
      'post_2: 14 wide × 12 deep × 35 high, in mm',
      'wing_1: 60 wide × 20 deep × 8.0 high, in mm',
    ])
  })

  it('gives the size of a part Bambu Studio turned by 45° to fit it on the plate', async () => {
    await open(fixture('bambu-bar.3mf'))
    expect(said()).toMatchObject({ size: '300 wide × 10 deep × 10 high, in mm', parts: [] })
  })

  it('gives no size where Bambu Studio cuts a hole with a negative part, and draws only the part', async () => {
    await open(fixture('bambu-subtypes.3mf'))
    expect(said()).toEqual({ size: null, square: '10', parts: [] })
    expect(meshes()).toBe(1)
  })

  it('numbers parts that share a name', async () => {
    const wing = object(1, box(20, 10, 5), 'name="Wing"')
    await open(printFile({ objects: [wing], items: [item(1), item(1, '1 0 0 0 1 0 0 0 1 40 0 0')] }))
    expect(said().parts).toEqual(['Wing 1', 'Wing 2'])
  })

  it('writes a size that rounds up to ten without a tenth', async () => {
    await open(printFile({ objects: [object(1, box(9.96, 9.94, 10.4))], items: [item(1)] }))
    expect(said().size).toBe('10 wide × 9.9 deep × 10 high, in mm')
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

  it('takes back what it said about a part still loading when another view takes over the listener', async () => {
    const block = new STLExporter().parse(new Mesh(new BoxGeometry(44, 40, 8)))
    const read = vi.fn(() => Promise.resolve(new Response(block)))
    vi.stubGlobal('fetch', read)
    const heard = vi.fn()
    const { rerender } = render(<ModelView url="m3dfile://hook/hook.stl?v=1" ext="stl" studio onUpdating={heard} />)
    await screen.findByRole('img')
    read.mockImplementation(() => new Promise<Response>(() => {}))
    rerender(<ModelView url="m3dfile://hook/hook.stl?v=2" ext="stl" studio onUpdating={heard} />)
    await waitFor(() => expect(heard).toHaveBeenLastCalledWith(true))
    rerender(<ModelView url="m3dfile://hook/hook.stl?v=2" ext="stl" studio />)
    expect(heard).toHaveBeenLastCalledWith(false)
  })

  it('keeps the same camera angle when the same model reloads with a new version after a size rebuild', async () => {
    const block = new STLExporter().parse(new Mesh(new BoxGeometry(44, 40, 8)))
    const read = vi.fn(() => Promise.resolve(new Response(block)))
    vi.stubGlobal('fetch', read)
    const { rerender } = render(<ModelView url="m3dfile://hook/hook.stl?v=1" ext="stl" studio />)
    await screen.findByRole('img')

    fireEvent.click(screen.getByRole('button', { name: 'Side' }))
    const beforeDir = cameras[cameras.length - 1].getWorldDirection(new Vector3())
    expect(beforeDir.distanceTo(new Vector3(-1, 0, 0))).toBeLessThan(0.001)

    rerender(<ModelView url="m3dfile://hook/hook.stl?v=2" ext="stl" studio />)
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2))
    await screen.findByRole('img')

    const afterDir = cameras[cameras.length - 1].getWorldDirection(new Vector3())
    expect(afterDir.distanceTo(beforeDir)).toBeLessThan(0.001)
  })

  it('draws clickable measurement lines and keyboard-reachable pills that update live without reloading the model', async () => {
    const block = new STLExporter().parse(new Mesh(new BoxGeometry(44, 40, 8)))
    const read = vi.fn(() => Promise.resolve(new Response(block)))
    vi.stubGlobal('fetch', read)
    const onPickSize = vi.fn()
    const size = {
      id: 'opening',
      label: 'Opening',
      path: ['opening'],
      unit: 'mm' as const,
      min: 20,
      max: 60,
      step: 1,
      points: [[-18, 0, 4], [18, 0, 4]] as [[number, number, number], [number, number, number]],
      value: 36,
    }
    const widthSpy = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800)
    const heightSpy = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600)
    try {
      const { rerender } = render(
        <ModelView
          url="m3dfile://hook/hook.stl?v=1"
          ext="stl"
          studio
          sizeOverlay={{ sizes: [size], draft: { opening: 36 }, activeId: null, panelMode: 'closed', rebuilding: false, onPickSize }}
        />,
      )
      await screen.findByRole('img')
      const pill = await screen.findByTestId('size-pill-opening')
      expect(pill.tagName).toBe('BUTTON')
      expect(pill.textContent).toContain('36 mm')

      fireEvent.click(pill)
      fireEvent.click(screen.getByTestId('size-line-hit-opening'))
      expect(onPickSize).toHaveBeenCalledTimes(2)
      expect(onPickSize).toHaveBeenCalledWith('opening')

      rerender(
        <ModelView
          url="m3dfile://hook/hook.stl?v=1"
          ext="stl"
          studio
          sizeOverlay={{ sizes: [size], draft: { opening: 38 }, activeId: 'opening', panelMode: 'single', rebuilding: false, onPickSize }}
        />,
      )
      await waitFor(() => expect(screen.getByTestId('size-pill-opening').textContent).toContain('38 mm'))
      expect(screen.getByTestId('size-pill-opening').getAttribute('data-preview')).toBe('true')
      // Live preview never re-fetches the model file.
      expect(read).toHaveBeenCalledTimes(1)
    } finally {
      widthSpy.mockRestore()
      heightSpy.mockRestore()
    }
  })
})
