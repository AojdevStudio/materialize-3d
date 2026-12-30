import { partsFile } from './modelFixture'
import { devices, expect, type Locator, type Page } from '@playwright/test'
import { asTheApp, expectOnlyAllowed, settle, test } from '../analytics/posthog.fixture'
import type { ChatEntry, ChatView, MobileChat, ModelChoice, ModelFile, ModelOption } from '../../sidecar/src/protocol'
import type { Computer, DeviceDraft, LinkMessage } from './remote'

/**
 * The phone and tablet layouts at real screen sizes, in the production mobile window build. jsdom has no layout, so
 * these are the checks for #358 (the chat list did not scroll) and #368 (a role menu left the screen on a phone on its
 * side, and a reply that came behind the model was out of sight on the way back to chat).
 */
type Size = {
  name: string
  width: number
  height: number
  tablet: boolean
  /** The screen's safe area, and the box the clock and camera take in it: left, top, right, bottom. None when absent. */
  safe?: { top: number; right: number; bottom: number; left: number }
  clock?: [number, number, number, number]
}
/** An iPhone Duo's screens. The insets and the clock's box are what the iOS 27.2 simulator gives a native app. */
const duo = {
  closed: { name: 'closed Duo', width: 466, height: 678, tablet: false, safe: { top: 0, right: 84, bottom: 34, left: 0 }, clock: [382, 0, 466, 156] },
  closedOnSide: { name: 'closed Duo on its side', width: 678, height: 466, tablet: false, safe: { top: 0, right: 84, bottom: 34, left: 0 }, clock: [594, 0, 678, 156] },
  closedOnOtherSide: { name: 'closed Duo on its other side', width: 678, height: 466, tablet: false, safe: { top: 0, right: 0, bottom: 34, left: 84 }, clock: [0, 0, 84, 156] },
  open: { name: 'open Duo', width: 669, height: 951, tablet: true, safe: { top: 82, right: 0, bottom: 34, left: 0 }, clock: [535, 0, 669, 72] },
  openOnSide: { name: 'open Duo on its side', width: 951, height: 669, tablet: true, safe: { top: 0, right: 84, bottom: 34, left: 0 }, clock: [867, 0, 951, 100] },
} satisfies Record<string, Size>
const phone: Size = { name: 'phone', width: 390, height: 844, tablet: false }
/** A phone on its side with its cutout, whose keyboard leaves the least room of any screen. */
const cutoutOnSide: Size = { name: 'phone with a cutout on its side', width: 874, height: 402, tablet: false, safe: { top: 0, right: 62, bottom: 20, left: 62 } }
const sizes: Size[] = [
  { name: 'small phone', width: 375, height: 667, tablet: false },
  phone,
  { name: 'phone on its side', width: 667, height: 340, tablet: false },
  // An iPad's status bar and home indicator.
  { name: 'tablet', width: 820, height: 1180, tablet: true, safe: { top: 24, right: 0, bottom: 20, left: 0 } },
  ...Object.values(duo),
]

const lead: ModelChoice = { provider: 'anthropic', modelId: 'lead-model' }
/** A long catalog, so a menu is taller than a phone on its side. */
const models: ModelOption[] = Array.from({ length: 16 }, (_, i) => ({
  provider: 'anthropic',
  modelId: i === 0 ? lead.modelId : `model-${i}`,
  name: `Model ${i + 1}`,
  description: '',
}))
const chats: MobileChat[] = Array.from({ length: 40 }, (_, i) => ({
  id: `chat-${i + 1}`,
  title: `Chat ${i + 1}`,
  createdMs: 0,
  lead,
  helper: null,
  status: { running: false, printed: false, printFiles: 0, parts: 0, lastMs: 0 },
}))
/** A transcript taller than any of the sizes, so the newest line is out of sight unless the chat follows it. */
const entries: ChatEntry[] = Array.from({ length: 30 }, (_, i): ChatEntry[] => [
  { id: 2 * i + 1, kind: 'user', text: `Question ${i + 1}: make the bracket a little thicker where it meets the wall.`, images: [], files: [] },
  { id: 2 * i + 2, kind: 'assistant', text: `Answer ${i + 1}: the bracket is now 2 mm thicker at the wall.`, calls: [], model: lead },
]).flat()
/** A draft with a picture, which makes the composer taller and leaves a role menu less room above it. */
const draft: DeviceDraft = {
  text: '',
  pictures: [{ name: 'part.png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=' }],
  sent: null,
}
const computer: Computer = { id: 'pairing-1', name: 'Workshop computer', origin: 'https://computer.example.ts.net' }

/**
 * `computer` is null for a device with no pairing, which opens on the pairing screen. `pairs` is the computer a scan
 * pairs with: the camera is allowed, the scan reads a code at once, and the pairing outlives a reload.
 */
type Setup = {
  computer: Computer | null
  pairs?: Computer
  /** The camera sees no code, so a scan lasts until Cancel. */
  scanWaits?: boolean
  scanResults?: string[]
  chats: (MobileChat & { previewMs?: number | null })[]
  entries: ChatEntry[]
  models: ModelOption[]
  draft: DeviceDraft
  files?: ModelFile[]
  filesFail?: boolean
  /** The computer never answers which files the chat has. */
  filesWait?: boolean
  modelFailsOnce?: boolean
  parts?: number[]
  draftFails?: boolean
  sending?: boolean
  holdList?: boolean
  preview?: string
  holdPreview?: boolean
  turn?: ChatView['turn']
  work?: string
  stop?: boolean
  holdDelivery?: boolean
  holdPreviewPermission?: boolean
}
/** Enough model files to fill the row over the viewer, the newest too large to show, so the viewer names it instead. */
const files: ModelFile[] = Array.from({ length: 6 }, (_, i) => ({ rel: `parts/bracket-with-a-long-name-v${6 - i}.stl`, size: 100 * 1024 * 1024, modifiedMs: 6 - i }))

/**
 * Stands in for Rust and the paired computer: the `__TAURI_INTERNALS__` the Tauri API calls, and `fetch` for the
 * `m3dremote://` protocol. The test makes the computer reply with `window.m3dReply`. `window.m3dCalls` lists each Rust
 * command and each fetched address, in order. Runs in the page, so it closes over nothing.
 */
function fakeDevice(setup: Setup) {
  const calls: string[] = []
  Object.assign(window, { m3dCalls: calls })
  const callbacks = new Map<number, (message: { index: number; message: LinkMessage }) => void>()
  let nextCallback = 1
  const link = { channel: 0, index: 0 }
  let endScan = (_: string) => {}
  const tell = (message: LinkMessage) => callbacks.get(link.channel)?.({ index: link.index++, message })
  const commands: Record<string, (args: Record<string, unknown>) => unknown> = {
    // A pairing outlives a reload, as the Keychain's does a launch.
    paired_computer: () => JSON.parse(sessionStorage.getItem('m3d.fake.paired') ?? 'null') ?? setup.computer,
    'plugin:barcode-scanner|check_permissions': () => ({ camera: setup.scanResults?.[0] === 'denied' ? 'prompt' : 'granted' }),
    'plugin:barcode-scanner|request_permissions': () => ({ camera: setup.scanResults?.shift() }),
    'plugin:barcode-scanner|scan': () => {
      const result = setup.scanResults?.shift()
      if (result === 'noCamera') throw { message: 'No camera available on this device (e.g., iOS Simulator)' }
      if (setup.scanWaits || result === 'scan') return new Promise((_, reject) => (endScan = reject))
      return { content: result ?? 'm3d-pair://code', format: 'QR_CODE' }
    },
    'plugin:barcode-scanner|cancel': () => endScan('cancelled'),
    pairing_attempt: () => 1,
    // Every code the fake is still waiting on has left the device. The Cancel stays on its way until `m3dStopped`.
    cancel_pair: () => new Promise((resolve) => Object.assign(window, { m3dStopped: () => resolve({ computer: null, codeSent: true }) })),
    'plugin:opener|open_url': ({ url }) => calls.push(String(url)),
    pair: ({ link }) => {
      if (link === 'waiting') return new Promise(() => {})
      if (setup.scanResults) throw { kind: link, message: 'The computer refused to pair (500).' }
      sessionStorage.setItem('m3d.fake.paired', JSON.stringify(setup.pairs))
      return setup.pairs
    },
    link_watch: (args) => {
      link.channel = (args.channel as { id: number }).id
      setTimeout(() => tell({ kind: 'connected' }))
      return null
    },
    phone_requests: () => {
      const requests = ['new/draft', 'new/send']
      if (setup.stop) requests.push('stop')
      if (setup.holdPreviewPermission) {
        setup.holdPreviewPermission = false
        return new Promise(resolve => Object.assign(window, { allowPreview: () => resolve([...requests, 'preview']) }))
      }
      return setup.preview ? [...requests, 'preview'] : requests
    },
    draft_load: () => {
      if (setup.draftFails) throw new Error('Could not read the draft.')
      return setup.draft
    },
    draft_save: () => null,
    stop_model_reads: () => null,
  }
  Object.assign(window, {
    __TAURI_INTERNALS__: {
      transformCallback: (callback: (message: { index: number; message: LinkMessage }) => void) => {
        callbacks.set(nextCallback, callback)
        return nextCallback++
      },
      unregisterCallback: (id: number) => callbacks.delete(id),
      invoke: async (cmd: string, args: Record<string, unknown>) => {
        calls.push(cmd)
        const command = commands[cmd]
        if (command === undefined) throw new Error(`The fake device has no command ${cmd}.`)
        return command(args)
      },
    },
  })

  const entries = [...setup.entries]
  let seq = 1
  const view = (project: string): ChatView => ({ project, entries, running: setup.chats.some((chat) => chat.id === project && chat.status.running), waiting: null, turn: setup.turn ?? null, work: setup.work ?? null, handoffs: [], seq })
  /** The link is cut: the window has heard so, and each read of the computer fails. */
  let cut = false
  let previewDeleted = false
  const answers: [RegExp, (path: string) => unknown][] = [
    [/^\/api\/v1\/chats$/, () => setup.chats],
    [/^\/api\/v1\/models$/, () => setup.models],
    [/^\/api\/v1\/chats\/[^/]+\/files$/, () => setup.files ?? []],
    [/^\/api\/v1\/chats\/[^/]+$/, (path) => view(decodeURIComponent(path.slice(path.lastIndexOf('/') + 1)))],
  ]
  const held = new Promise<Response>((resolve) => {
    Object.assign(window, {
      m3dDeletePreview: () => {
        previewDeleted = true
        if ('previewMs' in setup.chats[0]) setup.chats[0].previewMs = null
      },
      m3dFailList: () => {
        setup.holdList = false
        resolve(new Response('{"error":"The computer closed the connection."}', { status: 500 }))
      },
      m3dReplaceFile: (grow = 0) => {
        setup.files![0].modifiedMs += 1
        setup.files![0].size += grow
      },
      m3dRemoveFile: (rel: string) => (setup.files = setup.files!.filter((file) => file.rel !== rel)),
      m3dFailFiles: (fail = true) => (setup.filesFail = fail),
      m3dCut: (away: boolean) => {
        cut = away
        tell(away ? { kind: 'offline', detail: 'The computer did not answer.' } : { kind: 'connected' })
      },
      m3dOffline: () => tell({ kind: 'offline', detail: 'Disconnected' }),
    })
  })
  const pageFetch = window.fetch
  window.fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input)
    calls.push(url)
    if (!url.startsWith('m3dremote://localhost')) return pageFetch(input, init)
    const path = url.slice('m3dremote://localhost'.length)
    if (cut) throw new TypeError('The computer did not answer.')
    if (setup.holdList && path === '/api/v1/chats') return held
    if (setup.holdDelivery && path.endsWith('/settle')) return new Promise<Response>(resolve => {
      Object.assign(window, { confirmDelivery: () => resolve(Response.json({ accepted: true })) })
    })
    if (setup.stop && path.endsWith('/stop') && init?.method === 'POST') {
      return new Promise<Response>(resolve => Object.assign(window, {
        stoppedWork: JSON.parse(String(init.body)).work,
        refuseStop: () => resolve(Response.json({ error: 'This work is no longer running.' }, { status: 409 })),
      }))
    }
    if (setup.sending && path.endsWith('/draft')) return held
    if (setup.filesWait && path.endsWith('/files')) return new Promise(() => {})
    if (setup.filesFail && path.endsWith('/files')) return new Response('{"error":"The computer closed the connection."}', { status: 500 })
    if (setup.preview && path.includes('/preview?')) {
      if (previewDeleted || !path.includes('/chat-1/')) return new Response('No preview in this chat.', { status: 404 })
      if (setup.holdPreview) {
        setup.holdPreview = false
        await new Promise<void>(resolve => Object.assign(window, { releasePreview: resolve }))
      }
      return new Response(Uint8Array.from(atob(setup.preview), c => c.charCodeAt(0)), { headers: { 'content-type': 'image/png' } })
    }
    if (path.includes('/files/')) {
      if (setup.modelFailsOnce) {
        setup.modelFailsOnce = false
        return new Response('The file changed.', { status: 404 })
      }
      if (path.includes('.3mf?') && setup.parts) return new Response(new Uint8Array(setup.parts))
      if (path.includes('.gltf?')) {
        const points = new Float32Array([0, 0, 0, 3, 0, 0, 0, 2, 0])
        return Response.json({
          asset: { version: '2.0' }, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
          meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
          accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [3, 2, 0] }],
          bufferViews: [{ buffer: 0, byteLength: points.byteLength }],
          buffers: [{ uri: 'data:application/octet-stream;base64,' + btoa(String.fromCharCode(...new Uint8Array(points.buffer))), byteLength: points.byteLength }],
        })
      }
      // A real STL triangle. The viewer still has to fetch, parse and draw it.
      return new Response('solid plate\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 40 0 0\nvertex 0 25 0\nendloop\nendfacet\nendsolid plate')
    }
    const answer = answers.find(([route]) => route.test(path))
    if (answer === undefined || (init?.method ?? 'GET') !== 'GET') return new Response('{"error":"not faked"}', { status: 404 })
    return new Response(JSON.stringify(answer[1](path)), { headers: { 'content-type': 'application/json' } })
  }
  Object.assign(window, {
    m3dDrop: () => tell({ kind: 'offline', detail: 'The computer did not answer.' }),
    m3dNextWork: (project: string, work: string) => {
      setup.work = work
      seq += 1
      tell({ kind: 'event', event: { type: 'chat', ...view(project), entries: [] } })
    },
    m3dStep: (project: string, step: ChatEntry) => {
      entries.push(step)
      seq += 1
      tell({ kind: 'event', event: { type: 'chat', ...view(project), entries: [step] } })
    },
    m3dReply: (project: string, text: string) => {
      const reply: ChatEntry = { id: entries.length + 1, kind: 'assistant', text, calls: [], model: setup.entries.find((e) => e.kind === 'assistant')!.model }
      entries.push(reply)
      seq += 1
      tell({ kind: 'event', event: { type: 'chat', ...view(project), entries: [reply] } })
    },
  })
}

/** Gives the page a screen's size and safe area. On an open page it is a fold or a turn: the page lives on, resized. */
async function fold(page: Page, { width, height, safe = { top: 0, right: 0, bottom: 0, left: 0 } }: Size) {
  const chrome = await page.context().newCDPSession(page)
  const { top, right, bottom, left } = safe
  // Too new for Playwright's types.
  await chrome.send('Emulation.setSafeAreaInsetsOverride' as never, { insets: { top, topMax: top, right, rightMax: right, bottom, bottomMax: bottom, left, leftMax: left } } as never)
  await page.setViewportSize({ width, height })
  // Playwright makes headless Chrome's window as large as the viewport, but that window keeps part of its height for a
  // toolbar. Chrome then scrolls nothing for a finger below what is left, though the page lays out, paints and takes
  // taps right down to its own edge. Whether a navigation undoes it is a race. A phone has no such window, so give this
  // one more height than any toolbar takes.
  const { windowId } = await chrome.send('Browser.getWindowForTarget')
  await chrome.send('Browser.setWindowBounds', { windowId, bounds: { width, height: height + 200 } })
}

async function open(page: Page, size: Size, more: Partial<Setup> = {}) {
  await fold(page, size)
  await page.addInitScript(fakeDevice, { computer, chats, entries, models, draft, ...more } satisfies Setup)
  // The usage data ask is answered (Don't share), so the chat list is clear. The usage data tests below ask.
  await page.addInitScript(() => localStorage.setItem('m3d.analytics.consent', '0'))
  await page.goto('./')
  await expect(page.getByRole('heading', { name: 'Designs', exact: true })).toBeVisible()
  if (!more.holdList) {
    const count = (more.chats ?? chats).length
    await expect(page.locator('.mobile-chats').getByRole('listitem')).toHaveCount(count)
    await expect(page.locator('.mobile-chats li')).toHaveCount(count ? count + 1 : 0)
    await expect(page.getByRole('button', { name: 'Room for one more', exact: true })).toHaveCount(count ? 1 : 0)
  }
}

/**
 * Where `target` sits, and whether a person can touch it: its whole box inside the viewport, and its center not under
 * anything else or clipped by a scroll box around it.
 */
const onScreen = (target: Locator) =>
  target.evaluate((el) => {
    const box = el.getBoundingClientRect()
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
    const inside = box.top >= 0 && box.left >= 0 && box.bottom <= innerHeight && box.right <= innerWidth
    return { inside, touchable: hit !== null && el.contains(hit), top: Math.round(box.top), bottom: Math.round(box.bottom), viewport: innerHeight }
  })

const onScreenNow = { inside: true, touchable: true }

/** Taps the center of `target` where it is now. A locator's own tap scrolls it into view first, which a person cannot do. */
async function tapInPlace(page: Page, target: Locator) {
  const box = await target.boundingBox()
  if (box === null) throw new Error('The target has no box to tap.')
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2)
}

/**
 * Swipes `scroller` with one finger until all of `target` is on screen and can be touched, as a person on a phone or
 * tablet does. Chrome's touch events scroll only a box a finger can scroll: never one the page clips, and never one with
 * `touch-action: none`. (Its synthesized scroll gesture moves nothing in headless Chrome, so the finger moves step by
 * step.) The finger uses the visible height of the scroller, starting just inside the edge, and always
 * moves farther than a tap. It rests before it lifts, so no fling carries the list on after it.
 */
async function swipeToTouch(page: Page, scroller: Locator, target: Locator) {
  const chrome = await page.context().newCDPSession(page)
  const box = await scroller.elementHandle()
  const bounds = await onScreen(scroller)
  const reached = async () => {
    const now = await onScreen(target)
    // The center can be touchable while the bottom of the row is still behind the tab bar.
    return now.inside && now.touchable && now.top >= bounds.top && now.bottom <= bounds.bottom
  }
  try {
    for (let i = 0; i < 50 && !(await reached()); i += 1) {
      const { x, y, delta, reach } = await target.evaluate((el, shownBox) => {
        const shown = shownBox!.getBoundingClientRect()
        const top = Math.max(shown.top, 0)
        const bottom = Math.min(shown.bottom, innerHeight)
        const delta = el.getBoundingClientRect().top - top
        // A half-screen swipe on a short landscape phone needs several more gestures per page.
        return { x: shown.left + shown.width / 2, y: delta > 0 ? bottom - 8 : top + 8, delta, reach: bottom - top - 16 }
      }, box)
      // The finger moves up to bring later content into view, so it travels the opposite way to the target.
      // A minimum swipe can move a tall card from clipped above to clipped below and back forever.
      // Give it room to approach the top edge again in one forward swipe.
      const minSwipe = 40
      const travel = delta < 0 && delta > -minSwipe
        ? reach
        : -Math.sign(delta) * Math.min(reach, Math.max(Math.abs(delta), minSwipe))
      const end = { x, y: y + travel }
      await chrome.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
      for (let step = 1; step <= 3; step += 1) {
        await chrome.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y + (travel * step) / 3 }] })
      }
      await page.waitForTimeout(150)
      await chrome.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [end] })
      await chrome.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      // The scroll lands after the touch ends. Wait until it holds still for three frames.
      await box!.evaluate(
        (el) =>
          new Promise<void>((done) => {
            let last = el.scrollTop
            let still = 0
            const look = () => {
              still = el.scrollTop === last ? still + 1 : 0
              last = el.scrollTop
              if (still >= 3) done()
              else requestAnimationFrame(look)
            }
            requestAnimationFrame(look)
          }),
      )
    }
    expect(await reached(), 'the swipes reached the target').toBe(true)
  } finally {
    await chrome.detach()
  }
}

// No navigation after the fold, so nothing can hide a screen that takes a finger only part of the way down.
test('the test screen scrolls under a finger right down to its bottom edge', async ({ page }) => {
  await fold(page, sizes[2])
  await page.setContent(`<meta name="viewport" content="width=device-width"><body style="margin: 0">
    <div id="list" style="position: fixed; bottom: 0; width: 100%; height: 60px; overflow: auto">
      <p style="margin: 0; height: 60px">first</p><p style="margin: 0; height: 60px">second</p>
    </div>`)
  await swipeToTouch(page, page.locator('#list'), page.getByText('second'))
})

test('a finger can bring a tall card that starts just above the scroller fully into view', async ({ page }) => {
  await fold(page, sizes[2])
  await page.setContent(`<meta name="viewport" content="width=device-width"><body style="margin: 0">
    <div id="list" style="height: 230px; overflow: auto">
      <div style="height: 130px"></div><div style="height: 211px">Tall card</div><div style="height: 230px"></div>
    </div>`)
  const list = page.locator('#list')
  const card = page.getByText('Tall card')
  await list.evaluate(el => el.scrollTop = 131)
  expect((await onScreen(card)).top).toBe(-1)
  await swipeToTouch(page, list, card)
  const position = await onScreen(card)
  expect(position).toMatchObject(onScreenNow)
  expect(position.top).toBeGreaterThanOrEqual(0)
  expect(position.bottom).toBeLessThanOrEqual(230)
})

async function openRow(page: Page, name: string) {
  const list = page.locator('.mobile-chats:visible')
  const row = list.getByRole('button', { name, exact: true })
  await swipeToTouch(page, list, row)
  expect(await onScreen(row)).toMatchObject(onScreenNow)
  await tapInPlace(page, row)
}

/** Opens the first chat from the list and waits for the design menu. */
async function openChat(page: Page) {
  await openRow(page, chats[0].title)
  await expect(page.getByRole('heading', { name: chats[0].title })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Design menu' })).toBeEnabled()
}

const plate: ModelFile = { rel: 'plate.stl', size: 10 * 1024 * 1024, modifiedMs: 1 }
const noPhoto = { ...draft, pictures: [] }
const downloads = (page: Page) => page.evaluate(() => (window as unknown as { m3dCalls: string[] }).m3dCalls.filter((url) => url.includes('/files/')))
const viewModel = (page: Page) => page.getByRole('button', { name: 'View model' })
const closeModel = (page: Page) => page.getByRole('button', { name: 'Close', exact: true })
/** The arrow of the sheet that says a model cannot be shown, which returns to the chat. */
const problemBack = (page: Page) => page.getByRole('dialog', { name: 'Model preview' }).getByRole('button', { name: 'Back', exact: true })

for (const size of sizes) {
  test.describe(`${size.name} ${size.width}x${size.height}`, () => {
    test('Designs keeps the last row in reach across Settings', async ({ page }) => {
      await open(page, size)
      await page.screenshot({ path: test.info().outputPath('designs.png') })
      const nav = page.getByRole('navigation')
      const designs = nav.getByRole('button', { name: 'Designs', exact: true })
      const settings = nav.getByRole('button', { name: 'Settings', exact: true })
      await expect(nav).toBeVisible()
      await expect(designs).toHaveAttribute('aria-current', 'page')
      const refresh = page.getByRole('button', { name: /^Refresh/ })
      const sidebar = size.tablet && !size.clock
      const strip = size.safe && Math.max(size.safe.left, size.safe.right) >= 72
      const library = nav.getByRole('button', { name: 'Library' })
      await expect(library).toHaveCount(1)
      for (const button of [designs, library, settings, refresh]) {
        expect(await onScreen(button)).toMatchObject(onScreenNow)
        const box = (await button.boundingBox())!
        expect(Math.min(box.height, box.width)).toBeGreaterThanOrEqual(44)
        expect(box.y + box.height).toBeLessThanOrEqual(size.height - (size.safe?.bottom ?? 0))
        if (button === refresh) continue
        if (strip) {
          expect(box.y).toBeGreaterThanOrEqual(size.clock![3])
          expect(Math.abs(box.x + box.width / 2 - (size.clock![0] + size.clock![2]) / 2)).toBeLessThan(2)
        } else if (sidebar) {
          expect(box.x + box.width).toBeLessThanOrEqual((await page.locator('.mobile-chats:visible').boundingBox())!.x)
        } else {
          const top = size.safe?.top ?? 0
          expect(box.y).toBeGreaterThanOrEqual(top)
          expect(box.y + box.height).toBeLessThanOrEqual(top + 60)
        }
      }
      await expect(nav.getByRole('button')).toHaveCount(sidebar ? 7 : 3)
      if (sidebar) {
        await expect(nav.getByText('Materialize 3D')).toBeVisible()
        await expect(nav.getByText('Mac connected')).toBeVisible()
        await expect(nav.getByText('No model yet')).toHaveCount(4)
      }
      const room = page.getByRole('button', { name: 'Room for one more', exact: true })
      await swipeToTouch(page, page.locator('.mobile-chats:visible'), room)
      expect(await onScreen(room)).toMatchObject(onScreenNow)
      const box = (await room.boundingBox())!
      expect(box.y + box.height).toBeLessThanOrEqual((await page.locator('.shelf-start').boundingBox())!.y)
      if (size.clock) {
        const [left, , right, bottom] = size.clock
        expect(box.y >= bottom || box.x >= right || box.x + box.width <= left).toBe(true)
      }
      const last = page.getByRole('button', { name: chats[chats.length - 1].title, exact: true })
      await swipeToTouch(page, page.locator('.mobile-chats:visible'), last)
      const place = await onScreen(last)
      expect(place).toMatchObject(onScreenNow)
      const start = page.getByRole('button', { name: 'New design' })
      expect(await onScreen(start)).toMatchObject(onScreenNow)
      expect(place.bottom).toBeLessThanOrEqual((await start.boundingBox())!.y)
      await tapInPlace(page, settings)
      if (!sidebar && !strip) {
        for (const button of [designs, library, settings]) {
          expect((await button.boundingBox())!.y).toBeGreaterThan(size.height - 120)
          expect(await onScreen(button)).toMatchObject(onScreenNow)
        }
      }
      await expect(settings).toHaveAttribute('aria-current', 'page')
      await expect(page.getByRole('button', { name: 'Paired Mac' })).toBeVisible()
      await expect(page.getByText(computer.name)).toBeVisible()
      await page.screenshot({ path: test.info().outputPath('settings.png') })
      expect(await onScreen(designs)).toMatchObject(onScreenNow)
      await tapInPlace(page, designs)
      await expect(designs).toHaveAttribute('aria-current', 'page')
      expect(await onScreen(last)).toEqual(place)
      await tapInPlace(page, last)
      await expect(page.getByRole('heading', { name: chats[chats.length - 1].title })).toBeVisible()
      await expect(nav).toBeHidden()
      await tapInPlace(page, page.getByRole('button', { name: 'Designs' }))
      await expect(nav).toBeVisible()
    })

    test('the newest line is in view after closing the full screen model', async ({ page }) => {
      await open(page, size, { files: [plate], draft: noPhoto })
      await openChat(page)
      const newest = () => page.getByTestId('messages').locator('.msg-agent').last()
      await expect(newest()).toHaveText(`Answer ${entries.length / 2}: the bracket is now 2 mm thicker at the wall.`)
      await expect.poll(() => onScreen(newest())).toMatchObject(onScreenNow)
      const reply = 'The thicker bracket is ready to slice.'
      const chatPane = page.locator('.mobile-chat-pane')
      await expect(page.getByRole('tablist')).toHaveCount(0)
      await expect(viewModel(page)).toBeVisible()
      await tapInPlace(page, viewModel(page))
      await expect(closeModel(page)).toBeFocused()
      await expect(page.getByRole('textbox')).toBeHidden()
      await page.evaluate(([project, text]) => (window as unknown as { m3dReply: (p: string, t: string) => void }).m3dReply(project, text), [chats[0].id, reply])
      await tapInPlace(page, closeModel(page))
      await expect(viewModel(page)).toBeFocused()
      await expect(chatPane).toBeVisible()
      await expect(newest()).toHaveText(reply)
      await expect.poll(() => onScreen(newest())).toMatchObject(onScreenNow)
    })
  })
}

for (const size of [...sizes, cutoutOnSide]) {
  test(`${size.name}: the design menu and every AI choice are in reach with a photo attached`, async ({ page }) => {
    await open(page, size)
    await openChat(page)
    await page.addStyleTag({ content: '* { letter-spacing: 0.5px }' })
    const button = (name: string | RegExp) => page.getByRole('button', { name })
    const check = async (target: Locator) => {
      expect(await onScreen(target)).toMatchObject(onScreenNow)
      const box = (await target.boundingBox())!
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44)
      expect(box.y + box.height).toBeLessThanOrEqual(size.height - (size.safe?.bottom ?? 0))
      if (size === duo.openOnSide) expect(box.x < size.width / 2 && box.x + box.width > size.width / 2).toBe(false)
    }
    const menu = button('Design menu')
    await check(menu)
    const box = (await menu.boundingBox())!
    if (size.safe && Math.max(size.safe.left, size.safe.right) >= 72) {
      expect(box.y).toBeGreaterThanOrEqual(size.clock![3])
      expect(box.x + box.width / 2).toBeCloseTo((size.clock![0] + size.clock![2]) / 2, 0)
    }
    await tapInPlace(page, menu)
    const dialog = page.getByRole('dialog')
    await expect(dialog).toHaveAccessibleName('Chat 1')
    await check(button(/Who does the work/))
    await page.screenshot({ path: test.info().outputPath('menu.png') })
    await tapInPlace(page, button(/Who does the work/))
    await expect(dialog).toHaveAccessibleName('Who does the work')
    await check(button('Close'))
    await check(button('Save'))
    await page.screenshot({ path: test.info().outputPath('roles.png') })
    const body = dialog.getByRole('region')
    for (const role of [/^Lead:/, /^Helper:/]) {
      const picker = button(role)
      await swipeToTouch(page, body, picker)
      await check(picker)
      await tapInPlace(page, picker)
      await expect(dialog).toHaveAccessibleName('Choose an AI')
      await check(button('Done'))
      const options = dialog.getByRole('radio')
      await expect(options).toHaveCount(models.length)
      await page.screenshot({ path: test.info().outputPath('choices.png') })
      for (const option of await options.all()) {
        await swipeToTouch(page, body, option)
        await check(option)
      }
      await tapInPlace(page, button('Back'))
      await expect(picker).toBeFocused()
    }
    await page.keyboard.press('Escape')
    await expect(menu).toBeFocused()
  })
}

/** The controls and titles in sight that a person cannot use: past the screen's edge, or under the clock and camera. */
const outOfReach = (page: Page, size: Size) =>
  page.evaluate((clock) => {
    const seen = Array.from(document.querySelectorAll<HTMLElement>('button, textarea, [role="switch"], h1, h2, p, .mobile-file'))
    return seen.flatMap((el) => {
      // A line's box runs to the end of its row, so what counts is where its words are.
      const range = document.createRange()
      range.selectNodeContents(el)
      const box = /^(H\d|P)$/.test(el.tagName) ? range.getBoundingClientRect() : el.getBoundingClientRect()
      // A row of a list that scrolls may be cut by its list. The swipe test covers those.
      if (box.width === 0 || el.matches('.mobile-chats ul *, .messages *, .mobile-file *')) return []
      const name = el.getAttribute('aria-label') ?? el.textContent ?? el.tagName
      const outside = box.left < 0 || box.top < 0 || box.right > innerWidth || box.bottom > innerHeight
      const covered = clock !== undefined && box.right > clock[0] && box.left < clock[2] && box.top < clock[3] && box.bottom > clock[1]
      return outside || covered ? [`${name}: ${outside ? 'off the screen' : 'under the clock'}`] : []
    })
  }, size.clock)

for (const size of Object.values(duo)) {
  test(`${size.name} ${size.width}x${size.height}: no control sits under the clock on any screen`, async ({ page }) => {
    const shot = (name: string) => page.screenshot({ path: test.info().outputPath(`${name}.png`) })
    await open(page, size, { files })
    expect(await outOfReach(page, size), 'the chat list').toEqual([])
    await shot('1-chats')
    await tapInPlace(page, page.getByRole('button', { name: 'Settings', exact: true }))
    await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible()
    expect(await outOfReach(page, size), 'Settings').toEqual([])
    await shot('2-settings')
    await tapInPlace(page, page.getByRole('button', { name: 'Designs', exact: true }))
    await openChat(page)
    expect(await outOfReach(page, size), 'a chat').toEqual([])
    await shot('3-chat')
    await expect(page.getByText('is too large to show on this device')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible()
    expect(await downloads(page)).toEqual([])
    await tapInPlace(page, viewModel(page))
    const tooLarge = page.getByRole('heading', { name: 'This model is over 64 MB' })
    await expect(tooLarge).toBeVisible()
    expect(await outOfReach(page, size), 'the model').toEqual([])
    if (size === duo.openOnSide) {
      const retry = (await page.getByRole('button', { name: 'Choose another file' }).boundingBox())!
      expect(retry.x + retry.width).toBeLessThan(size.width / 2)
    }
    expect(await onScreen(tooLarge)).toMatchObject(onScreenNow)
    await shot('4-model')
  })

  test(`${size.name} ${size.width}x${size.height}: what the model's place says in words is clear of the clock`, async ({ page }) => {
    // No model yet, files that did not load, and a file that the viewer could not read, below the row of files.
    const small: ModelFile = { ...files[0], size: 900 }
    const cases: [Partial<Setup>, string | null][] = [
      [{}, 'No model in this chat yet.'],
      [{ filesFail: true }, 'The model files did not load.'],
      [{ files: [small, ...files], modelFailsOnce: true }, null],
    ]
    for (const [more, words] of cases) {
      await page.goto('about:blank')
      await open(page, size, more)
      await openChat(page)
      const said = words === null ? page.locator('.model-view .preview-note') : page.getByText(words)
      await expect(said).toBeVisible()
      expect(await outOfReach(page, size), words ?? 'the viewer').toEqual([])
      if (more.filesFail) expect(await onScreen(page.getByRole('button', { name: 'Try again' }))).toMatchObject(onScreenNow)
      if (words !== null) continue
      await tapInPlace(page, viewModel(page))
      await expect(page.getByRole('dialog', { name: 'Model preview' }).getByRole('heading', { name: 'Model preview' })).toBeFocused()
      expect(await outOfReach(page, size)).toEqual([])
      expect(await onScreen(page.getByRole('heading', { name: 'Can’t open the model' }))).toMatchObject(onScreenNow)
    }
  })

  test(`${size.name} ${size.width}x${size.height}: the usage ask is clear of the clock`, async ({ page }) => {
    await fold(page, size)
    await page.addInitScript(fakeDevice, { computer, chats: [], entries, models, draft } satisfies Setup)
    await page.goto('./')
    await expect(page.getByRole('dialog', { name: 'Help improve Materialize 3D?' })).toBeVisible()
    expect(await outOfReach(page, size), 'the usage ask').toEqual([])
  })
}

test('a scan in progress lives through a fold, and Close still ends it', async ({ page }) => {
  await fold(page, duo.closed)
  await page.addInitScript(fakeDevice, { computer: null, scanWaits: true, chats, entries, models, draft } satisfies Setup)
  await page.goto('./')
  await page.getByRole('button', { name: 'Pair your Mac' }).tap()
  await page.getByRole('button', { name: 'Scan pairing code' }).tap()
  const cancel = page.getByRole('button', { name: 'Close' })
  for (const size of [duo.openOnSide, duo.open, duo.closedOnSide]) {
    await fold(page, size)
    await expect.poll(() => onScreen(cancel), { message: size.name }).toMatchObject(onScreenNow)
  }
  const calls = await page.evaluate(() => (window as unknown as { m3dCalls: string[] }).m3dCalls)
  expect(calls.filter((call) => call.endsWith('|scan'))).toHaveLength(1)
  await tapInPlace(page, cancel)
  await expect(page.getByRole('button', { name: 'Scan pairing code' })).toBeEnabled()
})

test('an open Duo splits a chat at the hinge, both ways up', async ({ page }) => {
  await open(page, duo.openOnSide, { files: [plate] })
  await openChat(page)
  for (const size of [duo.openOnSide, duo.open]) {
    await fold(page, size)
    const side = size.width > size.height
    const chat = page.locator('.mobile-chat-pane')
    const seam = () => chat.evaluate((pane, side) => pane.getBoundingClientRect()[side ? 'left' : 'top'], side)
    await expect.poll(async () => Math.abs((await seam()) - (side ? size.width : size.height) / 2)).toBeLessThanOrEqual(1)
    const button = (await viewModel(page).boundingBox())!
    expect(side ? button.x + button.width : button.y + button.height).toBeLessThan(await seam())
  }
})

test('folding, unfolding and turning keep the chat, the draft and the turned model', async ({ page }) => {
  await fold(page, duo.closed)
  await page.addInitScript(fakeDevice, { computer: null, chats, entries, models, draft } satisfies Setup)
  await page.goto('./')
  await page.getByRole('button', { name: 'Try a demo' }).tap()
  await visitLibrary(page)
  await tapInPlace(page, page.getByRole('button', { name: 'Twist planter', exact: true }))
  const model = page.getByRole('img', { name: '3D model planter.3mf' })
  await expect(model).toBeVisible()
  const original = await model.locator('canvas').elementHandle()
  await tapInPlace(page, closeModel(page))
  await expect(viewModel(page)).toBeFocused()
  // Drag the preview by touch. Compare the middle of the canvas, clear of the button and its focus ring.
  const box = (await model.boundingBox())!
  const x = Math.round(box.x + box.width / 2)
  const y = Math.round(box.y + box.height / 2)
  const angle = () => page.screenshot({ clip: { x: x - 50, y: y - 40, width: 100, height: 80 } })
  const before = await angle()
  const touch = await page.context().newCDPSession(page)
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
  for (let step = 1; step <= 5; step += 1) await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + 13 * step, y }] })
  // The finger rests before it lifts. Chrome takes the next tap after a fling as the one that stops it.
  await page.waitForTimeout(150)
  await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + 65, y }] })
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await touch.detach()
  const turned = await angle()
  expect(turned.equals(before)).toBe(false)
  await tapInPlace(page, viewModel(page))
  await expect(closeModel(page)).toBeFocused()

  await fold(page, duo.openOnSide)
  await tapInPlace(page, closeModel(page))
  await expect(viewModel(page)).toBeFocused()
  const message = page.getByRole('textbox', { name: 'Ask for a change' })
  await message.fill('Make the arm 5 mm thicker')
  for (const size of [duo.closedOnSide, duo.closedOnOtherSide, duo.closed, duo.open, duo.openOnSide, duo.closed]) {
    await fold(page, size)
    await expect(page.getByRole('heading', { name: 'Twist planter' }), size.name).toBeVisible()
    await expect(message, size.name).toHaveValue('Make the arm 5 mm thicker')
    await expect.poll(() => onScreen(message), { message: size.name }).toMatchObject(onScreenNow)
    expect(await model.locator('canvas').evaluate((node, first) => node === first, original), size.name).toBe(true)
  }
  await expect.poll(async () => (await angle()).equals(turned)).toBe(true)
})

for (const spacing of [0, 1]) test(`a fold keeps a reader at the newest line, or at the message they scrolled up to, with ${spacing ? 'wide' : 'normal'} letters`, async ({ page }) => {
  await open(page, duo.closed, { files: [plate], draft: noPhoto })
  await openChat(page)
  await page.addStyleTag({ content: `* { letter-spacing: ${spacing}px !important }` })
  const messages = page.getByTestId('messages')
  const newest = messages.locator('.msg-agent').last()
  for (const size of [duo.openOnSide, duo.closedOnSide, duo.open, duo.closed]) {
    await fold(page, size)
    await expect.poll(() => onScreen(newest), { message: size.name }).toMatchObject(onScreenNow)
  }
  // A few answers up: far enough to leave the newest line, near enough for a few swipes in any font.
  const read = messages.locator('.msg-agent').nth(25)
  await swipeToTouch(page, messages, read)
  expect(await onScreen(read)).toMatchObject(onScreenNow)
  await tapInPlace(page, viewModel(page))
  await page.keyboard.press('Escape')
  await expect(viewModel(page)).toBeFocused()
  // The chat puts its place back in the frame after the focus.
  await expect.poll(() => onScreen(read)).toMatchObject(onScreenNow)
  for (const size of [duo.openOnSide, duo.closed]) {
    await fold(page, size)
    await expect.poll(() => onScreen(read), { message: size.name }).toMatchObject(onScreenNow)
  }
})

test('turning a closed Duo from one side to the other moves the controls with the camera', async ({ page }) => {
  await open(page, duo.closedOnSide)
  await openChat(page)
  // The page keeps its size in this turn, so only the safe area tells it.
  for (const size of [duo.closedOnOtherSide, duo.closedOnSide]) {
    await fold(page, size)
    const camera = (size.clock[0] + size.clock[2]) / 2
    await expect
      .poll(async () => {
        const back = (await page.getByRole('button', { name: 'Designs' }).boundingBox())!
        return Math.abs(back.x + back.width / 2 - camera)
      }, { message: size.name })
      .toBeLessThan(2)
    expect(await onScreen(page.getByRole('button', { name: 'Send reply' })), size.name).toMatchObject(onScreenNow)
  }
})

test('a reply that came behind the full screen model is in view after an unfold and Close, though the reader had scrolled up', async ({ page }) => {
  await open(page, duo.closed, { files: [plate], draft: noPhoto })
  await openChat(page)
  const messages = page.getByTestId('messages')
  await swipeToTouch(page, messages, messages.locator('.msg-agent').nth(25))
  await tapInPlace(page, viewModel(page))
  const reply = 'The thicker bracket is ready to slice.'
  await page.evaluate(([project, text]) => (window as unknown as { m3dReply: (p: string, t: string) => void }).m3dReply(project, text), [chats[0].id, reply])
  await fold(page, duo.openOnSide)
  await tapInPlace(page, closeModel(page))
  await expect.poll(() => onScreen(messages.getByText(reply))).toMatchObject(onScreenNow)
})

async function installKeyboard(page: Page) {
  // iOS slides the keyboard over the page and tells only the visual viewport. Chrome has no keyboard, so this stands in.
  await page.addInitScript(() => {
    const view = Object.assign(new EventTarget(), { height: innerHeight, offsetTop: 0, scale: 1 })
    Object.defineProperty(window, 'visualViewport', { value: view })
    Object.assign(window, {
      m3dKeyboard: (height: number, offsetTop: number) => {
        Object.assign(view, { height, offsetTop })
        view.dispatchEvent(new Event('resize'))
      },
    })
  })
}

const keyboard = (page: Page, height: number, offset: number) =>
  page.evaluate(([h, o]) => (window as unknown as { m3dKeyboard: (h: number, o: number) => void }).m3dKeyboard(h, o), [height, offset] as const)

const desktop: Size = { name: 'desktop', width: 1440, height: 900, tablet: true }
async function visitLibrary(page: Page) {
  const tab = page.getByRole('navigation').getByRole('button', { name: 'Library' })
  await expect(tab).toHaveCount(1)
  await tapInPlace(page, tab)
  await expect(tab).toHaveAttribute('aria-current', 'page')
  await expect(page.getByRole('heading', { name: 'Library' })).toBeVisible()
}

const made = chats.map((chat, i) => ({
  ...chat,
  status: { ...chat.status, parts: i === 0 ? 1 : 0, printFiles: i > 1 ? 2 : 0, printed: i === 3 || i === 4, running: i === 4 },
}))

for (const size of [sizes[0], sizes[3]]) test(`${size.name} › words keep a contrast of 4.5 to 1 on every ground of the Designs page, in light and dark`, async ({ page }) => {
  const standings = [{ running: true }, { printFiles: 1 }, { printed: true }, { parts: 1 }]
  await open(page, size, { chats: chats.map((chat, i) => ({ ...chat, status: { ...chat.status, ...standings[i % 4] } })) })
  const low = () =>
    page.evaluate(() => {
      const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
      const rgb = (color: string) => {
        canvas.clearRect(0, 0, 1, 1)
        canvas.fillStyle = color
        canvas.fillRect(0, 0, 1, 1)
        return [...canvas.getImageData(0, 0, 1, 1).data]
      }
      const light = (color: number[]) => {
        const [r, g, b] = color.map((c) => (c / 255 <= 0.03928 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4))
        return 0.2126 * r + 0.7152 * g + 0.0722 * b
      }
      const ground = (el: Element | null): number[] => {
        if (el === null) return [255, 255, 255]
        const color = rgb(getComputedStyle(el).backgroundColor)
        return color[3] === 255 ? color : ground(el.parentElement)
      }
      const words = document.createTreeWalker(document.querySelector('.designs-shell')!, NodeFilter.SHOW_TEXT)
      const found = new Set<string>()
      while (words.nextNode()) {
        const el = words.currentNode.parentElement!
        if (!words.currentNode.textContent!.trim() || !el.checkVisibility()) continue
        const [a, b] = [light(rgb(getComputedStyle(el).color)), light(ground(el))].sort((x, y) => y - x)
        const ratio = (a + 0.05) / (b + 0.05)
        if (ratio < 4.5) found.add(`${words.currentNode.textContent} ${ratio.toFixed(2)}`)
      }
      return [...found]
    })
  const look = async (when: string) => expect(await low(), when).toEqual([])
  const press = async (target: Locator, when: string) => {
    const box = (await target.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    await look(when)
    await page.mouse.up()
  }
  await look('light')
  await tapInPlace(page, page.getByRole('button', { name: 'Filter designs' }))
  await tapInPlace(page, page.getByRole('dialog').getByText('Ready to print', { exact: true }))
  await tapInPlace(page, page.getByRole('button', { name: 'Show results' }))
  await expect(page.locator('.design-chip')).toBeVisible()
  await look('light, with a filter')
  const dark = async (on: boolean) => {
    await tapInPlace(page, page.getByRole('navigation').getByRole('button', { name: 'Settings' }))
    await look('Settings')
    await press(page.getByRole('navigation').getByRole('button', { name: 'Settings' }), 'the current tab, pressed')
    await tapInPlace(page, page.getByRole('button', { name: 'Appearance' }))
    await tapInPlace(page, page.getByRole('radio', { name: on ? 'Dark' : 'Light' }))
    await look('Appearance')
    await press(page.locator('.setting-row:has(:checked)'), 'the picked appearance, pressed')
    await tapInPlace(page, page.getByRole('navigation').getByRole('button', { name: 'Designs' }))
  }
  await dark(true)
  await look('dark, with a filter')
  await tapInPlace(page, page.locator('.design-chip'))
  await expect(page.locator('.design-chip')).toHaveCount(0)
  await look('dark')
  await dark(false)
  await page.evaluate(() => (window as unknown as { m3dDrop: () => void }).m3dDrop())
  await expect(page.getByText('As your Mac left them')).toBeVisible()
  await look('light and offline')
  await dark(true)
  await look('dark and offline')
})

test('an open Duo turned the other way keeps the Library’s views off the hinge', async ({ page }) => {
  const turned: Size = { ...duo.openOnSide, name: 'open Duo on its other side', safe: { top: 0, right: 0, bottom: 34, left: 84 }, clock: [0, 0, 84, 100] }
  await open(page, turned, { chats: made })
  await visitLibrary(page)
  const box = (await page.getByRole('radiogroup').boundingBox())!
  expect(box.x + box.width).toBeLessThanOrEqual(turned.width / 2)
})

for (const size of [...sizes, cutoutOnSide, desktop]) {
  test(`${size.name} ${size.width}x${size.height}: Library tiles fit and open the model`, async ({ page }) => {
    await open(page, size, { chats: made, files })
    await visitLibrary(page)
    await expect(page.getByText('Models from all your designs')).toBeVisible()
    const views = page.getByRole('radiogroup')
    await expect(views.getByRole('radio')).toHaveCount(3)
    for (const radio of await views.getByRole('radio').all()) {
      expect(await onScreen(radio)).toMatchObject(onScreenNow)
      const box = (await radio.boundingBox())!
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44)
    }
    const tiles = page.getByRole('list').getByRole('button')
    await expect(tiles).toHaveCount(39)
    const boxes = await tiles.evaluateAll((buttons) => buttons.map((el) => {
      const { left, top, right, bottom } = el.getBoundingClientRect()
      return { left, top, right, bottom }
    }))
    const columns = boxes.filter((box) => box.top === boxes[0].top).length
    if (size.width <= 466) expect(columns).toBe(2)
    if (size === desktop) expect(columns).toBeGreaterThan(2)
    for (const box of boxes) {
      expect(box.left).toBeGreaterThanOrEqual(size.safe?.left ?? 0)
      expect(box.right).toBeLessThanOrEqual(size.width - (size.safe?.right ?? 0))
      if (size === duo.openOnSide) expect(box.right <= size.width / 2 || box.left >= size.width / 2).toBe(true)
      if (size === duo.open) expect(box.bottom <= size.height / 2 || box.top >= size.height / 2).toBe(true)
    }
    const first = tiles.first()
    const icon = (await first.getByRole('img', { name: 'Chat 1' }).boundingBox())!
    expect(icon.width).toBeGreaterThan(120)
    expect(icon.height).toBeCloseTo(icon.width, 0)
    await page.screenshot({ path: test.info().outputPath('library.png') })
    await swipeToTouch(page, page.getByRole('region', { name: 'Library' }), first)
    expect(await onScreen(first)).toMatchObject(onScreenNow)
    await tapInPlace(page, first)
    await expect(page.getByRole('heading', { name: 'This model is over 64 MB' })).toBeVisible()
    await expect(page.getByRole('dialog', { name: 'Model preview' }).getByRole('heading', { name: 'Model preview' })).toBeFocused()
    await expect(page.getByRole('textbox', { name: 'Ask for a change' })).toBeHidden()
    await tapInPlace(page, problemBack(page))
    await expect(page.getByRole('heading', { name: 'Chat 1', exact: true })).toBeVisible()
    await expect(page.getByRole('textbox', { name: 'Ask for a change' })).toBeVisible()
    await expect(viewModel(page)).toBeFocused()
    const back = page.getByRole('button', { name: 'Library' })
    expect(await onScreen(back)).toMatchObject(onScreenNow)
    await tapInPlace(page, back)
    await expect(first).toBeVisible()
  })
}

test('the upright Duo keeps Library controls above the fold as the grid scrolls or empties', async ({ page }) => {
  await open(page, duo.open, { chats: made.slice(5, 14) })
  await visitLibrary(page)
  const printed = page.getByRole('radio', { name: 'Printed' })
  const place = await onScreen(printed)
  const last = page.getByRole('listitem').last().getByRole('button')
  await swipeToTouch(page, page.getByRole('list'), last)
  expect(await onScreen(last)).toMatchObject(onScreenNow)
  expect((await onScreen(last)).top).toBeGreaterThan(duo.open.height / 2)
  await tapInPlace(page, printed)
  await expect(page.getByRole('heading', { name: 'Nothing marked printed' })).toBeVisible()
  expect(await onScreen(printed)).toEqual(place)
  const designs = page.getByRole('button', { name: 'Open designs' })
  expect(await onScreen(designs)).toMatchObject(onScreenNow)
  await tapInPlace(page, designs)
  await expect(page.getByRole('region', { name: 'Library' })).toBeHidden()
})

test('Library filters and searches the same list without another request and keeps the chosen place', async ({ page }) => {
  await open(page, phone, { chats: made.slice(0, 12) })
  await expect(page.getByText('Mac connected')).toBeVisible()
  const calls = () => page.evaluate(() => (window as unknown as { m3dCalls: string[] }).m3dCalls)
  const before = await calls()
  expect(before).toContain('m3dremote://localhost/api/v1/chats')
  await visitLibrary(page)
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const radio = (name: string) => page.getByRole('radio', { name })
  const tiles = page.getByRole('list').getByRole('button')
  await expect(radio('All models')).toBeChecked()
  await expect(tiles).toHaveCount(11)
  await expect(tiles.first()).toHaveAccessibleDescription('Model made')
  await expect(tiles.nth(1)).toHaveAccessibleDescription('Ready to print')
  await expect(tiles.nth(2)).toHaveAccessibleDescription('Printed')
  await expect(tiles.nth(3)).toHaveAccessibleDescription('Working')
  await radio('All models').press('ArrowRight')
  await expect(radio('Print files')).toBeChecked()
  await expect(tiles).toHaveCount(10)
  await expect(tiles.first()).toHaveAccessibleName('Chat 3')
  await page.keyboard.press('ArrowRight')
  await expect(radio('Printed')).toBeChecked()
  await expect(tiles).toHaveCount(2)
  await expect(tiles.first()).toHaveAccessibleName('Chat 4')
  await expect(tiles.last()).toHaveAccessibleName('Chat 5')
  await tapInPlace(page, button('Search designs'))
  await expect(page.getByRole('searchbox')).toBeFocused()
  await page.keyboard.type('2 chat')
  await expect(button('Chat 2')).toBeVisible()
  await tapInPlace(page, button('Back'))
  await expect(radio('Printed')).toBeChecked()
  await tapInPlace(page, radio('Print files'))
  await tapInPlace(page, button('Settings'))
  await visitLibrary(page)
  await expect(radio('Print files')).toBeChecked()
  const last = button('Chat 12')
  await swipeToTouch(page, page.getByRole('region', { name: 'Library' }), last)
  const place = await onScreen(last)
  expect(place).toMatchObject(onScreenNow)
  await tapInPlace(page, button('Settings'))
  await visitLibrary(page)
  expect(await onScreen(last)).toEqual(place)
  expect(await calls()).toEqual(before)
  await tapInPlace(page, last)
  await tapInPlace(page, closeModel(page))
  await expect(page.getByRole('heading', { name: 'Chat 12' })).toBeVisible()
  await tapInPlace(page, button('Library'))
  await expect(radio('Print files')).toBeChecked()
  expect(await onScreen(last)).toEqual(place)
  await page.reload()
  await visitLibrary(page)
  await expect(radio('All models')).toBeChecked()
})

test('Library distinguishes a pending read, a failed read and saved models offline', async ({ page }) => {
  await open(page, phone, { chats: made, holdList: true })
  await expect(page.getByText('Mac connected')).toBeVisible()
  await visitLibrary(page)
  const library = page.getByRole('region', { name: 'Library' })
  await expect(library.getByRole('status')).toHaveText('Loading designs from your Mac')
  await expect(library.getByText('No models yet')).toHaveCount(0)
  await page.evaluate(() => (window as unknown as { m3dFailList: () => void }).m3dFailList())
  await expect(library.getByRole('alert')).toContainText("Designs didn't load")
  await tapInPlace(page, library.getByRole('button', { name: 'Load again' }))
  await expect(library.getByRole('listitem')).toHaveCount(39)
  await page.evaluate(() => (window as unknown as { m3dOffline: () => void }).m3dOffline())
  await expect(library.getByText(/Mac offline/)).toBeVisible()
  await expect(library.getByRole('button', { name: /^Check/ })).toBeVisible()
  await expect(library.getByRole('button', { name: 'Chat 5' })).toHaveAccessibleDescription('Was working when last seen')
})

test('Library explains each empty view and opens Designs', async ({ page }) => {
  await open(page, phone, { chats: [] })
  await expect(page.getByText('Your first design')).toBeVisible()
  await visitLibrary(page)
  for (const [name, heading] of [['All models', 'No models yet'], ['Print files', 'No print files yet'], ['Printed', 'Nothing marked printed']]) {
    await tapInPlace(page, page.getByRole('radio', { name }))
    await expect(page.getByRole('heading', { name: heading })).toBeVisible()
    if (name === 'Print files') {
      await expect(page.getByText('Open a design and ask for a print file. It shows here when it is ready.')).toBeVisible()
      await page.screenshot({ path: test.info().outputPath('empty-library.png') })
    }
    expect(await onScreen(page.getByRole('button', { name: 'Open designs' }))).toMatchObject(onScreenNow)
  }
  await tapInPlace(page, page.getByRole('button', { name: 'Open designs' }))
  await expect(page.getByRole('heading', { name: 'Designs', exact: true })).toBeVisible()
})

for (const size of [...sizes, cutoutOnSide, desktop]) {
  test(`${size.name} ${size.width}x${size.height}: search and filter stay in reach`, async ({ page }) => {
    await installKeyboard(page)
    await open(page, size)
    const list = page.locator('.mobile-chats:visible')
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const check = async (target: Locator) => {
      expect(await onScreen(target)).toMatchObject(onScreenNow)
      const box = (await target.boundingBox())!
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44)
      if (size.clock) {
        const [left, , right, bottom] = size.clock
        expect(box.y >= bottom || box.x >= right || box.x + box.width <= left).toBe(true)
      }
      return box
    }
    await page.screenshot({ path: test.info().outputPath('before-search.png') })
    const search = button('Search designs')
    await expect(search).toBeVisible()
    await check(search)
    await tapInPlace(page, search)
    const field = page.getByRole('searchbox')
    await expect(field).toBeFocused()
    await expect(field).toHaveCSS('font-size', '16px')
    await page.keyboard.type('Chat 4')
    const height = size.height <= 402 ? 110 : size.height <= 466 ? 168 : size.height <= 678 ? 310 : 417
    const offset = size.height === 466 ? 114 : 0
    await keyboard(page, height, offset)
    // A phone's tabs give their place to the keyboard. A tablet's sidebar is beside the page, so it stays.
    const sidebar = size === desktop || size.name === 'tablet'
    await expect(page.getByRole('navigation')).toBeVisible({ visible: sidebar })
    for (const target of [button('Back'), field, button('Clear text'), list.getByRole('button', { name: 'Chat 4', exact: true })]) {
      const box = await check(target)
      expect(box.y).toBeGreaterThanOrEqual(offset)
      expect(box.y + box.height).toBeLessThanOrEqual(offset + height)
    }
    await page.screenshot({ path: test.info().outputPath('search.png') })
    await keyboard(page, size.height, 0)
    await page.keyboard.type('x')
    await expect(page.getByText('No matches')).toBeVisible()
    await page.screenshot({ path: test.info().outputPath('no-matches.png') })
    await tapInPlace(page, button('Back'))
    const filter = button('Filter designs')
    await swipeToTouch(page, list, filter)
    await check(filter)
    await tapInPlace(page, filter)
    const sheet = page.getByRole('dialog')
    await expect(sheet).toBeVisible()
    await check(button('Close'))
    const option = sheet.getByRole('radio', { name: 'No model yet' })
    await swipeToTouch(page, sheet, option)
    await check(option)
    await tapInPlace(page, option)
    const apply = button('Show results')
    await swipeToTouch(page, sheet, apply)
    await check(apply)
    await page.screenshot({ path: test.info().outputPath('filter.png') })
    await tapInPlace(page, apply)
    await expect(filter).toBeFocused()
    await check(filter)
    const chip = await check(button('Remove the filter No model yet'))
    // The count and the filter button share the chip's line, in a font wider than this machine's too.
    expect(Math.abs((await filter.boundingBox())!.y - chip.y)).toBeLessThan(12)
    await page.addStyleTag({ content: '.design-heading { letter-spacing: 0.12em }' })
    const wide = await check(button('Remove the filter No model yet'))
    expect(Math.abs((await check(filter)).y - wide.y), 'in a wide font').toBeLessThan(12)
    const name = page.locator('.design-chip span')
    expect(await name.evaluate((el) => el.scrollWidth <= el.clientWidth), 'the count gives way before the filter’s name').toBe(true)
    await expect(list.getByText('40 designs')).toBeVisible()
    await page.screenshot({ path: test.info().outputPath('filtered.png') })
    expect(await list.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  })
}

test('Escape closes the filter wherever the focus is, and nothing behind it takes focus, in the demo too', async ({ page }) => {
  await fold(page, phone)
  await page.addInitScript(fakeDevice, { computer: null, chats, entries, models, draft } satisfies Setup)
  await page.goto('./')
  await page.getByRole('button', { name: 'Try a demo' }).tap()
  const filter = page.getByRole('button', { name: 'Filter designs' })
  await tapInPlace(page, filter)
  const sheet = page.getByRole('dialog', { name: 'Filter designs' })
  await expect(sheet).toBeVisible()
  // Safari rings a focused button also after a tap, so the title has the focus.
  await expect(sheet.getByRole('heading', { name: 'Filter designs' })).toBeFocused()
  const behind = () => page.evaluate(() => document.activeElement !== document.body && !document.activeElement!.closest('.design-filter'))
  for (let i = 0; i < 12; i += 1) {
    await page.keyboard.press('Tab')
    expect(await behind(), `Tab ${i + 1}`).toBe(false)
  }
  // A tap on the sheet's words, or on a choice on an iPhone, leaves the focus on nothing.
  await page.evaluate(() => (document.activeElement as HTMLElement).blur())
  await page.keyboard.press('Escape')
  await expect(sheet).toBeHidden()
  await expect(filter).toBeFocused()
})

test('Back from a search returns the focus to the button that opened it', async ({ page }) => {
  await open(page, phone)
  const search = page.getByRole('button', { name: 'Search designs' })
  await tapInPlace(page, search)
  await expect(page.getByRole('searchbox')).toBeFocused()
  await tapInPlace(page, page.getByRole('button', { name: 'Back', exact: true }))
  await expect(search).toBeFocused()
})

test('a search keeps its words and scroll position across Settings and a design', async ({ page }) => {
  await open(page, phone)
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await tapInPlace(page, button('Search designs'))
  await page.keyboard.type('Chat 2')
  const last = button('Chat 29')
  await swipeToTouch(page, page.locator('.mobile-chats:visible'), last)
  const place = await onScreen(last)
  expect(place).toMatchObject(onScreenNow)
  await tapInPlace(page, button('Settings'))
  await tapInPlace(page, button('Designs'))
  expect(await onScreen(last)).toEqual(place)
  await tapInPlace(page, last)
  await expect(page.getByRole('heading', { name: 'Chat 29' })).toBeVisible()
  await tapInPlace(page, button('Designs'))
  await expect(page.getByRole('searchbox')).toHaveValue('Chat 2')
  expect(await onScreen(last)).toEqual(place)
})

test('the message box and Send stay above the keyboard on every Duo screen and on a phone on its side', async ({ page }) => {
  await installKeyboard(page)
  await open(page, duo.closed, { files: [plate] })
  await keyboard(page, 310, 0)
  await expect(page.getByRole('navigation')).toBeHidden()
  await keyboard(page, duo.closed.height, 0)
  await expect(page.getByRole('navigation')).toBeVisible()
  await openChat(page)
  const model = page.getByRole('img', { name: '3D model plate.stl' })
  await expect(model).toBeVisible()
  const canvas = await model.locator('canvas').elementHandle()
  // What the simulator left free over its keyboard, and how far it slid the page, on each screen.
  for (const [size, height, offset] of [[duo.closed, 310, 0], [duo.closedOnSide, 168, 114], [duo.openOnSide, 350, 0], [duo.open, 417, 0], [cutoutOnSide, 110, 0]] as const) {
    await fold(page, size)
    await keyboard(page, height, offset)
    if (!size.tablet || size === duo.open) await expect(model).toBeHidden()
    else expect(await onScreen(model)).toMatchObject(onScreenNow)
    for (const target of [page.getByRole('textbox', { name: 'Ask for a change' }), page.getByRole('button', { name: 'Send reply' })]) {
      const box = (await target.boundingBox())!
      expect(box.y, size.name).toBeGreaterThanOrEqual(offset)
      expect(box.y + box.height, size.name).toBeLessThanOrEqual(offset + height)
    }
  }
  // With the keyboard gone, the page is whole again: the pickers are back, and the box is at its foot.
  await keyboard(page, cutoutOnSide.height, 0)
  await expect(model).toBeVisible()
  expect(await canvas!.evaluate((node) => node.isConnected)).toBe(true)
  expect(await downloads(page)).toHaveLength(1)
  await expect(page.getByRole('button', { name: 'Design menu' })).toBeVisible()
  const box = (await page.getByRole('button', { name: 'Send reply' }).boundingBox())!
  expect(box.y).toBeGreaterThan(cutoutOnSide.height / 2)
})

/** The pairing screen, then the demo's chat list, a chat, and its model, then back to pairing. Shots land in test-results. */
for (const size of [...sizes, cutoutOnSide, desktop]) for (const theme of ['light', 'dark']) {
  test(`${size.name} ${size.width}x${size.height}: ${theme} demo shows its banner on every screen, reaches nothing, and leaves to pairing`, async ({ page }) => {
    const shot = (name: string) => page.screenshot({ path: test.info().outputPath(`${name}.png`) })
    await fold(page, size)
    await page.addInitScript(fakeDevice, { computer: null, chats, entries, models, draft } satisfies Setup)
    const external: string[] = []
    await page.route(/^https?:\/\/(?!127\.0\.0\.1:)/, (route) => {
      external.push(route.request().url())
      return route.abort()
    })
    await page.goto('./')
    const pairing = page.getByRole('heading', { name: /Design a 3D print/ })
    await expect(pairing).toBeVisible()
    await shot('1-pairing')

    const demo = page.getByRole('button', { name: 'Try a demo' })
    await swipeToTouch(page, page.locator('.mobile-pair'), demo)
    expect(await onScreen(demo)).toMatchObject(onScreenNow)
    await tapInPlace(page, demo)
    const banner = page.getByRole('status').filter({ hasText: 'Demo · Resets on exit' })
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const setting = async (name: string) => {
      const panel = page.locator('.mobile-settings')
      await swipeToTouch(page, panel, button(name))
      expect(await panel.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
      await tapInPlace(page, button(name))
    }
    await expect(banner).toBeVisible()
    if (theme === 'dark') {
      await tapInPlace(page, button('Settings'))
      await setting('Appearance')
      const dark = page.getByRole('radio', { name: 'Dark' })
      await swipeToTouch(page, page.locator('.mobile-settings'), dark)
      await tapInPlace(page, dark)
      await tapInPlace(page, button('Designs'))
    }
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    await page.addStyleTag({ content: 'html { font-size: 150% } * { letter-spacing: 0.5px !important }' })
    await expect(page.getByRole('heading', { name: 'Designs', exact: true })).toBeVisible()
    expect(await onScreen(banner)).toMatchObject(onScreenNow)
    // Its first word too, which a sidebar that runs to the top of the screen could cover.
    const firstWord = banner.evaluate((el) => {
      const word = document.createRange()
      word.setStart(el.firstChild!, 0)
      word.setEnd(el.firstChild!, 'Demo'.length)
      const { left, top, width, height } = word.getBoundingClientRect()
      return document.elementFromPoint(left + width / 2, top + height / 2) === el
    })
    expect(await firstWord, 'the banner’s first word is in sight').toBe(true)
    // The banner runs to the screen's sides, or to a cutout, in one color everywhere.
    const look = (at: Locator) => at.evaluate((el) => {
      const safe = document.body.appendChild(document.createElement('div'))
      safe.style.cssText = 'position:fixed;left:env(safe-area-inset-left);right:env(safe-area-inset-right)'
      const [room, mine] = [safe.getBoundingClientRect(), el.getBoundingClientRect()]
      safe.remove()
      return { left: Math.round(mine.left - room.left), right: Math.round(mine.right - room.right), color: getComputedStyle(el).backgroundColor }
    })
    const lists = await look(banner)
    expect(lists).toMatchObject({ left: 0, right: 0 })
    await shot('2-demo-chats')
    await visitLibrary(page)
    await expect(page.getByRole('listitem')).toHaveCount(4)
    await expect(page.getByRole('list').getByRole('button', { name: 'Twist planter' })).toBeVisible()
    expect(await onScreen(banner)).toMatchObject(onScreenNow)
    const pictures = page.getByRole('list').locator('img')
    await expect(pictures).toHaveCount(4)
    await expect.poll(() => pictures.evaluateAll((images) => new Set(images.filter((image) => (image as HTMLImageElement).naturalWidth).map((image) => image.getAttribute('src'))).size)).toBe(4)
    await shot('demo-library')

    await tapInPlace(page, page.getByRole('button', { name: 'Settings', exact: true }))
    await expect(page.getByRole('button', { name: 'Appearance' })).toBeVisible()
    // No Mac is paired in the demo, so nothing there says one is.
    await expect(page.getByText(/Paired Mac|Sample computer|Forget/)).toHaveCount(0)
    expect(await onScreen(banner.getByRole('button', { name: 'Leave demo' }))).toMatchObject(onScreenNow)
    await shot('demo-settings')
    await setting('Privacy')
    await expect(page.getByText('Nothing leaves the demo')).toBeVisible()
    await expect(page.getByRole('switch')).toHaveCount(0)
    await shot('demo-privacy')
    await setting('Back')
    await setting('Demo guide')
    await expect(page.getByText('Try a sample design')).toBeVisible()
    await shot('demo-guide')
    await setting('Open sample designs')
    await tapInPlace(page, button('Settings'))
    await setting('Reset sample designs')
    await expect(page.getByText('Sample designs reset.')).toBeVisible()
    await openRow(page, 'Twist planter')
    await expect(page.getByRole('heading', { name: 'Twist planter' })).toBeVisible()
    await expect(page.getByText('Connected', { exact: true })).toHaveCount(0)
    await expect(page.getByText(/drain hole/)).toBeVisible()
    expect(await onScreen(banner)).toMatchObject(onScreenNow)
    expect(await onScreen(button('Send reply'))).toMatchObject(onScreenNow)
    await expect(page.getByRole('img', { name: '3D model planter.3mf' })).toBeVisible()
    await shot('3-demo-chat-and-model')
    await tapInPlace(page, button('View files'))
    const files = page.getByRole('dialog', { name: 'Files' })
    await expect(files.getByRole('button', { name: 'planter.3mf' })).toBeVisible()
    expect(await onScreen(files.getByRole('button', { name: 'Leave demo' }))).toMatchObject(onScreenNow)
    expect((await look(files.locator('.mobile-demo'))).color).toBe(lists.color)
    await shot('demo-files')
    await tapInPlace(page, files.getByRole('button', { name: 'Back' }))
    const messages = page.getByTestId('messages')
    await expect(messages.getByText('Materialize 3D', { exact: true })).toHaveCount(1)
    await expect(messages).not.toContainText('planter.py')
    const steps = messages.getByRole('button', { name: 'See the steps' })
    await swipeToTouch(page, messages, steps)
    await tapInPlace(page, steps)
    const dialog = page.getByRole('dialog', { name: 'Steps' })
    await expect(dialog.getByText('Worked on the model')).toBeVisible()
    await expect(dialog.getByText('Built and checked')).toBeVisible()
    await expect(dialog.getByText('Made the print file')).toBeVisible()
    expect(await onScreen(dialog.getByRole('button', { name: 'Leave demo' }))).toMatchObject(onScreenNow)
    await page.keyboard.press('Escape')
    await expect(steps).toBeFocused()
    const message = page.getByRole('textbox', { name: 'Ask for a change' })
    await message.fill('Make it thicker')
    await tapInPlace(page, button('Send reply'))
    await expect(messages.getByText(/no agent ran/)).toBeVisible()
    await shot('demo-reply')
    await tapInPlace(page, banner.getByRole('button', { name: 'Leave demo' }))
    await expect(pairing).toBeVisible()
    await shot('5-back-to-pairing')
    // Only the launch's read of the pairing reached Rust, and the page fetched nothing but the model the demo holds.
    const calls = await page.evaluate(() => (window as unknown as { m3dCalls: string[] }).m3dCalls)
    expect(calls[0]).toBe('paired_computer')
    expect(calls.slice(1).map((call) => call.split(';')[0])).toEqual(['data:model/stl', 'data:model/3mf', 'data:model/stl'])
    expect(external).toEqual([])
  })
}

for (const size of [...sizes, cutoutOnSide, desktop]) {
  test(`${size.name} ${size.width}x${size.height}: the demo opens its print file part by part, with the way out beside Close`, async ({ page }) => {
    const shot = (name: string) => page.screenshot({ path: test.info().outputPath(`${name}.png`) })
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const files = page.getByRole('dialog', { name: 'Files' })
    await fold(page, size)
    await page.addInitScript(fakeDevice, { computer: null, chats, entries, models, draft } satisfies Setup)
    await page.goto('./')
    await swipeToTouch(page, page.locator('.mobile-pair'), button('Try a demo'))
    await tapInPlace(page, button('Try a demo'))
    await openRow(page, 'Twist planter')
    await expect(page.getByRole('img', { name: '3D model planter.3mf' })).toBeVisible()
    await tapInPlace(page, button('View files'))
    const printFile = files.getByRole('button', { name: 'planter.3mf' })
    await swipeToTouch(page, files.getByRole('region'), printFile)
    await tapInPlace(page, printFile)
    await expect(closeModel(page)).toBeVisible()
    await expect(page.getByText('120 wide × 120 deep × 92 high, in mm')).toBeVisible()
    await expect(page.locator('canvas')).toHaveCount(1)
    await expect(button('What should change?')).toBeVisible()
    expect(await onScreen(button('planter.3mf'))).toMatchObject(onScreenNow)
    expect(await onScreen(button('Leave demo'))).toMatchObject(onScreenNow)
    const words = (await page.locator('.mobile-model-pane .mobile-demo').boundingBox())!
    const close = (await closeModel(page).boundingBox())!
    expect(close.x + close.width, 'Close stands beside the banner, not on its words').toBeLessThanOrEqual(words.x)
    if (size === duo.openOnSide) expect(words.x + words.width, 'the banner ends before the hinge').toBeLessThanOrEqual(size.width / 2)
    await shot('4-demo-model')
    const tools = page.getByRole('region', { name: 'Model tools' })
    await swipeToTouch(page, tools, button('Saucer'))
    await tapInPlace(page, button('Saucer'))
    await expect(page.getByText('Saucer: 120 wide × 120 deep × 14 high, in mm')).toBeVisible()
    await swipeToTouch(page, tools, button('Planter'))
    await tapInPlace(page, button('Planter'))
    await expect(page.getByText('Planter: 120 wide × 120 deep × 88 high, in mm')).toBeVisible()
    await swipeToTouch(page, tools, button('What should change?'))
    await tapInPlace(page, button('What should change?'))
    const message = page.getByRole('textbox', { name: 'Ask for a change' })
    await expect(message).toBeFocused()
  })
}

test('large type in dark mode keeps the design, standing and destinations within the phone', async ({ page }) => {
  const clip = { ...chats[0], title: 'Desk cable clip '.repeat(8).trim(), status: { ...chats[0].status, printFiles: 2 } }
  await open(page, sizes[0], { chats: [clip, ...chats.slice(1)], files: [plate], draft: noPhoto })
  await tapInPlace(page, page.getByRole('button', { name: 'Settings', exact: true }))
  await tapInPlace(page, page.getByRole('button', { name: 'Appearance' }))
  await tapInPlace(page, page.getByRole('radio', { name: 'Dark' }))
  await page.addStyleTag({ content: 'html { font-size: 150% }' })
  const designs = page.getByRole('button', { name: 'Designs', exact: true })
  await expect(designs).toBeVisible()
  await tapInPlace(page, designs)
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(0, 0, 0)')
  const list = page.locator('.mobile-chats:visible')
  const row = list.getByRole('button', { name: clip.title })
  await swipeToTouch(page, list, row)
  await expect(row.getByRole('img', { name: clip.title })).toBeVisible()
  expect(await onScreen(row.getByText('Ready to print · 2 print files'))).toMatchObject(onScreenNow)
  expect(await list.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  for (const tab of await page.getByRole('navigation').getByRole('button').all()) {
    expect(await onScreen(tab)).toMatchObject(onScreenNow)
  }
  await page.screenshot({ path: test.info().outputPath('large-dark.png') })
  await tapInPlace(page, row)
  await expect(page.getByRole('heading', { name: clip.title })).toHaveCSS('text-overflow', 'ellipsis')
  await expect(page.locator('.mobile-chat').getByText('Ready to print', { exact: true })).toBeVisible()
  await expect(page.getByRole('img', { name: '3D model plate.stl' })).toBeVisible()
  expect(await onScreen(viewModel(page))).toMatchObject(onScreenNow)
  await page.screenshot({ path: test.info().outputPath('large-dark-design.png') })
  await tapInPlace(page, designs)
  await visitLibrary(page)
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(0, 0, 0)')
  for (const name of ['All models', 'Print files', 'Printed']) {
    const label = page.getByText(name, { exact: true })
    expect(await onScreen(label)).toMatchObject(onScreenNow)
    expect(await label.evaluate((el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight)).toBe(true)
  }
  expect(await page.getByRole('region', { name: 'Library' }).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await page.screenshot({ path: test.info().outputPath('large-dark-library.png') })
})

test('the iPad sidebar waits for the usage answer and opens recent designs from Settings', async ({ page }) => {
  await page.setViewportSize({ width: 744, height: 600 })
  await page.addInitScript(fakeDevice, { computer, chats, entries, models, draft } satisfies Setup)
  await page.goto('./')
  const ask = page.getByRole('dialog')
  await expect(ask).toBeVisible()
  const nav = page.locator('nav')
  await expect(nav).toBeVisible()
  expect(await nav.evaluate((el) => el.closest('[inert]') !== null)).toBe(true)
  await ask.getByRole('button', { name: "Don't share" }).tap()
  await expect(page.getByRole('heading', { name: 'Designs', exact: true })).toBeFocused()
  await tapInPlace(page, nav.getByRole('button', { name: 'Settings' }))
  const recent = nav.getByRole('button', { name: /Chat 4/ })
  expect(await onScreen(recent)).toMatchObject(onScreenNow)
  await tapInPlace(page, recent)
  await expect(page.getByRole('heading', { name: 'Chat 4', exact: true })).toBeVisible()
  await expect(nav).toBeHidden()
})

test.describe('usage data', () => {
  test.use({ userAgent: devices['iPhone 15'].userAgent })
  test.beforeEach(({ page }) => asTheApp(page))

  /**
   * Usage data in the production build with the real posthog-js. With no answer and after Don't share, the page reaches
   * the PostHog host not once, across the demo, the first pairing, the ask, and a launch after it.
   */
  test('no request reaches PostHog before Share, through the demo, the first pairing, and Don\'t share', async ({ page, posthog }) => {
    const shot = (name: string) => page.screenshot({ path: test.info().outputPath(`${name}.png`) })
    await page.setViewportSize(phone)
    await page.addInitScript(fakeDevice, { computer: null, pairs: computer, chats, entries, models, draft } satisfies Setup)
    await page.goto('./')
    await page.getByRole('button', { name: 'Try a demo' }).tap()
    await page.getByRole('button', { name: 'Twist planter', exact: true }).tap()
    await expect(page.getByText(/drain hole/)).toBeVisible()
    await page.getByRole('button', { name: 'Leave demo' }).tap()

    await page.getByRole('button', { name: 'Pair your Mac' }).tap()
    await page.getByRole('button', { name: 'Scan pairing code' }).tap()
    await expect(page.getByRole('heading', { name: 'Designs', exact: true })).toBeVisible()
    const ask = page.getByRole('dialog', { name: 'Help improve Materialize 3D?' })
    await expect(ask).toBeVisible()
    for (const name of ["Don't share", 'Share', 'Privacy page']) expect(await onScreen(ask.getByRole('button', { name, exact: true })), name).toMatchObject(onScreenNow)
    expect(await page.locator('nav').evaluate((el) => el.closest('[inert]') !== null)).toBe(true)
    // Focus starts in the sheet, and Tab never reaches a control behind it.
    await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('role'))).toBe('dialog')
    for (let press = 0; press < 5; press += 1) {
      await page.keyboard.press('Tab')
      expect(await page.evaluate(() => document.activeElement === document.body || document.activeElement?.closest('[role="dialog"]') !== null), `Tab ${press + 1}`).toBe(true)
    }
    await shot('1-usage-ask')

    await ask.getByRole('button', { name: "Don't share", exact: true }).tap()
    await expect(ask).toBeHidden()
    // Focus goes back to the chat list, not to the page behind it.
    await expect(page.getByRole('heading', { name: 'Designs', exact: true })).toBeFocused()
    await page.getByRole('button', { name: 'Settings', exact: true }).tap()
    await tapInPlace(page, page.getByRole('button', { name: 'Privacy' }))
    await expect(page.getByRole('switch', { name: 'Share usage data' })).not.toBeChecked()
    expect(await onScreen(page.getByRole('button', { name: 'Read privacy policy', exact: true }))).toMatchObject(onScreenNow)
    await shot('2-settings-off')
    await tapInPlace(page, page.getByRole('button', { name: 'Read privacy policy' }))
    // It is below the policy, so this scrolls to it first.
    await page.getByRole('button', { name: 'Open the policy online' }).tap()
    await expect.poll(() => page.evaluate(() => (window as unknown as { m3dCalls: string[] }).m3dCalls)).toContain('https://materialize-3d.pages.dev/privacy')
    await page.getByRole('button', { name: 'Designs', exact: true }).tap()
    await openChat(page)
    // A launch after Don't share keeps the answer.
    await page.reload()
    await expect(page.getByRole('heading', { name: 'Designs', exact: true })).toBeVisible()
    await expect(ask).toBeHidden()
    await settle(page)
    expect(posthog.requests).toBe(0)
  })

  /**
   * After Share, each event carries only the allowed fields. Off stops every new event, and Share again sends under a
   * new random id.
   */
  test('Share sends only the allowed fields, and Off stops new events and changes the id', async ({ page, posthog }) => {
    await page.setViewportSize(phone)
    await page.addInitScript(fakeDevice, { computer, chats, entries, models, draft } satisfies Setup)
    await page.goto('./')
    const ask = page.getByRole('dialog', { name: 'Help improve Materialize 3D?' })
    await ask.getByRole('button', { name: 'Share', exact: true }).tap()
    await expect(ask).toBeHidden()
    await expect(page.getByRole('heading', { name: 'Designs', exact: true })).toBeFocused()
    await tapInPlace(page, page.getByRole('button', { name: 'Search designs' }))
    await page.keyboard.type('private query')
    await expect(page.getByText('No matches')).toBeVisible()
    await tapInPlace(page, page.getByRole('button', { name: 'Back' }))
    await tapInPlace(page, page.getByRole('button', { name: 'Filter designs' }))
    await tapInPlace(page, page.getByRole('radio', { name: 'No model yet' }))
    await tapInPlace(page, page.getByRole('button', { name: 'Show results' }))
    await expect(page.getByText('40 designs')).toBeVisible()
    await page.getByRole('button', { name: 'Settings', exact: true }).tap()
    await tapInPlace(page, page.getByRole('button', { name: 'Privacy' }))
    const share = page.getByRole('switch', { name: 'Share usage data' })
    await expect(share).toBeChecked()
    await visitLibrary(page)
    await tapInPlace(page, page.getByRole('radio', { name: 'Printed' }))
    await settle(page)
    expect(posthog.events.map(({ properties }) => properties.screen)).toEqual(['settings'])
    await page.getByRole('button', { name: 'Designs', exact: true }).tap()
    await openChat(page)
    await page.reload()
    await expect(page.getByRole('heading', { name: 'Designs', exact: true })).toBeVisible()
    await expect.poll(() => posthog.events.map(({ event, properties }) => [event, properties.screen])).toEqual([
      ['screen_viewed', 'settings'],
      ['screen_viewed', 'chats'],
      ['screen_viewed', 'chat'],
      ['app_opened', undefined],
      ['screen_viewed', 'chats'],
    ])
    expectOnlyAllowed(posthog, 'ios')
    const ids = new Set(posthog.events.map(({ properties }) => properties.distinct_id))
    expect(ids.size).toBe(1)

    await page.getByRole('button', { name: 'Settings', exact: true }).tap()
    await tapInPlace(page, page.getByRole('button', { name: 'Privacy' }))
    await share.uncheck()
    await expect(share).not.toBeChecked()
    await settle(page)
    const atOff = posthog.requests
    await page.getByRole('button', { name: 'Designs', exact: true }).tap()
    await openChat(page)
    await page.reload()
    await expect(page.getByRole('heading', { name: 'Designs', exact: true })).toBeVisible()
    await expect(ask).toBeHidden()
    await settle(page)
    expect(posthog.requests).toBe(atOff)

    await page.getByRole('button', { name: 'Settings', exact: true }).tap()
    await tapInPlace(page, page.getByRole('button', { name: 'Privacy' }))
    await share.check()
    await page.getByRole('button', { name: 'Designs', exact: true }).tap()
    await expect.poll(() => posthog.requests).toBe(atOff + 1)
    const after = posthog.events[posthog.events.length - 1]
    expect(after.properties.screen).toBe('chats')
    expect(ids.has(after.properties.distinct_id)).toBe(false)
  })

  /** Storage that refuses to remove the saved answer still lets Don't share close the sheet and turn sending off. */
  test('Don\'t share closes the sheet and sends nothing when storage refuses the removal', async ({ page, posthog }) => {
    await page.setViewportSize(phone)
    await page.addInitScript(() => {
      Storage.prototype.removeItem = () => {
        throw new DOMException('The operation is insecure.', 'SecurityError')
      }
    })
    await page.addInitScript(fakeDevice, { computer, chats, entries, models, draft } satisfies Setup)
    await page.goto('./')
    const ask = page.getByRole('dialog', { name: 'Help improve Materialize 3D?' })
    await ask.getByRole('button', { name: "Don't share", exact: true }).tap()
    await expect(ask).toBeHidden()
    await openChat(page)
    await settle(page)
    expect(posthog.requests).toBe(0)
  })

  /** posthog-js retries a failed request for minutes. An event that failed before Off is never sent again after it. */
  test('an event that failed before Off is not sent again after it', async ({ page, posthog }) => {
    await page.setViewportSize(phone)
    await page.addInitScript(() => localStorage.setItem('m3d.analytics.consent', '1'))
    await page.addInitScript(fakeDevice, { computer, chats, entries, models, draft } satisfies Setup)
    await page.goto('./')
    await expect.poll(() => posthog.requests).toBe(2)
    posthog.status = 503
    await page.getByRole('button', { name: 'Settings', exact: true }).tap()
    await tapInPlace(page, page.getByRole('button', { name: 'Privacy' }))
    await expect.poll(() => posthog.requests).toBe(3)
    await page.getByRole('switch', { name: 'Share usage data' }).uncheck()
    // The SDK's first retry comes 3 to 6 seconds after a failure.
    await page.waitForTimeout(10_000)
    expect(posthog.requests).toBe(3)
  })

  /**
   * A full storage quota at launch makes posthog-js keep the answer in memory. A Share saved before must not come back
   * after Don't share, once the space is free again.
   */
  test('Don\'t share on a launch with full storage holds after space frees, and drops the old id', async ({ page, posthog }) => {
    await page.setViewportSize(phone)
    // The first launch only: Share and an id are saved, then the rest of the quota fills.
    await page.addInitScript(() => {
      if (sessionStorage.getItem('m3d.test.filled') !== null) return
      sessionStorage.setItem('m3d.test.filled', '1')
      localStorage.setItem('m3d.analytics.consent', '1')
      const saved = JSON.stringify({ distinct_id: 'old-device-id', $device_id: 'old-device-id' })
      for (const key of ['ph_m3d.analytics', 'ph_phc_layout_check_posthog']) localStorage.setItem(key, saved)
      for (let size = 1 << 20, i = 0; size >= 1; size >>= 1) {
        try {
          for (;;) localStorage.setItem(`m3d.test.fill.${i++}`, 'x'.repeat(size))
        } catch {
          // Full at this size. A smaller piece may still fit.
        }
      }
    })
    await page.addInitScript(fakeDevice, { computer, chats, entries, models, draft } satisfies Setup)
    await page.goto('./')
    const ask = page.getByRole('dialog', { name: 'Help improve Materialize 3D?' })
    await expect(ask).toBeVisible()
    await page.evaluate(() => {
      for (const key of Object.keys(localStorage)) if (key.startsWith('m3d.test.fill.')) localStorage.removeItem(key)
    })
    await ask.getByRole('button', { name: "Don't share", exact: true }).tap()
    await expect(ask).toBeHidden()
    await page.reload()
    await expect(page.getByRole('heading', { name: 'Designs', exact: true })).toBeVisible()
    await settle(page)
    expect(posthog.requests).toBe(0)

    // The answer did not stay, so the app asks again. Share sends under a new id.
    await ask.getByRole('button', { name: 'Share', exact: true }).tap()
    await page.getByRole('button', { name: 'Settings', exact: true }).tap()
    await tapInPlace(page, page.getByRole('button', { name: 'Privacy' }))
    await expect.poll(() => posthog.events.length).toBeGreaterThan(0)
    expect(posthog.events.map(({ properties }) => properties.distinct_id)).not.toContain('old-device-id')
  })
})

for (const size of [...sizes, cutoutOnSide, desktop]) {
  test(`${size.name}: one download and one canvas from preview to full screen and back`, async ({ page }) => {
    await open(page, size, { chats: made, files: [plate], draft: noPhoto })
    await openChat(page)
    const model = page.getByRole('img', { name: '3D model plate.stl' })
    await expect(model).toBeVisible()
    await page.screenshot({ path: test.info().outputPath('design.png') })
    const canvas = model.locator('canvas')
    const original = await canvas.elementHandle()
    const preview = (await canvas.boundingBox())!
    const chat = (await page.getByTestId('messages').boundingBox())!
    if (size.width > size.height) expect(preview.x + preview.width).toBeLessThanOrEqual(chat.x)
    else expect(preview.y + preview.height).toBeLessThanOrEqual(chat.y)
    expect(await onScreen(model)).toMatchObject(onScreenNow)
    await expect(page.getByText('Model made · no print file yet', { exact: true }).filter({ visible: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Reset view' })).toHaveCount(0)
    const view = viewModel(page)
    const check = async (button: Locator) => {
      expect(await onScreen(button)).toMatchObject(onScreenNow)
      const box = (await button.boundingBox())!
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44)
      if (size === duo.openOnSide) expect(box.x < size.width / 2 && box.x + box.width > size.width / 2).toBe(false)
    }
    await check(view)
    await tapInPlace(page, view)
    const dialog = page.getByRole('dialog')
    const close = closeModel(page)
    await expect(close).toBeFocused()
    await check(close)
    expect(await dialog.getByRole('button', { name: 'plate.stl' }).count()).toBe(0)
    await expect(dialog.getByRole('heading', { name: chats[0].title })).toBeVisible()
    await expect(dialog.getByText('40 wide × 25 deep × 0.0 high, in mm')).toBeVisible()
    await expect(dialog.getByText('Drag to turn. Pinch to zoom. Each square is 5 mm.')).toBeVisible()
    await expect(dialog.getByRole('group', { name: 'Parts' })).toHaveCount(0)
    await check(dialog.getByRole('button', { name: 'Share the model' }))
    const sizeLine = dialog.getByText('40 wide × 25 deep × 0.0 high, in mm')
    expect(await sizeLine.evaluate((el) => {
      const range = document.createRange()
      range.selectNodeContents(el)
      return [...range.getClientRects()].every((box) => document.elementFromPoint(box.right - 1, box.top + box.height / 2) === el)
    }), 'the end of each line is clear of the share button').toBe(true)
    const reset = dialog.getByRole('button', { name: 'Reset view' })
    await check(reset)
    const frame = (await model.boundingBox())!
    await expect.poll(async () => (await canvas.boundingBox())!.width).toBe(Math.round(frame.width))
    expect(Math.min(frame.width, frame.height)).toBeGreaterThan(150)
    if (size.width > size.height && !size.tablet) {
      expect(frame.height).toBeGreaterThanOrEqual(size.height - 1)
      expect(frame.x + frame.width).toBeLessThanOrEqual((await reset.boundingBox())!.x)
    }
    await page.screenshot({ path: test.info().outputPath('viewer.png') })
    expect(await outOfReach(page, size)).toEqual([])
    await tapInPlace(page, reset)
    await page.keyboard.press('Escape')
    await expect(view).toBeFocused()
    await expect.poll(() => canvas.boundingBox()).toEqual(preview)
    expect(await canvas.evaluate((node, first) => node === first, original)).toBe(true)
    expect(await downloads(page)).toHaveLength(1)
  })
}

for (const size of [phone, sizes[3]]) {
  test(`${size.name}: a large model waits for consent even in full screen`, async ({ page }) => {
    const large = { ...plate, size: plate.size + 1 }
    const limit = { ...plate, rel: 'base.stl', size: 64 * 1024 * 1024 }
    await open(page, size, { files: [large, limit, ...files], draft: noPhoto })
    await openChat(page)
    const load = page.getByRole('button', { name: 'Load the model' })
    await expect(load).toBeVisible()
    const panel = page.locator('.mobile-model-pane')
    await expect(panel).toContainText('plate.stl')
    await expect(panel).toContainText('10.1 MB')
    expect(await downloads(page)).toEqual([])
    await tapInPlace(page, viewModel(page))
    await expect(closeModel(page)).toBeFocused()
    expect(await downloads(page)).toEqual([])
    await tapInPlace(page, load)
    await expect(page.getByRole('img', { name: '3D model plate.stl' })).toBeVisible()
    await expect(closeModel(page), 'the button is gone, so Close takes the focus').toBeFocused()
    await tapInPlace(page, closeModel(page))
    await expect(load).toHaveCount(0)
    await tapInPlace(page, viewModel(page))
    await tapInPlace(page, page.getByRole('button', { name: 'base.stl' }))
    await expect(load).toBeVisible()
    await expect(panel).toContainText('64 MB')
    expect(await downloads(page)).toHaveLength(1)
    await tapInPlace(page, load)
    await expect(page.getByRole('img', { name: '3D model base.stl' })).toBeVisible()
    expect(await downloads(page)).toHaveLength(2)
  })
}

test('the design keeps its standing alongside the offline draft status, with a small empty panel', async ({ page }) => {
  const chat = { ...made[4], title: 'Wall bracket '.repeat(12).trim() }
  await open(page, phone, { chats: [chat] })
  await openRow(page, chat.title)
  const title = page.getByRole('heading', { name: chat.title })
  await expect(title).toHaveCSS('text-overflow', 'ellipsis')
  await expect(title).toHaveCSS('white-space', 'nowrap')
  const design = page.locator('.mobile-chat')
  await expect(design.locator('.design-standing').getByText('Working', { exact: true })).toBeVisible()
  await expect(design.getByText('Connected', { exact: true })).toHaveCount(0)
  await expect(design.getByText('No model in this chat yet.')).toBeVisible()
  expect((await design.locator('.mobile-model-pane').boundingBox())!.height).toBeLessThan(120)
  await page.evaluate(() => (window as unknown as { m3dOffline(): void }).m3dOffline())
  await expect(design.getByText('Reply saved on this iPhone')).toBeVisible()
  expect(await onScreen(design.getByText('Was working when last seen'))).toMatchObject(onScreenNow)
  expect(await onScreen(page.getByRole('button', { name: 'Send reply' }))).toMatchObject(onScreenNow)
})

test('the preview retries a failed model without leaving the transcript', async ({ page }) => {
  await open(page, phone, { files: [plate], modelFailsOnce: true })
  await openChat(page)
  await expect(page.getByText('Could not show this model. The file changed.')).toBeVisible()
  const retry = page.getByRole('button', { name: 'Try again' })
  expect(await onScreen(retry)).toMatchObject(onScreenNow)
  await tapInPlace(page, retry)
  await expect(page.getByRole('img', { name: '3D model plate.stl' })).toBeVisible()
  expect(await downloads(page)).toHaveLength(2)
  expect(await onScreen(page.getByTestId('messages').locator('.msg-agent').last())).toMatchObject(onScreenNow)
})

for (const size of [...sizes, cutoutOnSide]) {
  test(`${size.name}: in full screen, a failed file read leaves room for what the model's place says`, async ({ page }) => {
    const cases: [Partial<Setup>, string, string][] = [
      [{ files: [plate], modelFailsOnce: true }, 'Could not show this model. The file changed.', 'Try again'],
      [{ files: [{ ...plate, size: plate.size + 1 }] }, 'plate.stl · 10.1 MB', 'Load the model'],
      [{ files: [{ ...plate, size: 100 * 1024 * 1024 }] }, 'plate.stl is too large to show on this device', 'Try again'],
    ]
    for (const [more, words, action] of cases) {
      await page.goto('about:blank')
      await open(page, size, { ...more, draft: noPhoto })
      await openChat(page)
      await tapInPlace(page, viewModel(page))
      const viewer = page.locator('.mobile-viewer')
      await expect(viewer.getByText(words)).toBeVisible()
      await expect(viewer.getByRole('button', { name: /Reset view|Zoom|Ask for a change|What should change/ })).toHaveCount(0)
      await expect(viewer.getByText(/high, in mm/)).toHaveCount(0)
      // The computer's next answer makes the app read the files again, and that read fails.
      await page.evaluate((project) => {
        const fake = window as unknown as { m3dFailFiles(): void; m3dReply(project: string, text: string): void }
        fake.m3dFailFiles()
        fake.m3dReply(project, 'The bracket is thicker.')
      }, chats[0].id)
      const failed = page.getByText('The model files did not load.')
      await expect(failed).toBeVisible()
      if (action === 'Try again') {
        const sheet = page.getByRole('dialog', { name: 'Model preview' })
        const recover = sheet.getByRole('button', { name: more.modelFailsOnce ? 'Reload files' : 'Choose another file' })
        await swipeToTouch(page, sheet.getByRole('region'), recover)
        await tapInPlace(page, recover)
        const list = page.getByRole('dialog', { name: 'Files' })
        await expect(list.getByRole('alert')).toContainText('The model files did not load.')
        const reload = list.getByRole('button', { name: 'Reload files' })
        await swipeToTouch(page, list.getByRole('region'), reload)
        expect(await onScreen(reload)).toMatchObject(onScreenNow)
        continue
      }
      for (const target of [failed.getByRole('button', { name: 'Try again' }), viewer.getByText(words), viewer.getByRole('button', { name: action })]) {
        expect(await onScreen(target), words).toMatchObject(onScreenNow)
      }
      const cut = await viewer.locator('.mobile-model-note, .preview-note').evaluate((el) => el.scrollHeight - el.clientHeight)
      expect(cut, `${words} fits with no scroll`).toBe(0)
      expect(await outOfReach(page, size), words).toEqual([])
    }
  })
}

for (const [what, list] of [['a design with a model', made], ['a design with only a photo or a stale status', chats]] as const) {
  test(`${what} never says it has no model while its files are not known`, async ({ page }) => {
    await open(page, phone, { chats: list, filesWait: true })
    await openChat(page)
    await expect(page.getByText('Loading the model files', { exact: true })).toBeVisible()
    await expect(page.getByText('No model in this chat yet.')).toHaveCount(0)
    await page.evaluate(() => (window as unknown as { m3dOffline(): void }).m3dOffline())
    await expect(page.getByText('Model files show when your computer is back.')).toBeVisible()
  })
}

const building = {
  chats: [{ ...chats[0], status: { ...chats[0].status, running: true } }],
  files: [plate], work: 'first', stop: true,
  entries: [
    { id: 1, kind: 'user', text: 'Make it thicker.', images: [], files: [] },
    { id: 2, kind: 'assistant', model: lead, text: '', calls: [{ id: '2', name: 'write', args: { path: 'part.py' } }] },
  ],
} satisfies Partial<Setup>

for (const size of [sizes[0], sizes[2], { ...phone, safe: { top: 44, bottom: 34, left: 0, right: 0 } }]) {
  test(`Follow a design: ${size.width} keeps activity and elapsed time in view with a draft photo`, async ({ page }) => {
    const turn: ChatView['turn'] = { requestId: 'r1', model: lead, thinking: 'high', tools: [], instructions: '', app: '0.3.2', startedMs: Date.now() - 190_000 }
    await open(page, size, { ...building, draft, turn })
    await openChat(page)
    const remove = page.getByRole('button', { name: 'Remove photo' })
    const messages = page.getByTestId('messages')
    const heading = page.getByRole('heading', { name: 'Working on the model' })
    await expect(remove).toBeVisible()
    await page.evaluate(() => document.fonts.ready)
    await page.screenshot({ path: test.info().outputPath('follow-photo.png') })
    for (const target of [heading, messages.getByText(/s so far\./), remove, page.getByRole('button', { name: 'See the steps so far' })]) {
      await expect(target).toBeInViewport({ ratio: 1 })
      expect(await onScreen(target)).toMatchObject(onScreenNow)
    }
    await tapInPlace(page, remove)
    await expect(remove).toHaveCount(0)
    await expect(heading).toBeInViewport({ ratio: 1 })
    await swipeToTouch(page, messages, messages.getByText('Make it thicker.'))
    expect(await onScreen(messages.getByText('Make it thicker.'))).toMatchObject(onScreenNow)
  })
}

test('Follow a design: Stop stays available while the Mac confirms delivery', async ({ page }) => {
  await open(page, sizes[0], { ...building, holdDelivery: true, draft: { ...noPhoto, text: 'Make it thicker.', sent: { rev: 1 } } })
  await openChat(page)
  await expect(page.getByRole('button', { name: 'Checking delivery' })).toBeDisabled()
  const stop = page.getByRole('button', { name: 'Stop building' })
  await expect(stop).toBeInViewport({ ratio: 1 })
  await tapInPlace(page, stop)
  await expect(stop).toBeDisabled()
  await page.evaluate(() => (window as unknown as { confirmDelivery(): void }).confirmDelivery())
  await expect(page.getByRole('textbox')).toBeVisible()
  await expect(stop).toBeDisabled()
})

test('Follow a design: a Stop refusal stays clear of delivery controls in landscape', async ({ page }) => {
  await open(page, sizes[2], { ...building, holdDelivery: true, draft: { ...noPhoto, text: 'Make it thicker.', sent: { rev: 1 } } })
  await openChat(page)
  const checking = page.getByRole('button', { name: 'Checking delivery' })
  const stop = page.getByRole('button', { name: 'Stop building' })
  await expect(checking).toBeDisabled()
  await expect(stop).toBeEnabled()
  await tapInPlace(page, stop)
  await page.waitForFunction(() => 'refuseStop' in window)
  await page.evaluate(() => (window as unknown as { refuseStop(): void }).refuseStop())
  const refusal = page.getByRole('alert')
  await expect(refusal).toHaveText('This work is no longer running.')
  const delivery = page.getByRole('status').filter({ has: checking })
  expect((await onScreen(delivery)).bottom).toBeLessThanOrEqual((await onScreen(refusal)).top)
  await swipeToTouch(page, delivery, checking)
  await expect(checking).toBeInViewport({ ratio: 1 })
  await expect(refusal).toBeInViewport({ ratio: 1 })
  expect((await onScreen(checking)).bottom).toBeLessThanOrEqual((await onScreen(refusal)).top)
  expect(await onScreen(stop)).toMatchObject(onScreenNow)
})

for (const stop of [true, false]) {
  test(`Follow a design: keep drafts and target only the current work, stop support ${stop}`, async ({ page }) => {
    const chat = { ...chats[0], status: { ...chats[0].status, running: true } }
    await installKeyboard(page)
    await open(page, sizes[0], { chats: [chat], draft: noPhoto, files: [plate], work: 'first', stop, entries: [
      { id: 1, kind: 'user', text: 'Make it thicker.', images: [], files: [] },
      { id: 2, kind: 'assistant', model: lead, text: '', calls: [{ id: '2', name: 'write', args: { path: 'part.py' } }] },
    ] })
    await openChat(page)
    await expect(page.getByRole('heading', { name: 'Working on the model' })).toBeVisible()
    const draft = page.getByRole('textbox', { name: 'Add something while it builds' })
    await draft.fill('Keep the original height.')
    const button = page.getByRole('button', { name: 'Stop building' })
    await fold(page, cutoutOnSide)
    await keyboard(page, 110, 0)
    for (const target of [draft, page.getByRole('button', { name: 'Add photo' }), ...(stop ? [button] : [])]) {
      await expect(target).toBeVisible()
      const box = (await target.boundingBox())!
      expect(box.y).toBeGreaterThanOrEqual(0)
      expect(box.y + box.height).toBeLessThanOrEqual(110)
    }
    await keyboard(page, cutoutOnSide.height, 0)
    await fold(page, sizes[0])
    // The simulated visual viewport keeps its landscape height across a turn.
    await keyboard(page, sizes[0].height, 0)
    expect(await page.evaluate(() => document.documentElement.hasAttribute('data-keyboard'))).toBe(false)
    if (stop) {
      type Device = { stoppedWork: string; refuseStop(): void; m3dNextWork(project: string, work: string): void }
      expect(await onScreen(button)).toMatchObject(onScreenNow)
      await tapInPlace(page, button)
      await expect.poll(() => page.evaluate(() => (window as unknown as Device).stoppedWork)).toBe('first')
      await expect(button).toBeDisabled()
      await page.evaluate(id => (window as unknown as Device).m3dNextWork(id, 'second'), chat.id)
      await expect(button).toBeEnabled()
      await page.evaluate(() => (window as unknown as Device).refuseStop())
      await expect(page.getByText('This work is no longer running.')).toHaveCount(0)
      await tapInPlace(page, button)
      await expect.poll(() => page.evaluate(() => (window as unknown as Device).stoppedWork)).toBe('second')
      await page.evaluate(() => (window as unknown as Device).refuseStop())
      await expect(page.getByRole('alert')).toContainText('This work is no longer running.')
      await expect(button).toBeEnabled()
    } else {
      await expect(button).toHaveCount(0)
    }
    await expect(draft).toHaveValue('Keep the original height.')
    await page.evaluate(() => (window as unknown as { m3dOffline(): void }).m3dOffline())
    await expect(page.getByRole('textbox', { name: 'Ask for a change' })).toHaveValue('Keep the original height.')
    await expect(button).toHaveCount(0)
  })
}

test('small phone: changing the live status keeps Details still at the top of Steps', async ({ page }) => {
  const chat = { ...chats[0], status: { ...chats[0].status, running: true } }
  const step = (id: number, name: string): ChatEntry => ({
    id, kind: 'assistant', model: lead, text: '', calls: [{ id: String(id), name, args: { path: 'part.py' } }],
  })
  await open(page, sizes[0], { chats: [chat], draft: noPhoto, entries: [
    { id: 1, kind: 'user', text: 'Make it thicker.', images: [], files: [] }, step(2, 'write'),
  ] })
  await page.addStyleTag({ content: 'html { font-size: 150% }' })
  await openChat(page)
  await page.getByRole('button', { name: 'See the steps so far' }).tap()
  const dialog = page.getByRole('dialog', { name: 'Steps so far' })
  const details = dialog.getByText('Details', { exact: true }).first()
  await details.tap()
  await expect(dialog.getByText('part.py')).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
  const reading = await onScreen(details)
  expect(reading).toMatchObject(onScreenNow)
  await page.evaluate(([project, step]) => (window as unknown as { m3dStep(p: string, s: ChatEntry): void }).m3dStep(project, step), [chat.id, step(3, 'slice')] as const)
  await expect(dialog.getByText('Making the print file', { exact: true })).toBeVisible()
  expect(await onScreen(details)).toEqual(reading)
})

for (const size of [sizes[0], sizes[2], sizes[3], duo.openOnSide, desktop]) {
  test(`${size.name}: live steps keep the reader's place and return focus to the chat`, async ({ page }) => {
    const chat = { ...chats[0], status: { ...chats[0].status, running: true } }
    const path = 'bracket'.repeat(15) + '.py'
    const step = (id: number, name: string): ChatEntry => ({
      id, kind: 'assistant', model: lead, text: '', calls: [{ id: String(id), name, args: { path } }],
    })
    const work = Array.from({ length: 20 }, (_, i) => step(i + 62, i % 2 ? 'write' : 'read'))
    await open(page, size, { chats: [chat], files: [plate], draft: noPhoto, entries: [
      ...entries, { id: 61, kind: 'user', text: 'Make it thicker.', images: [], files: [] }, ...work,
    ] })
    if (size === sizes[0]) {
      await tapInPlace(page, page.getByRole('button', { name: 'Settings', exact: true }))
      await tapInPlace(page, page.getByRole('button', { name: 'Appearance' }))
      await tapInPlace(page, page.getByRole('radio', { name: 'Dark' }))
      await tapInPlace(page, page.getByRole('button', { name: 'Designs', exact: true }))
      await page.addStyleTag({ content: 'html { font-size: 150% }' })
    }
    await openChat(page)
    const messages = page.getByTestId('messages')
    const openSteps = messages.getByRole('button', { name: 'See the steps so far' })
    const check = async (control: Locator) => {
      expect(await onScreen(control)).toMatchObject(onScreenNow)
      const box = (await control.boundingBox())!
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44)
      expect(box.y + box.height).toBeLessThanOrEqual(size.height - (size.safe?.bottom ?? 0))
    }
    await page.screenshot({ path: test.info().outputPath('conversation.png') })
    await expect(openSteps).toHaveCount(1)
    await swipeToTouch(page, messages, openSteps)
    await check(openSteps)
    const place = await onScreen(openSteps)
    await tapInPlace(page, openSteps)
    const dialog = page.getByRole('dialog', { name: 'Steps so far' })
    const back = dialog.getByRole('button', { name: 'Back' })
    const leave = dialog.getByRole('button', { name: 'Return to chat' })
    if (size === duo.openOnSide) {
      const box = (await leave.boundingBox())!
      const heading = (await dialog.getByRole('heading', { name: 'Steps so far' }).boundingBox())!
      for (const { x, width } of [box, heading]) expect(x + width, 'clear of the hinge').toBeLessThanOrEqual(size.width / 2)
      expect(box.x, 'clear of the edge').toBeGreaterThan(0)
    }
    await expect(dialog.getByRole('heading', { name: 'Steps so far' })).toBeFocused()
    await check(back)
    await check(leave)
    if (size === sizes[0]) await expect(dialog).toHaveCSS('background-color', 'rgb(0, 0, 0)')
    await page.screenshot({ path: test.info().outputPath('steps.png'), animations: 'disabled' })
    const details = dialog.getByText('Details', { exact: true }).nth(3)
    await swipeToTouch(page, dialog.getByRole('region'), details)
    await check(details)
    await tapInPlace(page, details)
    await expect(dialog.getByText(path, { exact: true }).nth(3)).toBeVisible()
    const reading = await onScreen(details)
    await page.evaluate(([project, step]) => (window as unknown as { m3dStep(p: string, s: ChatEntry): void }).m3dStep(project, step), [chat.id, step(82, 'slice')] as const)
    await expect(dialog.getByText('Making the print file', { exact: true })).toHaveCount(1)
    expect(await onScreen(details)).toEqual(reading)
    for (const box of [dialog, dialog.getByRole('region'), messages]) expect(await box.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    await page.keyboard.press('Escape')
    await expect(openSteps).toBeFocused()
    expect(await onScreen(openSteps)).toEqual(place)
    await tapInPlace(page, openSteps)
    await expect(dialog.getByRole('heading', { level: 2 })).toBeFocused()
    await tapInPlace(page, leave)
    await expect(openSteps).toBeFocused()
    expect(await downloads(page)).toHaveLength(1)
  })
}

const assembly = { ...plate, rel: 'parts.3mf' }
for (const size of [...sizes, cutoutOnSide]) {
  test(`${size.name}: every viewer tool is reachable with both parts and with large text`, async ({ page }) => {
    if (size === duo.closed) await page.addInitScript(() => localStorage.setItem('materialize-3d.theme', 'dark'))
    await open(page, size, { files: [assembly], parts: [...partsFile('inch')], draft: noPhoto })
    await openChat(page)
    await tapInPlace(page, viewModel(page))
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByRole('img')).toBeVisible()
    await expect(dialog.getByText('127 wide × 51 deep × 6.4 high, in mm')).toBeVisible()
    if (size === duo.closed) await expect(dialog).toHaveCSS('background-color', 'rgb(0, 0, 0)')
    await page.screenshot({ path: test.info().outputPath('parts.png') })
    expect(await dialog.getByRole('button', { name: 'Both parts', pressed: true }).count()).toBe(1)
    const tools = dialog.getByRole('region', { name: 'Model tools' })
    for (const large of [false, true]) {
      if (large) await page.addStyleTag({ content: 'html { font-size: 150% }' })
      for (const name of ['Both parts', 'Wing', 'Part 2', 'Turn', 'Front', 'Back', 'Side', 'Top', 'Under', 'Sizes', 'Reset view', 'Zoom in', 'Zoom out', 'What should change?']) {
        const button = tools.getByRole('button', { name, exact: true })
        if (!(await onScreen(button)).touchable || !(await onScreen(button)).inside) await swipeToTouch(page, tools, button)
        expect(await onScreen(button), name).toMatchObject(onScreenNow)
        const box = (await button.boundingBox())!
        expect(Math.min(box.width, box.height), name).toBeGreaterThanOrEqual(44)
        expect(box.x).toBeGreaterThanOrEqual(size.safe?.left ?? 0)
        expect(box.x + box.width).toBeLessThanOrEqual(size.width - (size.safe?.right ?? 0))
        if (size === duo.openOnSide) expect(box.x).toBeGreaterThanOrEqual(size.width / 2)
        if (size === duo.open) expect(box.y).toBeGreaterThanOrEqual(size.height / 2)
      }
      expect(await onScreen(closeModel(page))).toMatchObject(onScreenNow)
    }
    await tapInPlace(page, tools.getByRole('button', { name: 'What should change?', exact: true }))
    await expect(page.getByRole('textbox', { name: 'Ask for a change' })).toBeFocused()
  })
}

test('the viewer toggles measured sizes and requests a print file through the chat', async ({ page }) => {
  await open(page, phone, { files: [plate], draft: noPhoto, sending: true })
  await openChat(page)
  await tapInPlace(page, viewModel(page))
  const dialog = page.getByRole('dialog')
  const sizes = dialog.getByRole('button', { name: 'Sizes', exact: true })
  const line = dialog.getByText('40 wide × 25 deep × 0.0 high, in mm')
  await expect(line).toBeVisible()
  await expect(sizes).toHaveAttribute('aria-pressed', 'true')
  await tapInPlace(page, sizes)
  await expect(line).toBeHidden()
  await expect(sizes).toHaveAttribute('aria-pressed', 'false')
  await tapInPlace(page, sizes)
  await expect(line).toBeVisible()
  expect(await downloads(page)).toHaveLength(1)
  const print = dialog.getByRole('button', { name: 'Make print file' })
  expect(await onScreen(print)).toMatchObject(onScreenNow)
  await tapInPlace(page, print)
  await expect(dialog).toBeHidden()
  await expect(page.getByTestId('messages').getByText('Make the print file.')).toBeVisible()
  await expect(page.getByText('Sending to your Mac')).toBeVisible()
})

for (const viewer of [true, false]) test(`${viewer ? 'an open viewer' : 'the chat'} waits for this connection’s file list before offering to make a print file`, async ({ page }) => {
  await open(page, phone, { files: [plate], draft: noPhoto })
  await openChat(page)
  if (viewer) await tapInPlace(page, viewModel(page))
  const print = viewer
    ? page.getByRole('dialog').getByRole('button', { name: 'Make print file' })
    : page.getByRole('button', { name: 'Make the print file' })
  await expect(print).toBeVisible()
  await holdReads(page)
  await fake(page, 'holdFiles')
  await cut(page, true)
  await expect(print).toHaveCount(0)
  const reads = () => page.evaluate(() => (window as unknown as { m3dCalls: string[] }).m3dCalls.filter(url => url.endsWith('/chats/chat-1')).length)
  const before = await reads()
  await cut(page, false)
  await expect.poll(reads).toBeGreaterThan(before)
  await expect(print).toHaveCount(0)
  await fake(page, 'landFiles')
  await expect(print).toBeVisible()
  expect(await downloads(page)).toHaveLength(1)
})

test('the viewer leaves a draft alone and returns to it from What should change', async ({ page }) => {
  await open(page, phone, { files: [plate], draft: { ...noPhoto, text: 'Round the edge' } })
  await openChat(page)
  await tapInPlace(page, viewModel(page))
  const dialog = page.getByRole('dialog')
  const ask = dialog.getByRole('button', { name: 'What should change?', exact: true })
  await expect(ask).toHaveText('What should change?')
  await expect(dialog.getByRole('button', { name: 'Make print file' })).toHaveCount(0)
  await tapInPlace(page, ask)
  const field = page.getByRole('textbox', { name: 'Ask for a change' })
  await expect(field).toBeFocused()
  await expect(field).toHaveValue('Round the edge')
})

test('angles, zoom, dragging and reset change the drawing without losing the selected part', async ({ page }) => {
  await open(page, phone, { files: [assembly, plate], parts: [...partsFile('inch', true)] })
  await openChat(page)
  await tapInPlace(page, viewModel(page))
  const dialog = page.getByRole('dialog')
  const canvas = dialog.locator('canvas')
  const button = (name: string) => dialog.getByRole('button', { name, exact: true })
  const tap = (name: string) => tapInPlace(page, button(name))
  await expect(button('All parts')).toHaveAttribute('aria-pressed', 'true')
  await tap('Part 2')
  await expect(dialog.getByText('Part 2: 25 wide × 51 deep × 6.4 high, in mm')).toBeVisible()
  const original = await canvas.screenshot()
  for (const name of ['Front', 'Back', 'Side', 'Top', 'Under']) {
    await tap(name)
    await expect(button(name)).toHaveAttribute('aria-pressed', 'true')
    expect((await canvas.screenshot()).equals(original), name).toBe(false)
  }
  const box = (await canvas.boundingBox())!
  await page.mouse.move(box.x + 50, box.y + 50)
  await page.mouse.down()
  await page.mouse.move(box.x + 115, box.y + 90)
  await page.mouse.up()
  await expect(button('Turn')).toHaveAttribute('aria-pressed', 'true')
  await tap('Turn')
  await expect.poll(async () => (await canvas.screenshot()).equals(original)).toBe(true)
  await tap('Zoom in')
  expect((await canvas.screenshot()).equals(original)).toBe(false)
  await tap('Zoom out')
  await expect.poll(async () => (await canvas.screenshot()).equals(original)).toBe(true)
  for (const name of ['Zoom in', 'Zoom out']) {
    const place = await button(name).boundingBox()
    for (let i = 0; i < 12; i += 1) await tap(name)
    // At its limit the button stays under the finger, dims, and does nothing.
    await expect(button(name)).toHaveAttribute('aria-disabled', 'true')
    expect(await button(name).boundingBox()).toEqual(place)
    await tap('Reset view')
    await expect(button(name)).toHaveAttribute('aria-disabled', 'false')
  }
  await tap('Front')
  await tap('Zoom out')
  await tap('Reset view')
  await expect(button('Part 2')).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(async () => (await canvas.screenshot()).equals(original)).toBe(true)
  expect(await downloads(page)).toHaveLength(1)
  await page.evaluate((project) => {
    const fake = window as unknown as { m3dReplaceFile(): void; m3dReply(project: string, text: string): void }
    fake.m3dReplaceFile()
    fake.m3dReply(project, 'The part changed.')
  }, chats[0].id)
  await expect(button('All parts')).toHaveAttribute('aria-pressed', 'true')
  await tap('Wing')
  await tap('plate.stl')
  await expect(dialog.getByText('40 wide × 25 deep × 0.0 high, in mm')).toBeVisible()
  await tap('parts.3mf')
  await expect(button('All parts')).toHaveAttribute('aria-pressed', 'true')
})

for (const sending of [false, true]) {
  test(`What should change returns to View model when ${sending ? 'sending' : 'the draft did not load'}`, async ({ page }) => {
    await open(page, phone, { files: [plate], draftFails: !sending, sending })
    await openRow(page, chats[0].title)
    if (sending) {
      const send = page.getByRole('button', { name: 'Send reply' })
      await expect(send).toBeEnabled()
      await tapInPlace(page, send)
      await expect(page.getByRole('textbox', { name: 'Ask for a change' })).toBeDisabled()
    } else {
      await expect(page.getByText(/Could not read the draft/)).toBeVisible()
    }
    await tapInPlace(page, viewModel(page))
    const ask = page.getByRole('button', { name: 'What should change?', exact: true })
    await expect(ask).toBeVisible()
    await tapInPlace(page, ask)
    await expect(viewModel(page)).toBeFocused()
  })
}

test('a glTF has the same angles and zoom without a print size or grid measurement', async ({ page }) => {
  await open(page, phone, { files: [{ ...plate, rel: 'shape.gltf' }] })
  await openChat(page)
  await tapInPlace(page, viewModel(page))
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('img')).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Turn', pressed: true })).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Zoom in' })).toBeVisible()
  await expect(dialog.getByText('Drag to turn. Pinch to zoom.', { exact: true })).toBeVisible()
  await expect(dialog.getByText(/mm/)).toHaveCount(0)
  await expect(dialog.getByRole('button', { name: 'Sizes' })).toHaveCount(0)
})

for (const size of [...sizes, cutoutOnSide]) {
  test(`${size.name}: photos, print requests and delivery stay in reach`, async ({ page }) => {
    await open(page, size, { chats: made, files: [plate], sending: true })
    await openChat(page)
    await page.addStyleTag({ content: '* { letter-spacing: 0.5px }' })
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const check = async (target: Locator) => {
      await expect(target).toBeVisible()
      expect(await onScreen(target)).toMatchObject(onScreenNow)
      const box = (await target.boundingBox())!
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44)
      expect(box.x).toBeGreaterThanOrEqual(size.safe?.left ?? 0)
      expect(box.x + box.width).toBeLessThanOrEqual(size.width - (size.safe?.right ?? 0))
      expect(box.y + box.height).toBeLessThanOrEqual(size.height - (size.safe?.bottom ?? 0))
    }
    await check(button('Add another'))
    await check(button('Remove photo'))
    await check(button('Send reply'))
    await page.screenshot({ path: test.info().outputPath('photo.png') })
    await tapInPlace(page, button('Remove photo'))
    await check(button('Add photo'))
    const print = button('Make the print file')
    await check(print)
    await page.screenshot({ path: test.info().outputPath('print.png') })
    await tapInPlace(page, print)
    const messages = page.getByTestId('messages')
    await expect.poll(() => onScreen(messages.getByText('Sending to your Mac'))).toMatchObject(onScreenNow)
    expect(await onScreen(messages.getByText('Make the print file.'))).toMatchObject(onScreenNow)
    await page.screenshot({ path: test.info().outputPath('sending.png') })

    await page.goto('about:blank')
    await open(page, size, { files: [plate], draft: { ...noPhoto, text: 'Round the edge', sent: { rev: 2 } } })
    await openChat(page)
    await page.addStyleTag({ content: '* { letter-spacing: 0.5px }' })
    await expect(page.getByText('Did your reply arrive?')).toBeVisible()
    await expect(button('Check delivery')).toBeEnabled()
    await check(button('Check delivery'))
    await check(viewModel(page))
    await expect.poll(() => onScreen(messages.getByText('Round the edge'))).toMatchObject(onScreenNow)
    await expect(page.getByRole('textbox')).toHaveCount(0)
    await page.screenshot({ path: test.info().outputPath('delivery.png') })
  })
}

for (const size of [...sizes, cutoutOnSide]) {
  test(`${size.name}: design files, share and both file errors stay in reach`, async ({ page }) => {
    const big = { ...files[0], rel: 'old/plate.stl' }
    const chat = { ...chats[0], status: { ...chats[0].status, printFiles: 1, parts: 2 } }
    await open(page, size, { chats: [chat], files: [{ ...plate, rel: 'new/plate.stl' }, big, assembly], draft: noPhoto })
    await openChat(page)
    await page.addStyleTag({ content: '* { letter-spacing: 0.5px }' })
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const tap = async (name: string, sheet?: string) => {
      const target = sheet ? page.getByRole('dialog', { name: sheet }).getByRole('button', { name, exact: true }) : button(name)
      await expect(target).toBeVisible()
      if (sheet) await swipeToTouch(page, page.getByRole('dialog', { name: sheet }).getByRole('region'), target)
      expect(await onScreen(target), name).toMatchObject(onScreenNow)
      const box = (await target.boundingBox())!
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44)
      if (name === 'Design menu' && size.clock) {
        expect(box.y).toBeGreaterThanOrEqual(size.clock[3])
      } else {
        expect(box.x).toBeGreaterThanOrEqual(size.safe?.left ?? 0)
        expect(box.x + box.width).toBeLessThanOrEqual(size.width - (size.safe?.right ?? 0))
      }
      expect(box.y + box.height).toBeLessThanOrEqual(size.height - (size.safe?.bottom ?? 0))
      if (size === duo.openOnSide) expect(box.x < size.width / 2 && box.x + box.width > size.width / 2).toBe(false)
      await tapInPlace(page, target)
    }
    await tap('View files')
    const list = page.getByRole('dialog', { name: 'Files' })
    await expect(list.getByRole('heading', { name: 'Print file' })).toBeVisible()
    await expect(list.getByRole('heading', { name: 'Models' })).toBeVisible()
    await expect(list.getByText('Open the print file on your Mac to print.')).toBeVisible()
    await expect(list.getByText(/10\.0 MB · /)).toHaveCount(2)
    await expect(list.getByText(/Mark as printed|Earlier version|\d parts/)).toHaveCount(0)
    await page.screenshot({ path: test.info().outputPath('files.png') })
    await page.keyboard.press('Escape')
    await expect(button('View files')).toBeFocused()
    await tap('Design menu')
    await expect(page.getByText('2 models and 1 print file')).toBeVisible()
    await tap('View files', 'Chat 1')
    await tap('new/plate.stl', 'Files')
    await expect(closeModel(page)).toBeFocused()
    await tap('Share the model')
    const share = page.getByRole('dialog', { name: 'Share model' })
    await expect(share.getByText('new/plate.stl')).toBeVisible()
    await expect(share.getByText(/40 wide × 25 deep × 0.0 high, in mm · /)).toBeVisible()
    await expect(share.getByRole('button', { name: 'Share a copy' })).toBeEnabled()
    await page.screenshot({ path: test.info().outputPath('share.png') })
    await tap('Choose another file', 'Share model')
    await tap('old/plate.stl', 'Files')
    await expect(page.getByRole('heading', { name: 'This model is over 64 MB' })).toBeVisible()
    expect(await downloads(page)).toHaveLength(1)
    await tap('Choose another file', 'Model preview')
    await tap('parts.3mf', 'Files')
    await expect(page.getByRole('heading', { name: 'Can’t open the model' })).toBeVisible()
    await tap('Reload files', 'Model preview')
    await expect(list).toBeVisible()
    await tap('old/plate.stl', 'Files')
    await tap('Return to chat', 'Model preview')
    await expect(viewModel(page)).toBeFocused()
  })
}

test('each sample in Library opens its own model and chat and returns to Library', async ({ page }) => {
  await fold(page, phone)
  await page.addInitScript(fakeDevice, { computer: null, chats, entries, models, draft } satisfies Setup)
  await page.goto('./')
  await tapInPlace(page, page.getByRole('button', { name: 'Try a demo' }))
  await visitLibrary(page)
  for (const [title, file, size] of [
    ['Twist planter', 'planter.3mf', '120 wide × 120 deep × 92 high'],
    ['Bud vase', 'vase.stl', '84 wide × 84 deep × 96 high'],
    ['Pencil cup', 'cup.stl', '76 wide × 76 deep × 100 high'],
    ['Ripple bowl', 'bowl.stl', '144 wide × 144 deep × 48 high'],
  ]) {
    await openRow(page, title)
    const viewer = page.getByRole('dialog', { name: title })
    await expect(viewer.getByRole('img', { name: '3D model ' + file })).toBeVisible()
    await expect(viewer.getByText(size + ', in mm')).toBeVisible()
    await expect(viewer.getByRole('button', { name: /Share/ })).toHaveCount(0)
    await tapInPlace(page, viewer.getByRole('button', { name: 'Top', exact: true }))
    await expect(viewer.getByRole('button', { name: 'Top', pressed: true })).toBeVisible()
    if (title === 'Twist planter') {
      for (const name of ['planter.3mf', 'planter.stl', 'saucer.stl'])
        expect.soft(await viewer.getByRole('button', { name }).count(), name).toBe(1)
    }
    const back = viewer.getByRole('button', { name: 'What should change?', exact: true })
    if (title === 'Bud vase') {
      // It stays at work and takes no reply, so its full view asks for none.
      await expect(viewer.getByRole('button', { name: 'Reset view' })).toBeVisible()
      await expect(back).toHaveCount(0)
      await tapInPlace(page, closeModel(page))
      await expect(page.getByRole('heading', { name: title })).toBeVisible()
    } else {
      await expect(back).toBeVisible()
      await swipeToTouch(page, viewer.getByRole('region'), back)
      await tapInPlace(page, back)
      await expect(page.getByRole('heading', { name: title })).toBeVisible()
      await expect(page.getByRole('textbox', { name: 'Ask for a change' })).toBeFocused()
    }
    if (title === 'Bud vase') {
      await expect(page.getByText(/prepared example/)).toBeVisible()
      await tapInPlace(page, page.getByRole('button', { name: 'See the steps so far' }))
      await expect(page.getByRole('dialog').getByText(/Checking the walls/)).toBeVisible()
      await page.keyboard.press('Escape')
    }
    await tapInPlace(page, page.getByRole('button', { name: 'Library', exact: true }))
  }
})

test('the demo lists and opens its file with the banner and no way to share', async ({ page }) => {
  await fold(page, phone)
  await page.addInitScript(fakeDevice, { computer: null, chats, entries, models, draft } satisfies Setup)
  await page.goto('./')
  await tapInPlace(page, page.getByRole('button', { name: 'Try a demo' }))
  await openRow(page, 'Twist planter')
  await tapInPlace(page, page.getByRole('button', { name: 'Design menu' }))
  const menu = page.getByRole('dialog')
  await expect(menu.getByText('View files')).toBeVisible()
  await expect(menu.getByText(/Share the model|Mark as printed/)).toHaveCount(0)
  await tapInPlace(page, menu.getByRole('button', { name: 'View files' }))
  for (const name of ['planter.3mf', 'planter.stl', 'saucer.stl']) await expect(menu.getByRole('button', { name })).toBeVisible()
  // Leave demo stands out from the banner's sentence, as on the main screens.
  const colors = () => menu.locator('.mobile-demo').evaluate((banner) => [getComputedStyle(banner).color, getComputedStyle(banner.querySelector('button')!).color])
  const [words, leave] = await colors()
  expect(words).not.toBe(leave)
  await tapInPlace(page, menu.getByRole('button', { name: 'saucer.stl' }))
  await expect(menu.getByRole('img', { name: '3D model saucer.stl' })).toBeVisible()
  await expect(menu.getByRole('button', { name: /Share/ })).toHaveCount(0)
  await expect(menu.getByRole('button', { name: 'Leave demo' })).toBeVisible()
  await tapInPlace(page, menu.getByRole('button', { name: 'planter.3mf' }))
  await expect(menu.getByRole('img', { name: '3D model planter.3mf' })).toBeVisible()
  const [viewerWords, viewerLeave] = await colors()
  expect(viewerWords).not.toBe(viewerLeave)
})

test('sharing hands the whole selected file to the system in the tap, including after cancel and failure', async ({ page }) => {
  const bytes = [...partsFile('inch')]
  await open(page, phone, { files: [{ ...assembly, rel: 'out/My parts.3mf', size: bytes.length }], parts: bytes })
  const copies: { name: string; type: string; active: boolean; bytes: number[] }[] = []
  await page.exposeFunction('received', (copy: typeof copies[number]) => copies.push(copy))
  await page.evaluate(() => {
    let attempts = 0
    Object.assign(navigator, {
      canShare: () => true,
      share: async ({ files: [file] }: { files: File[] }) => {
        const active = navigator.userActivation.isActive
        const bytes = [...new Uint8Array(await file.arrayBuffer())]
        await (window as unknown as { received(copy: unknown): Promise<void> }).received({ name: file.name, type: file.type, active, bytes })
        if (++attempts === 1) throw new DOMException('Cancelled', 'AbortError')
        if (attempts === 2) throw new Error('No space left.')
      },
    })
  })
  await openChat(page)
  await tapInPlace(page, viewModel(page))
  await tapInPlace(page, page.getByRole('button', { name: 'Wing' }))
  const canvas = await page.locator('canvas').elementHandle()
  await tapInPlace(page, page.getByRole('button', { name: 'Share the model' }))
  const share = page.getByRole('dialog', { name: 'Share model' })
  await expect(share.getByText(/127 wide × 51 deep × 6.4 high/)).toBeVisible()
  await expect(share.getByText('My parts.3mf')).toBeVisible()
  const send = share.getByRole('button', { name: 'Share a copy' })
  for (let i = 0; i < 3; i++) {
    await expect(send).toBeEnabled()
    await tapInPlace(page, send)
    await expect.poll(() => copies.length).toBe(i + 1)
    expect(copies[i]).toEqual({ name: 'My parts.3mf', type: 'model/3mf', active: true, bytes })
    if (i === 1) await expect(share.getByRole('alert')).toContainText('No space left.')
    else await expect(share.getByRole('alert')).toHaveCount(0)
  }
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: 'Share the model' })).toBeFocused()
  expect(await canvas!.evaluate((node) => node.isConnected)).toBe(true)
  expect(await downloads(page)).toHaveLength(1)
})

test('sharing waits for the viewer and refuses a replacement under the same name', async ({ page }) => {
  await open(page, phone, { files: [plate] })
  await page.evaluate(() => {
    const read = window.fetch
    const wait = new Promise<void>((resolve) => Object.assign(window, { finishModel: resolve }))
    window.fetch = async (input, init) => {
      if (String(input).includes('/files/')) await wait
      return read(input, init)
    }
  })
  await openChat(page)
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const share = async () => {
    await tapInPlace(page, button('Design menu'))
    await expect(button('Share the model')).toBeVisible()
    await tapInPlace(page, button('Share the model'))
  }
  await share()
  await expect(page.getByText('Preparing your copy…')).toBeVisible()
  await expect(button('Share a copy')).toHaveCount(0)
  await page.evaluate(() => (window as unknown as { finishModel(): void }).finishModel())
  await expect(button('Share a copy')).toBeEnabled()
  await page.keyboard.press('Escape')
  await page.evaluate(() => (window as unknown as { m3dReplaceFile(): void }).m3dReplaceFile())
  await share()
  await expect(button('Reload files')).toBeVisible()
  await expect(button('Share a copy')).toHaveCount(0)
  expect(await downloads(page)).toHaveLength(1)
  await tapInPlace(page, button('Reload files'))
  await tapInPlace(page, button('plate.stl'))
  await tapInPlace(page, button('Share the model'))
  await expect(button('Share a copy')).toBeEnabled()
  await page.evaluate((project) => {
    const fake = window as unknown as { m3dReplaceFile(): void; m3dReply(project: string, text: string): void }
    fake.m3dReplaceFile()
    fake.m3dReply(project, 'The model changed.')
  }, chats[0].id)
  await expect(button('Reload files')).toBeVisible()
  await expect(button('Share a copy')).toHaveCount(0)
})

test('share waits for consent on a large print file and omits an unknown size', async ({ page }) => {
  await open(page, phone, { files: [{ ...assembly, rel: 'out/parts.3mf', size: plate.size + 1 }], parts: [...partsFile('unknown')] })
  await openChat(page)
  await tapInPlace(page, page.getByRole('button', { name: 'Design menu' }))
  await tapInPlace(page, page.getByRole('button', { name: 'Share the model' }))
  const sheet = page.getByRole('dialog', { name: 'Share model' })
  await expect(sheet.getByRole('heading')).toHaveText(['Share model', 'parts.3mf'])
  expect(await downloads(page)).toHaveLength(0)
  await tapInPlace(page, sheet.getByRole('button', { name: 'Load the model' }))
  await expect(sheet.getByRole('button', { name: 'Share a copy' })).toBeEnabled()
  await expect(sheet.getByText(/wide|high, in mm/)).toHaveCount(0)
  expect(await downloads(page)).toHaveLength(1)
})

test('Reload files checks for a replacement before retrying a failed download', async ({ page }) => {
  await open(page, phone, { files: [plate], modelFailsOnce: true })
  await openChat(page)
  await tapInPlace(page, viewModel(page))
  const reload = page.getByRole('button', { name: 'Reload files' })
  await expect(reload).toBeVisible()
  await page.evaluate(() => (window as unknown as { m3dReplaceFile(): void }).m3dReplaceFile())
  await tapInPlace(page, reload)
  const list = page.getByRole('dialog', { name: 'Files' })
  await tapInPlace(page, list.getByRole('button', { name: 'plate.stl' }))
  await expect(page.getByRole('img', { name: '3D model plate.stl' })).toBeVisible()
  expect((await downloads(page)).map((url) => url.split('/files/')[1])).toEqual(['plate.stl?v=1&size=10485760', 'plate.stl?v=2&size=10485760'])
})

const cut = (page: Page, away: boolean) => page.evaluate((away) => (window as unknown as { m3dCut(away: boolean): void }).m3dCut(away), away)

test('a share with the link down says the Mac is offline, and goes on when it is back', async ({ page }) => {
  await open(page, phone, { files: [plate, assembly] })
  await openChat(page)
  await tapInPlace(page, viewModel(page))
  await expect(page.getByRole('img', { name: '3D model plate.stl' })).toBeVisible()
  await cut(page, true)
  await tapInPlace(page, page.getByRole('button', { name: 'Share the model' }))
  // The full screen model is a dialog too, so the sheet is named.
  const sheet = page.getByRole('dialog', { name: 'Model preview' })
  await expect(sheet.getByRole('heading', { name: 'Mac offline' })).toBeVisible()
  await expect(sheet.getByText('The files come back when your Mac does.')).toBeVisible()
  // Nothing to press but the way back: no share that cannot check the file, and no reload that cannot read it.
  await expect(sheet.getByRole('button')).toHaveText(['', 'Return to chat'])
  await expect(sheet.getByRole('button').first()).toHaveAccessibleName('Back')
  await expect(page.getByText(/Preparing your copy|Can’t open|may have changed/)).toHaveCount(0)
  await page.screenshot({ path: test.info().outputPath('offline-share.png') })
  await cut(page, false)
  await expect(page.getByRole('button', { name: 'Share a copy' })).toBeEnabled()
  // The model that had loaded stayed loaded through the drop.
  expect(await downloads(page)).toHaveLength(1)
  // The list kept from before says why its files do not open.
  await tapInPlace(page, page.getByRole('button', { name: 'Choose another file' }))
  await cut(page, true)
  const list = page.getByRole('dialog', { name: 'Files' })
  await expect(list.getByText('Mac offline. Its files come back when your Mac does.')).toBeVisible()
  await expect(list.getByRole('button', { name: 'Reload files' })).toHaveCount(0)
  await page.screenshot({ path: test.info().outputPath('offline-files.png') })
  await tapInPlace(page, list.getByRole('button', { name: 'parts.3mf' }))
  await expect(page.getByRole('heading', { name: 'Mac offline' })).toBeVisible()
  await expect(page.getByRole('button', { name: /Reload files|Try again/ })).toHaveCount(0)
})

test('a model the link cut off says so, and loads by itself when the Mac is back', async ({ page }) => {
  await open(page, phone, { files: [plate] })
  await page.evaluate(() => {
    const read = window.fetch
    const wait = new Promise<void>((resolve) => Object.assign(window, { finishModel: resolve }))
    window.fetch = async (input, init) => {
      if (String(input).includes('/files/')) await wait
      return read(input, init)
    }
  })
  await openChat(page)
  await expect(page.getByRole('group', { name: 'Loading the 3D model' })).toBeVisible()
  await cut(page, true)
  await page.evaluate(() => (window as unknown as { finishModel(): void }).finishModel())
  await expect(page.getByText('Mac offline. Its files come back when your Mac does.')).toBeVisible()
  await expect(page.getByRole('button', { name: /Try again|Reload files/ })).toHaveCount(0)
  await page.screenshot({ path: test.info().outputPath('offline-preview.png') })
  await cut(page, false)
  await expect(page.getByRole('img', { name: '3D model plate.stl' })).toBeVisible()
})

/** Holds each model download until `finishModel`, and each file list asked for after `holdFiles` until `landFiles`. */
const holdReads = (page: Page) => page.evaluate(() => {
  const read = window.fetch
  let list: Promise<void> | undefined
  const model = new Promise<void>((resolve) => Object.assign(window, { finishModel: resolve }))
  Object.assign(window, {
    holdFiles: () => {
      list = new Promise<void>((resolve) => Object.assign(window, { landFiles: resolve }))
    },
  })
  window.fetch = async (input, init) => {
    if (String(input).includes('/files/')) await model
    else if (String(input).endsWith('/files')) await list
    return read(input, init)
  }
})
type Holds = { finishModel(): void; holdFiles(): void; landFiles(): void; m3dFailFiles(on: boolean): void; m3dReplaceFile(grow?: number): void; m3dRemoveFile(rel: string): void; m3dReply(project: string, text: string): void }
const fake = <K extends keyof Holds>(page: Page, name: K, ...args: Parameters<Holds[K]>) =>
  page.evaluate(([name, args]) => (window as unknown as Record<string, (...a: unknown[]) => void>)[name](...args), [name, args as unknown[]] as const)

/** A design whose first model download the dropped link cut off. */
async function cutOff(page: Page, more: Partial<Setup> = {}, { full = false } = {}) {
  await open(page, phone, { files: [plate], ...more })
  await holdReads(page)
  await openChat(page)
  if (full) await tapInPlace(page, viewModel(page))
  await expect(page.getByRole('group', { name: 'Loading the 3D model' })).toBeVisible()
  await cut(page, true)
  await fake(page, 'finishModel')
  await expect(page.getByText(full ? 'The files come back when your Mac does.' : 'Mac offline. Its files come back when your Mac does.')).toBeVisible()
}

const oldAsks = /Try again|Reload files|Load the model/

test('a model replaced by a larger one while the link was down is not loaded on return', async ({ page }) => {
  await cutOff(page)
  await fake(page, 'm3dReplaceFile', 1)
  await cut(page, false)
  await expect(page.getByText('plate.stl · 10.1 MB')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Load the model' })).toBeVisible()
  expect(await downloads(page)).toHaveLength(1)
})

test('on return a failed model waits for the new file list, and says the files are loading', async ({ page }) => {
  await open(page, phone, { files: [plate] })
  await holdReads(page)
  await openChat(page)
  // A list that failed just before the drop says nothing of the next connection.
  await fake(page, 'm3dFailFiles', true)
  await fake(page, 'm3dReply', chats[0].id, 'Done.')
  await expect(page.getByText('The model files did not load.')).toBeVisible()
  await cut(page, true)
  await fake(page, 'm3dFailFiles', false)
  await fake(page, 'finishModel')
  await expect(page.getByText('Mac offline. Its files come back when your Mac does.')).toBeVisible()
  await fake(page, 'holdFiles')
  await cut(page, false)
  await expect(page.getByText('Loading the model files')).toBeVisible()
  await expect(page.getByText(/Mac offline|Could not show|did not load/)).toHaveCount(0)
  await expect(page.getByRole('button', { name: oldAsks })).toHaveCount(0)
  await page.screenshot({ path: test.info().outputPath('listing-preview.png') })
  expect(await downloads(page)).toHaveLength(1)
  await fake(page, 'landFiles')
  await expect(page.getByRole('img', { name: '3D model plate.stl' })).toBeVisible()
  expect(await downloads(page)).toHaveLength(2)
})

test('the offline sheet leaves full screen by itself, with the focus on Close', async ({ page }) => {
  await cutOff(page, {}, { full: true })
  await fake(page, 'holdFiles')
  await cut(page, false)
  await expect(page.getByText('Loading the model files')).toBeVisible()
  await expect(page.getByRole('heading', { name: /Mac offline|Can’t open/ })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Close', exact: true })).toBeFocused()
  await expect(page.getByRole('button', { name: oldAsks })).toHaveCount(0)
  // Gone again before the new list came.
  await cut(page, true)
  await expect(page.getByRole('heading', { name: 'Mac offline' })).toBeVisible()
  await cut(page, false)
  await expect(page.getByRole('heading', { name: 'Mac offline' })).toHaveCount(0)
  await fake(page, 'landFiles')
  await expect(page.getByRole('img', { name: '3D model plate.stl' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Close', exact: true })).toBeFocused()
})

test('a drop and a return leave the focus alone while a loaded model fills the screen', async ({ page }) => {
  await open(page, phone, { files: [plate] })
  await openChat(page)
  await tapInPlace(page, viewModel(page))
  await expect(page.getByRole('img', { name: '3D model plate.stl' })).toBeVisible()
  await page.evaluate(() => (document.activeElement as HTMLElement).blur())
  await cut(page, true)
  await cut(page, false)
  await expect(page.getByRole('img', { name: '3D model plate.stl' })).toBeVisible()
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true)
})

test('a file list that fails on return offers its own Try again, and the model loads once a list lands', async ({ page }) => {
  await cutOff(page, {}, { full: true })
  await fake(page, 'm3dFailFiles', true)
  await cut(page, false)
  await expect(page.getByText('The model files did not load.')).toBeVisible()
  await expect(page.getByText('This model is waiting for its file list.')).toBeVisible()
  await expect(page.getByRole('heading', { name: /Mac offline|Can’t open/ })).toHaveCount(0)
  await expect(page.getByRole('button', { name: oldAsks })).toHaveText(['Try again'])
  await page.screenshot({ path: test.info().outputPath('list-failed.png') })
  expect(await downloads(page)).toHaveLength(1)
  await fake(page, 'm3dFailFiles', false)
  await tapInPlace(page, page.getByRole('button', { name: 'Try again' }))
  await expect(page.getByRole('img', { name: '3D model plate.stl' })).toBeVisible()
  expect(await downloads(page)).toHaveLength(2)
})

test('a file picked from the kept list is not asked for before the new list', async ({ page }) => {
  await cutOff(page, { files: [plate, assembly] })
  await fake(page, 'holdFiles')
  await cut(page, false)
  await tapInPlace(page, page.getByRole('button', { name: 'View files' }))
  await tapInPlace(page, page.getByRole('dialog', { name: 'Files' }).getByRole('button', { name: 'parts.3mf' }))
  await expect(page.getByText('Loading the model files')).toBeVisible()
  await expect(page.getByRole('heading', { name: /Can’t open/ })).toHaveCount(0)
  expect(await downloads(page)).toHaveLength(1)
  await fake(page, 'landFiles')
  await expect.poll(async () => (await downloads(page)).map((url) => url.split('/files/')[1])).toEqual(['plate.stl?v=1&size=10485760', 'parts.3mf?v=1&size=10485760'])
})

test('a share open when the Mac comes back prepares its copy from the new list', async ({ page }) => {
  await cutOff(page)
  await tapInPlace(page, page.getByRole('button', { name: 'Design menu' }))
  await tapInPlace(page, page.getByRole('button', { name: 'Share the model' }))
  await fake(page, 'holdFiles')
  await cut(page, false)
  const sheet = page.getByRole('dialog', { name: 'Share model' })
  await expect(sheet.getByText('Preparing your copy…')).toBeVisible()
  await expect(page.getByRole('button', { name: oldAsks })).toHaveCount(0)
  expect(await downloads(page)).toHaveLength(1)
  await fake(page, 'landFiles')
  await expect(sheet.getByRole('button', { name: 'Share a copy' })).toBeEnabled()
  expect(await downloads(page)).toHaveLength(2)
})

const downloaded = async (page: Page) => (await downloads(page)).map((url) => url.split('/files/')[1])

for (const size of [...sizes, cutoutOnSide]) {
  test(`${size.name}: a picked file gone after a reconnect is said to be gone, and no other takes its place unsaid`, async ({ page }) => {
    await open(page, size, { files: [{ ...plate, rel: 'other/plate.stl' }, { ...plate, rel: 'chosen/plate.stl' }], draft: noPhoto })
    await openChat(page)
    await page.addStyleTag({ content: '* { letter-spacing: 0.5px }' })
    const list = page.getByRole('dialog', { name: 'Files' })
    await tapInPlace(page, page.getByRole('button', { name: 'View files' }))
    await tapInPlace(page, list.getByRole('button', { name: 'chosen/plate.stl' }))
    await expect(page.getByRole('img', { name: '3D model plate.stl' })).toBeVisible()
    await expect.poll(() => downloaded(page)).toContain('chosen/plate.stl?v=1&size=10485760')
    const before = await downloaded(page)
    await cut(page, true)
    await fake(page, 'm3dRemoveFile', 'chosen/plate.stl')
    await cut(page, false)

    const gone = list.getByText('chosen/plate.stl is no longer on your Mac.')
    await expect(gone).toBeVisible()
    expect(await onScreen(gone)).toMatchObject(onScreenNow)
    // The one left has the same name, so it says which folder it is in.
    await expect(list.getByRole('button', { name: 'other/plate.stl', exact: true })).toBeVisible()
    await expect(page.getByRole('heading', { name: /Can’t open|Mac offline/ })).toHaveCount(0)
    await page.screenshot({ path: test.info().outputPath('gone.png') })
    expect(await downloaded(page)).toEqual(before)

    // Having seen it, the person goes back, and the chat shows the model it would show by itself.
    await tapInPlace(page, list.getByRole('button', { name: 'Back' }))
    await expect(list).toHaveCount(0)
    await expect.poll(() => downloaded(page)).toEqual([...before, 'other/plate.stl?v=1&size=10485760'])
  })
}

test('a share of a picked file that is gone gives way to the list that says so', async ({ page }) => {
  await open(page, phone, { files: [plate, { ...plate, rel: 'lid.stl' }] })
  await openChat(page)
  await tapInPlace(page, page.getByRole('button', { name: 'View files' }))
  await tapInPlace(page, page.getByRole('dialog', { name: 'Files' }).getByRole('button', { name: 'lid.stl' }))
  await expect(page.getByRole('img', { name: '3D model lid.stl' })).toBeVisible()
  await tapInPlace(page, page.getByRole('button', { name: 'Share the model' }))
  await expect(page.getByRole('dialog', { name: 'Share model' })).toBeVisible()
  await fake(page, 'm3dRemoveFile', 'lid.stl')
  await fake(page, 'm3dReply', chats[0].id, 'Removed the lid.')
  await expect(page.getByRole('dialog', { name: 'Files' }).getByText('lid.stl is no longer on your Mac.')).toBeVisible()
  await expect(page.getByRole('dialog', { name: /Share model|Model preview/ })).toHaveCount(0)
})

test('a file looked at before and gone now does not open the list over the chat', async ({ page }) => {
  await open(page, phone, { files: [plate, { ...plate, rel: 'lid.stl' }] })
  await openChat(page)
  await tapInPlace(page, page.getByRole('button', { name: 'View files' }))
  await tapInPlace(page, page.getByRole('dialog', { name: 'Files' }).getByRole('button', { name: 'lid.stl' }))
  await expect(page.getByRole('img', { name: '3D model lid.stl' })).toBeVisible()
  await tapInPlace(page, page.getByRole('button', { name: 'Close', exact: true }))
  await page.getByLabel('Ask for a change').fill('Make it')
  await fake(page, 'm3dRemoveFile', 'lid.stl')
  await fake(page, 'm3dReply', chats[0].id, 'Removed the lid.')
  await expect(page.getByRole('img', { name: '3D model plate.stl' })).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByLabel('Ask for a change')).toBeFocused()
  await tapInPlace(page, page.getByRole('button', { name: 'View model' }))
  await expect(page.getByRole('dialog', { name: 'Files' })).toHaveCount(0)
})

/** Makes the next share sheets close as a person closing them does. */
const dismissShares = (page: Page) => page.evaluate(() => {
  Object.assign(window, { m3dShared: 0 })
  Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => true })
  Object.defineProperty(navigator, 'share', { configurable: true, value: () => {
    ;(window as unknown as { m3dShared: number }).m3dShared += 1
    return Promise.reject(new DOMException('Share canceled', 'AbortError'))
  } })
})

test('after a dismissed share, a file replaced on the Mac does not go out again', async ({ page }) => {
  await open(page, phone, { files: [plate] })
  await openChat(page)
  await dismissShares(page)
  await tapInPlace(page, page.getByRole('button', { name: 'Design menu' }))
  await tapInPlace(page, page.getByRole('button', { name: 'Share the model' }))
  const send = page.getByRole('button', { name: 'Share a copy' })
  await expect(send).toBeEnabled()
  await tapInPlace(page, send)
  // Nothing changed, so the check after the dismissal lets the copy go again.
  await expect(send).toBeEnabled()
  // The Mac replaces the file and no news of it reaches the phone.
  await fake(page, 'm3dReplaceFile')
  await tapInPlace(page, send)
  await expect(page.getByRole('button', { name: 'Reload files' })).toBeVisible()
  await expect(send).toHaveCount(0)
  expect(await page.evaluate(() => (window as unknown as { m3dShared: number }).m3dShared)).toBe(2)
})

test('a share checks its file again when the file list changes', async ({ page }) => {
  await open(page, phone, { files: [plate] })
  await openChat(page)
  await tapInPlace(page, page.getByRole('button', { name: 'Design menu' }))
  await tapInPlace(page, page.getByRole('button', { name: 'Share the model' }))
  const send = page.getByRole('button', { name: 'Share a copy' })
  await expect(send).toBeEnabled()
  // The screen's read of the list lands, and the one the sheet then asks for is held.
  await page.evaluate(() => {
    const read = window.fetch
    let reads = 0
    const held = new Promise<void>((resolve) => Object.assign(window, { landCheck: resolve }))
    window.fetch = async (input, init) => {
      if (String(input).endsWith('/files') && ++reads === 2) await held
      return read(input, init)
    }
  })
  await page.evaluate((project) => (window as unknown as Holds).m3dReply(project, 'Done.'), chats[0].id)
  await expect(send).toBeDisabled()
  await page.evaluate(() => (window as unknown as { landCheck(): void }).landCheck())
  await expect(send).toBeEnabled()
})

test('a download begun before the link dropped that fails after it is back is tried once more', async ({ page }) => {
  await open(page, phone, { files: [plate] })
  // The first download waits for the test to fail it, and every later one is the real one.
  await page.evaluate(() => {
    const read = window.fetch
    let first = true
    window.fetch = async (input, init) => {
      const response = await read(input, init)
      if (!String(input).includes('/files/') || !first) return response
      first = false
      return new Promise<Response>((resolve) => Object.assign(window, { failModel: () => resolve(new Response('The link broke.', { status: 502 })) }))
    }
  })
  await openChat(page)
  await expect.poll(() => downloads(page)).toHaveLength(1)
  await cut(page, true)
  await cut(page, false)
  await tapInPlace(page, page.getByRole('button', { name: 'View files' }))
  // The list is read again before the old download gives up.
  await expect(page.getByRole('dialog', { name: 'Files' }).getByRole('button', { name: 'plate.stl' })).toBeVisible()
  await page.keyboard.press('Escape')
  await page.evaluate(() => (window as unknown as { failModel(): void }).failModel())
  await expect(page.getByRole('img', { name: '3D model plate.stl' })).toBeVisible()
  expect(await downloads(page)).toHaveLength(2)
})

for (const size of [...sizes, cutoutOnSide]) {
  test(`${size.name}: a design with no file keeps View files, which opens the empty list`, async ({ page }) => {
    await open(page, size, { files: [] })
    await openChat(page)
    await page.addStyleTag({ content: '* { letter-spacing: 0.5px }' })
    await tapInPlace(page, page.getByRole('button', { name: 'Design menu' }))
    const menu = page.getByRole('dialog', { name: chats[0].title })
    const view = menu.getByRole('button', { name: 'View files' })
    await expect(view).toContainText('None yet')
    await expect(menu.getByRole('button', { name: 'Share the model' })).toHaveCount(0)
    expect(await onScreen(view)).toMatchObject(onScreenNow)
    expect((await view.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    await tapInPlace(page, view)
    const empty = page.getByRole('dialog', { name: 'Files' }).getByText('No model in this chat yet.')
    await expect(empty).toBeVisible()
    expect(await onScreen(empty)).toMatchObject(onScreenNow)
    await page.screenshot({ path: test.info().outputPath('empty-files.png') })
  })
}

test('a large model offers no download while the Mac is offline', async ({ page }) => {
  await open(page, phone, { files: [{ ...assembly, size: plate.size + 1 }] })
  await holdReads(page)
  await openChat(page)
  const load = page.getByRole('button', { name: 'Load the model' })
  await expect(load).toBeVisible()
  await cut(page, true)
  await expect(page.getByText('Mac offline. Its files come back when your Mac does.')).toBeVisible()
  await expect(load).toHaveCount(0)
  await tapInPlace(page, page.getByRole('button', { name: 'Design menu' }))
  await tapInPlace(page, page.getByRole('button', { name: 'Share the model' }))
  const sheet = page.getByRole('dialog', { name: 'Share model' })
  await expect(sheet.getByText('Mac offline. Its files come back when your Mac does.')).toBeVisible()
  await expect(sheet.getByRole('button', { name: 'Load the model' })).toHaveCount(0)
  // Back, but the list may be out of date: neither the sheet nor the screen behind it asks for the old version.
  await fake(page, 'holdFiles')
  await cut(page, false)
  await expect(sheet.getByText('Loading the model files')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Load the model' })).toHaveCount(0)
  await fake(page, 'landFiles')
  await expect(sheet.getByRole('button', { name: 'Load the model' })).toBeVisible()
})

test('a share whose check the Mac does not answer offers the check again', async ({ page }) => {
  await open(page, phone, { files: [plate] })
  await openChat(page)
  await tapInPlace(page, viewModel(page))
  await expect(page.getByRole('img', { name: '3D model plate.stl' })).toBeVisible()
  const fail = (on: boolean) => page.evaluate((on) => (window as unknown as { m3dFailFiles(on: boolean): void }).m3dFailFiles(on), on)
  await fail(true)
  await tapInPlace(page, page.getByRole('button', { name: 'Share the model' }))
  const sheet = page.getByRole('dialog', { name: 'Share model' })
  await expect(sheet.getByRole('alert')).toHaveText('Couldn’t check this file with your Mac.')
  await expect(sheet.getByRole('button', { name: 'Share a copy' })).toHaveCount(0)
  await fail(false)
  await tapInPlace(page, sheet.getByRole('button', { name: 'Try again' }))
  await expect(sheet.getByRole('button', { name: 'Share a copy' })).toBeEnabled()
})

test('two quick taps on Share a copy open one share sheet', async ({ page }) => {
  await open(page, phone, { files: [plate] })
  await page.evaluate(() => {
    let open = false
    const calls = { count: 0 }
    Object.assign(window, { shares: calls })
    Object.assign(navigator, {
      canShare: () => true,
      // As iOS does, a second call while the sheet is open is refused.
      share: () => {
        calls.count++
        if (open) return Promise.reject(new DOMException('An earlier share has not yet completed.', 'InvalidStateError'))
        open = true
        return new Promise<void>((resolve) => Object.assign(window, { closeSheet: () => { open = false; resolve() } }))
      },
    })
  })
  await openChat(page)
  await tapInPlace(page, viewModel(page))
  await tapInPlace(page, page.getByRole('button', { name: 'Share the model' }))
  const send = page.getByRole('button', { name: 'Share a copy' })
  await expect(send).toBeEnabled()
  // Both taps land before the screen draws again.
  await send.evaluate((button: HTMLButtonElement) => { button.click(); button.click() })
  await expect(send).toBeDisabled()
  expect(await page.evaluate(() => (window as unknown as { shares: { count: number } }).shares.count)).toBe(1)
  await expect(page.getByRole('alert')).toHaveCount(0)
  await page.evaluate(() => (window as unknown as { closeSheet(): void }).closeSheet())
  await expect(send).toBeEnabled()
})

for (const size of [{ name: 'iPad in Split View', width: 694, height: 650, tablet: true }, { name: 'wide iPad window', width: 981, height: 744, tablet: true }]) {
  test(`${size.name}: the Share button covers neither the title nor the size line`, async ({ page }) => {
    const chat = { ...chats[0], title: 'A wall bracket for the workshop shelf with two hooks and a lip' }
    await open(page, size, { chats: [chat], files: [plate] })
    await openRow(page, chat.title)
    await page.addStyleTag({ content: '* { letter-spacing: 0.5px }' })
    await tapInPlace(page, viewModel(page))
    const title = page.locator('.viewer-title')
    await expect(title.getByText(/wide × .* in mm/)).toBeVisible()
    const share = (await page.getByRole('button', { name: 'Share the model' }).boundingBox())!
    const lines = await title.evaluate((el) => [...el.querySelectorAll('h2, p')].flatMap((node) => {
      const range = document.createRange()
      range.selectNodeContents(node)
      return [...range.getClientRects()].map(({ left, top, right, bottom }) => ({ left, top, right, bottom }))
    }))
    for (const line of lines) {
      const covered = line.left < share.x + share.width && line.right > share.x && line.top < share.y + share.height && line.bottom > share.y
      expect(covered, JSON.stringify({ line, share })).toBe(false)
    }
  })
}

for (const size of [...sizes, cutoutOnSide, desktop]) {
  test(`${size.name}: first run, pairing help, scanner and recovery actions stay in reach`, async ({ page }) => {
    const scanResults = ['scan', 'denied', 'noCamera', 'invalid', 'codeRefused', 'keychain', 'other', 'waiting', 'unreachable']
    await fold(page, size)
    await page.addInitScript(fakeDevice, { computer: null, scanResults, chats, entries, models, draft } satisfies Setup)
    await page.goto('./')
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const check = async (heading: string | RegExp) => {
      await expect(page.getByRole('heading', { name: heading })).toBeVisible()
      const panel = page.locator('.mobile-pair, .mobile-scan')
      expect(await panel.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
      for (const action of await page.getByRole('button').all()) {
        const box = (await action.boundingBox())!
        expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44)
        expect(box.x).toBeGreaterThanOrEqual(size.safe?.left ?? 0)
        expect(box.x + box.width).toBeLessThanOrEqual(size.width - (size.safe?.right ?? 0))
      }
    }
    const tap = async (name: string) => {
      const target = button(name)
      await swipeToTouch(page, page.locator('.mobile-pair, .mobile-scan'), target)
      expect(await onScreen(target), name).toMatchObject(onScreenNow)
      await tapInPlace(page, target)
    }
    await check(/Design a 3D print/)
    await expect(page.getByRole('img', { name: '3D model bracket.stl' })).toBeVisible()
    await expect(page.locator('canvas')).toHaveCount(1)
    await page.screenshot({ path: test.info().outputPath('welcome.png') })
    await page.addStyleTag({ content: '* { letter-spacing: 0.5px !important }' })
    await tap('Pair your Mac')
    await check('Show the pairing code')
    await page.screenshot({ path: test.info().outputPath('pair.png') })
    await tap('Get help finding the code')
    await check('Can’t see a code?')
    await tap('Return to pairing')
    await expect(button('Get help finding the code')).toBeFocused()
    await tap('Scan pairing code')
    await check('Scan pairing code')
    expect(await outOfReach(page, size)).toEqual([])
    const square = (await page.locator('.scan-square').boundingBox())!
    expect(Math.abs(square.height - square.width)).toBeLessThan(1)
    await page.screenshot({ path: test.info().outputPath('scan.png') })
    await tap('Close')
    await expect(button('Scan pairing code')).toBeFocused()
    const chooser = page.waitForEvent('filechooser')
    await tap('Choose code from Photos')
    await (await chooser).setFiles({ name: 'blank.png', mimeType: 'image/png', buffer: Buffer.from(draft.pictures[0].data, 'base64') })
    await check('No code in this picture')
    await tap('Scan pairing code')
    await check('Camera access is off')
    await tap('Back')
    await tap('Scan pairing code')
    await check('No camera available')
    await tap('Return to pairing')
    await tap('Scan pairing code')
    await check('This isn’t a pairing code')
    await tap('Scan pairing code')
    await check('This code didn’t work')
    await tap('Scan new code')
    await check('Couldn’t save the pairing')
    await tap('Return to pairing')
    await tap('Scan pairing code')
    await check('Couldn’t pair your Mac')
    await tap('Return to pairing')
    await tap('Scan pairing code')
    await check('Connecting to your Mac')
    await tap('Cancel')
    await check('Stopping the pairing')
    await expect(page.getByRole('button')).toHaveCount(0)
    // With no Back button beside it, the title keeps its one line in the middle of the bar.
    const title = (await page.getByText('Pair your Mac', { exact: true }).boundingBox())!
    const bar = (await page.locator('.design-bar').boundingBox())!
    expect(title.height).toBeLessThan(44)
    expect(title.width).toBeGreaterThan(bar.width - 1)
    expect(Math.abs(title.x + title.width / 2 - (bar.x + bar.width / 2))).toBeLessThan(1)
    await page.screenshot({ path: test.info().outputPath('stopping.png') })
    await page.evaluate(() => (window as unknown as { m3dStopped: () => void }).m3dStopped())
    await check('Show the pairing code')
    await expect(page.getByRole('alert')).toContainText('Your Mac may list this')
    await page.screenshot({ path: test.info().outputPath('cancelled.png') })
    await tap('Scan pairing code')
    await check('Can’t reach your Mac')
    await tap('Get pairing help')
    await check('Can’t see a code?')
    await page.keyboard.press('Escape')
    await expect(button('Get pairing help')).toBeFocused()
  })
}

// The camera is a native view behind the page, so whatever the page leaves unpainted shows it, undimmed. A loud color
// stands in for it here.
for (const size of [...sizes, cutoutOnSide, desktop]) {
  test(`${size.name}: the camera shows only inside the scan screen's frame`, async ({ page }) => {
    await fold(page, size)
    await page.addInitScript(fakeDevice, { computer: null, scanWaits: true, chats, entries, models, draft } satisfies Setup)
    await page.goto('./')
    await page.addStyleTag({ content: 'body::before { content: ""; position: fixed; inset: 0; z-index: -1; background: #f0f } * { letter-spacing: 0.5px !important }' })
    await page.getByRole('button', { name: 'Pair your Mac' }).click()
    await page.getByRole('button', { name: 'Scan pairing code' }).click()
    await expect(page.getByRole('heading', { name: 'Scan pairing code' })).toBeVisible()
    const frame = (await page.locator('.scan-guide').boundingBox())!
    const square = (await page.locator('.scan-square').boundingBox())!
    const shot = await page.screenshot({ scale: 'css', path: test.info().outputPath('camera.png') })
    const seen = await page.evaluate(async ({ png, frame, square }) => {
      const image = await createImageBitmap(new Blob([Uint8Array.from(atob(png), (c) => c.charCodeAt(0))], { type: 'image/png' }))
      const context = new OffscreenCanvas(image.width, image.height).getContext('2d')!
      context.drawImage(image, 0, 0)
      const { data } = context.getImageData(0, 0, image.width, image.height)
      const at = (x: number, y: number) => [...data.slice(4 * (y * image.width + x), 4 * (y * image.width + x) + 3)]
      let outside = 0
      for (let y = 0; y < image.height; y++) {
        for (let x = 0; x < image.width; x++) {
          // One pixel of slack for a frame edge that falls inside a pixel.
          if (x >= frame.x - 1 && x <= frame.x + frame.width && y >= frame.y - 1 && y <= frame.y + frame.height) continue
          const [r, g, b] = at(x, y)
          if (r - g > 40 && b - g > 40) outside++
        }
      }
      return { outside, inSquare: at(Math.round(square.x + square.width / 2), Math.round(square.y + square.height / 2)) }
    }, { png: shot.toString('base64'), frame, square })
    expect(seen).toEqual({ outside: 0, inSquare: [255, 0, 255] })
  })
}

test('the welcome bracket turns under a finger and a fold keeps the same local model', async ({ page }) => {
  await fold(page, duo.closed)
  await page.addInitScript(fakeDevice, { computer: null, chats, entries, models, draft } satisfies Setup)
  await page.addInitScript(() => localStorage.setItem('materialize-3d.theme', 'dark'))
  await page.goto('./')
  const canvas = page.getByRole('img', { name: '3D model bracket.stl' }).locator('canvas')
  await expect(canvas).toBeVisible()
  const original = await canvas.elementHandle()
  const before = await canvas.screenshot()
  const box = (await canvas.boundingBox())!
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  const touch = await page.context().newCDPSession(page)
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
  for (let move = 1; move <= 6; move++) await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + 10 * move, y }] })
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await touch.detach()
  expect((await canvas.screenshot()).equals(before)).toBe(false)
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(0, 0, 0)')
  await page.screenshot({ path: test.info().outputPath('dark-welcome.png') })
  for (const size of [duo.open, duo.openOnSide, duo.closed]) {
    await fold(page, size)
    await expect.poll(() => onScreen(canvas)).toMatchObject(onScreenNow)
    expect(await canvas.evaluate((el, first) => el === first, original)).toBe(true)
  }
  const calls = await page.evaluate(() => (window as unknown as { m3dCalls: string[] }).m3dCalls)
  expect(calls).toEqual(['paired_computer', expect.stringMatching(/^data:model\/stl;/)])
})

test('the iPad still offers pairing and the demo at large type without a 3D drawing', async ({ page }) => {
  await fold(page, sizes[3])
  await page.addInitScript(fakeDevice, { computer: null, chats, entries, models, draft } satisfies Setup)
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'userAgent', { value: 'iPad' })
    Object.defineProperty(navigator, 'maxTouchPoints', { value: 5 })
    HTMLCanvasElement.prototype.getContext = () => null
  })
  await page.goto('./')
  await page.addStyleTag({ content: 'html { font-size: 150% } * { letter-spacing: .5px }' })
  await expect(page.getByRole('heading', { name: 'Design a 3D print from your iPad.' })).toBeVisible()
  const panel = page.locator('.mobile-pair')
  for (const name of ['Pair your Mac', 'Try a demo']) {
    // Without 3D the model's place shrinks, which moves the buttons up. It has then written this, which stays hidden.
    await expect(page.getByText(/not show this model/)).toBeAttached()
    const button = page.getByRole('button', { name })
    await swipeToTouch(page, panel, button)
    await tapInPlace(page, button)
    if (name === 'Pair your Mac') {
      await expect(page.getByText('Show the pairing code')).toBeVisible()
      await page.keyboard.press('Escape')
    }
  }
  await expect(page.getByRole('button', { name: 'Leave demo' })).toBeVisible()
})

/** A finger on the Settings pages: it swipes to a control, checks that it is in reach, and taps it. */
function settingsFinger(page: Page, size: Size) {
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const panel = page.locator('.mobile-settings, .mobile-pair')
  const reach = async (control: Locator) => {
    await expect(control).toBeVisible()
    await swipeToTouch(page, panel, control)
    expect(await onScreen(control)).toMatchObject(onScreenNow)
    const { x, y, width, height } = (await control.boundingBox())!
    if (await control.evaluate((el) => el.matches('button, input'))) expect(Math.min(width, height)).toBeGreaterThanOrEqual(44)
    expect(x).toBeGreaterThanOrEqual(size.safe?.left ?? 0)
    expect(x + width).toBeLessThanOrEqual(size.width - (size.safe?.right ?? 0))
    expect(y + height).toBeLessThanOrEqual(size.height - (size.safe?.bottom ?? 0))
    expect(await panel.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    if (size === duo.openOnSide) expect(x + width <= size.width / 2 || x >= size.width / 2).toBe(true)
  }
  const tap = async (name: string) => {
    await reach(button(name))
    await tapInPlace(page, button(name))
  }
  return { button, reach, tap }
}

for (const size of [...sizes, cutoutOnSide, desktop]) {
  test(`${size.name}: the whole policy can be read before pairing, down to its link`, async ({ page }) => {
    await fold(page, size)
    await page.addInitScript(fakeDevice, { computer: null, pairs: computer, chats, entries, models, draft } satisfies Setup)
    await page.goto('./')
    const { button, reach, tap } = settingsFinger(page, size)
    await expect(button('Try a demo')).toBeVisible()
    await page.addStyleTag({ content: '* { letter-spacing: 0.5px !important }' })
    await tap('Help and privacy')
    await tap('Privacy')
    await tap('Read privacy policy')
    await expect(page.getByText(/Like any internet service/)).toBeVisible()
    await reach(button('Open the policy online'))
    await tap('Back')
    await expect(button('Read privacy policy')).toBeFocused()
  })
}

for (const size of [...sizes, cutoutOnSide, desktop]) {
  test(`${size.name}: Settings pages and welcome help stay in reach`, async ({ page }) => {
    await fold(page, size)
    await page.addInitScript(fakeDevice, { computer: null, pairs: computer, chats, entries, models, draft } satisfies Setup)
    await page.addInitScript(() => localStorage.setItem('m3d.analytics.consent', '0'))
    await page.goto('./')
    const { button, reach, tap } = settingsFinger(page, size)
    const shot = (name: string) => page.screenshot({ path: test.info().outputPath(name + '.png'), animations: 'disabled' })
    await expect(button('Try a demo')).toBeVisible()
    await shot('welcome')
    await page.addStyleTag({ content: '* { letter-spacing: 0.5px !important }' })
    await tap('Help and privacy')
    await tap('Privacy')
    await reach(button('Read privacy policy'))
    await tap('Back')
    await expect(button('Privacy')).toBeFocused()
    await tap('Back')
    await expect(button('Help and privacy')).toBeFocused()
    await tap('Try a demo')
    await tapInPlace(page, button('Settings'))
    await shot('demo-settings')
    await tap('Privacy')
    await shot('demo-privacy')
    await tap('Read privacy policy')
    await expect(page.getByText(/Like any internet service/)).toBeVisible()
    await tap('Back')
    await expect(button('Read privacy policy')).toBeFocused()
    await tap('Back')
    await expect(button('Privacy')).toBeFocused()
    await tap('Pair your Mac')
    await tap('Scan pairing code')
    await expect(button('Settings')).toBeVisible()
    await tapInPlace(page, button('Settings'))
    await expect(button('Paired Mac')).toHaveAccessibleDescription('Workshop computer · Connected')
    await shot('settings')
    await tap('Paired Mac')
    await expect(page.getByRole('heading', { name: computer.name })).toBeVisible()
    await page.evaluate(() => (window as unknown as { m3dDrop(): void }).m3dDrop())
    await tap('Check connection')
    await shot('computer')
    await tap('Get pairing help')
    await expect(page.getByText('Can’t see a code?')).toBeVisible()
    await tap('Back')
    await tap('Forget this Mac')
    await shot('forget')
    await reach(button('Forget this Mac'))
    await tap('Keep pairing')
    await expect(button('Forget this Mac')).toBeFocused()
    await tap('Back')
    await tap('Appearance')
    await shot('appearance')
    const dark = page.getByRole('radio', { name: 'Dark' })
    await reach(dark)
    await tapInPlace(page, dark)
    await expect(dark).toBeChecked()
    await tap('Back')
    await expect(button('Appearance')).toHaveAccessibleDescription('Dark')
    await shot('dark-settings')
    if (size === sizes[0]) await page.addStyleTag({ content: 'html { font-size: 150% }' })
    await tap('Privacy')
    await shot('privacy')
    const share = page.getByRole('switch', { name: 'Share usage data' })
    await reach(share)
    await tapInPlace(page, share)
    await expect(share).toBeChecked()
    await reach(button('Read privacy policy'))
    await tap('Back')
    await expect(button('Privacy')).toHaveAccessibleDescription('Usage data on')
    await tap('About Materialize 3D')
    await shot('about')
    await reach(button('Privacy'))
    await tap('Help')
    await shot('help')
    await reach(page.getByText('Describe what you need. Your Mac builds the model and prepares a print file.'))
    await tap('Get pairing help')
    await expect(page.getByText('Can’t see a code?')).toBeVisible()
    await tap('Back')
    await expect(button('Get pairing help')).toBeFocused()
    await tap('Back')
    await expect(button('Help')).toBeFocused()
  })
}

test('Appearance preserves an old choice, follows iOS only on request and sets the keyboard color scheme', async ({ page }) => {
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('started')) {
      localStorage.setItem('materialize-3d.theme', 'dark')
      sessionStorage.setItem('started', '1')
    }
    Object.defineProperty(navigator, 'userAgent', { value: 'iPad' })
    Object.defineProperty(navigator, 'maxTouchPoints', { value: 5 })
    Object.assign(window, { webkit: { messageHandlers: { appearance: { postMessage: (choice: string) => Object.assign(window, { nativeStyle: choice }) } } } })
  })
  const appearance = async () => {
    await tapInPlace(page, page.getByRole('button', { name: 'Settings' }))
    await tapInPlace(page, page.getByRole('button', { name: 'Appearance' }))
  }
  const check = async (native: string, color: string) => {
    await expect(page.locator('html')).toHaveCSS('color-scheme', color)
    expect(await page.evaluate(() => (window as unknown as { nativeStyle: string }).nativeStyle)).toBe(native)
  }
  await page.emulateMedia({ colorScheme: 'light' })
  await open(page, sizes[3])
  await check('dark', 'dark')
  await openChat(page)
  await expect(page.getByRole('textbox')).toHaveCSS('color-scheme', 'dark')
  await tapInPlace(page, page.getByRole('button', { name: 'Designs' }))
  await appearance()
  await expect(page.getByRole('radio', { name: 'Dark' })).toBeChecked()
  const match = page.getByRole('radio', { name: 'Match this iPad' })
  await tapInPlace(page, match)
  await check('system', 'light')
  await page.reload()
  await appearance()
  await expect(match).toBeChecked()
  await page.emulateMedia({ colorScheme: 'dark' })
  await check('system', 'dark')
  await tapInPlace(page, page.getByRole('radio', { name: 'Light' }))
  await check('light', 'light')
  await tapInPlace(page, page.getByRole('button', { name: 'Designs' }))
  await openChat(page)
  await expect(page.getByRole('textbox')).toHaveCSS('color-scheme', 'light')
})

const startSizes: Size[] = [
  ...sizes,
  ...[741, 761].map(height => ({ ...phone, name: `phone at ${height}px`, height, safe: { top: 44, right: 0, bottom: 34, left: 0 } })),
  { name: 'landscape at 520px', width: 667, height: 520, tablet: false },
]
for (const size of startSizes) {
  test(`${size.name}: start a design and reopen its draft`, async ({ page }) => {
    await open(page, size, { draft: noPhoto })
    const plus = page.getByRole('button', { name: 'New design' })
    await expect(plus).toBeVisible({ timeout: 2000 })
    expect(await onScreen(plus)).toMatchObject(onScreenNow)
    await tapInPlace(page, plus)
    const field = page.getByRole('textbox', { name: 'What are we making?' })
    await field.fill('A cable clip')
    for (const name of ['A mount or bracket', 'Photo', 'Start', 'Close']) {
      expect(await onScreen(page.getByRole('button', { name, exact: true }))).toMatchObject(onScreenNow)
    }
    await page.getByRole('button', { name: 'Close', exact: true }).tap()
    await expect(plus).toBeFocused()
    await tapInPlace(page, plus)
    await expect(field).toHaveValue('A cable clip')
  })
}

const narrowPhone = { ...phone, name: 'narrow phone', width: 320, height: 568, safe: { top: 20, right: 0, bottom: 0, left: 0 } }
const safePhone = { ...phone, height: 761, safe: { top: 44, right: 0, bottom: 34, left: 0 } }
for (const [size, height, offset] of [[narrowPhone, 250, 0], [safePhone, 417, 0], [cutoutOnSide, 110, 0], [duo.closedOnSide, 168, 114], [duo.open, 417, 0]] as const) {
  test(`${size.name}: typing a new design keeps Close clear of the camera and Start above the keyboard`, async ({ page }) => {
    await installKeyboard(page)
    await open(page, size, { draft: noPhoto })
    await tapInPlace(page, page.getByRole('button', { name: 'New design' }))
    const field = page.getByRole('textbox', { name: 'What are we making?' })
    await field.fill('A clip')
    await keyboard(page, height, offset)
    const dialog = page.getByRole('dialog')
    const inReach = async (target: Locator) => {
      const box = (await target.boundingBox())!
      expect(box.y).toBeGreaterThanOrEqual(offset + (size.safe?.top ?? 0))
      expect(box.y + box.height).toBeLessThanOrEqual(offset + height)
      expect(await onScreen(target)).toMatchObject(onScreenNow)
    }
    const controls = async () => {
      await inReach(dialog.getByRole('button', { name: 'Close' }))
      await inReach(field)
      expect((await field.boundingBox())!.width).toBeGreaterThanOrEqual(120)
      await inReach(dialog.getByRole('button', { name: /^Photo/ }))
      await inReach(dialog.getByRole('button', { name: 'Start' }))
      await inReach(dialog.getByText(/AI service you chose/))
    }
    await controls()
    for (let i = 1; i <= 3; i++) {
      await dialog.locator('input[type=file]').setInputFiles({ name: `part-${i}.png`, mimeType: 'image/png', buffer: Buffer.from(draft.pictures[0].data, 'base64') })
      await expect(dialog.getByRole('button', { name: 'Remove photo' })).toHaveCount(i)
      await inReach(dialog.getByRole('button', { name: 'Remove photo' }).last())
      await field.focus()
      await controls()
    }
    await expect(dialog.getByText('Photo (3)')).toBeVisible()
    await controls()
  })
}

test('paired Designs puts two models on each phone shelf and opens Start from the free spot', async ({ page }) => {
  await open(page, phone, { chats: made.slice(0, 3) })
  const list = page.getByRole('list')
  const boxes = await list.getByRole('button').evaluateAll(rows => rows.map(row => row.getBoundingClientRect().toJSON()))
  expect(boxes[0].top).toBe(boxes[1].top)
  expect(boxes[0].right).toBe(boxes[1].left)
  expect(boxes[2].top).toBeGreaterThan(boxes[0].bottom)
  const room = page.getByRole('button', { name: 'Room for one more', exact: true })
  await expect(room).toHaveAccessibleDescription('Start a new design')
  await tapInPlace(page, room)
  const field = page.getByRole('textbox', { name: 'What are we making?' })
  await field.focus()
  await expect(field).toHaveCSS('outline-style', 'none')
  await expect(page.locator('dialog .composer')).toHaveCSS('outline-style', 'solid')
  await page.keyboard.press('Escape')
  await expect(room).toBeFocused()
})

test('the Start shelf runs edge to edge on a tablet while the writing stays centered', async ({ page }) => {
  const tablet = sizes[3]
  await open(page, tablet)
  await tapInPlace(page, page.getByRole('button', { name: 'New design' }))
  const shelf = page.locator('.start-ledge')
  await expect(shelf).toBeVisible()
  expect(await shelf.boundingBox()).toMatchObject({ x: 0, width: tablet.width })
  const bar = (await page.locator('dialog .composer').boundingBox())!
  expect(bar.width).toBeLessThanOrEqual(600)
  expect(bar.x + bar.width / 2).toBe(tablet.width / 2)
})

test('Designs loads visible previews from a capable Mac and keeps the other designs usable', async ({ page }) => {
  await open(page, phone, { chats: made, preview: draft.pictures[0].data })
  const list = page.getByRole('list')
  const first = list.getByRole('button', { name: 'Chat 1', exact: true })
  await expect.poll(() => first.locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1)
  const previews = () => page.evaluate(() => (window as unknown as { m3dCalls: string[] }).m3dCalls.filter(url => url.includes('/preview?')))
  await expect.poll(previews).toContain('m3dremote://localhost/api/v1/chats/chat-3/preview?v=0')
  expect(await previews()).not.toContain('m3dremote://localhost/api/v1/chats/chat-2/preview?v=0')
  expect(await previews()).not.toContain('m3dremote://localhost/api/v1/chats/chat-40/preview?v=0')
  expect(await downloads(page)).toEqual([])
  await expect(list.getByRole('button', { name: 'Chat 4', exact: true }).locator('.shelf-state')).toHaveText('Printed')
  await expect(list.getByRole('button', { name: 'Chat 5', exact: true }).locator('.shelf-state')).toHaveText('Building')
  const third = list.getByRole('button', { name: 'Chat 3', exact: true })
  await expect(third.getByRole('img')).toBeVisible()
  await expect(third.locator('img')).toHaveCount(0)
  await tapInPlace(page, third)
  await expect(page.getByRole('heading', { name: 'Chat 3', exact: true })).toBeVisible()
})

test('Designs shows a preview before export and removes it on refresh even with unchanged activity', async ({ page }) => {
  await open(page, phone, { chats: [{ ...chats[0], previewMs: 12 }], preview: draft.pictures[0].data })
  const list = page.getByRole('list')
  await expect(list.locator('img')).toHaveJSProperty('naturalWidth', 1)
  await page.evaluate(() => (window as unknown as { m3dDeletePreview(): void }).m3dDeletePreview())
  await tapInPlace(page, page.getByRole('button', { name: /^Refresh/ }))
  await expect(list.locator('img')).toHaveCount(0)
  await expect(list.getByRole('button', { name: 'Chat 1' })).toBeVisible()
})

test('Designs keeps a current preview through refresh without another download', async ({ page }) => {
  await open(page, phone, { chats: [{ ...made[0], previewMs: 12 }], preview: draft.pictures[0].data })
  const image = page.getByRole('list').locator('img')
  await expect(image).toHaveJSProperty('naturalWidth', 1)
  const current = await image.getAttribute('src')
  const calls = () => page.evaluate(() => (window as unknown as { m3dCalls: string[] }).m3dCalls)
  const reads = async () => (await calls()).filter(url => url.endsWith('/chats')).length
  const before = await reads()
  await tapInPlace(page, page.getByRole('button', { name: /^Refresh/ }))
  await expect.poll(reads).toBeGreaterThan(before)
  await expect(page.getByRole('button', { name: /^Refresh,/ })).toBeVisible()
  expect((await calls()).filter(url => url.includes('/chat-1/preview?'))).toHaveLength(1)
  await expect(image).toHaveAttribute('src', current!)
})

test('Designs rechecks a deleted image on an older Mac without preview timestamps', async ({ page }) => {
  await open(page, phone, { chats: [made[0]], preview: draft.pictures[0].data })
  const list = page.getByRole('list')
  await expect(list.locator('img')).toHaveJSProperty('naturalWidth', 1)
  await page.evaluate(() => (window as unknown as { m3dDeletePreview(): void }).m3dDeletePreview())
  await tapInPlace(page, page.getByRole('button', { name: /^Refresh/ }))
  await expect(list.locator('img')).toHaveCount(0)
  const calls = await page.evaluate(() => (window as unknown as { m3dCalls: string[] }).m3dCalls)
  expect(calls.filter(url => url.includes('/chat-1/preview?'))).toHaveLength(2)
})

test('Designs reuses the same preview when scrolling back', async ({ page }) => {
  await open(page, phone, { chats: made, preview: draft.pictures[0].data })
  const list = page.locator('.mobile-chats:visible')
  const first = list.getByRole('button', { name: 'Chat 1', exact: true })
  await expect(first.locator('img')).toHaveJSProperty('naturalWidth', 1)
  await swipeToTouch(page, list, list.getByRole('button', { name: 'Chat 14' }))
  await expect(first.locator('img')).toHaveCount(0)
  await swipeToTouch(page, list, first)
  await expect(first.locator('img')).toHaveJSProperty('naturalWidth', 1)
  const calls = await page.evaluate(() => (window as unknown as { m3dCalls: string[] }).m3dCalls)
  expect(calls.filter(url => url.includes('/chat-1/preview?'))).toHaveLength(1)
})

test('Designs reuses an unchanged preview after a trip to chat on the same connection', async ({ page }) => {
  await open(page, phone, { chats: [{ ...made[0], previewMs: 12 }], preview: draft.pictures[0].data })
  const image = page.getByRole('list').locator('img')
  await expect(image).toHaveJSProperty('naturalWidth', 1)
  await openChat(page)
  await tapInPlace(page, page.getByRole('button', { name: 'Designs', exact: true }))
  await expect(image).toHaveJSProperty('naturalWidth', 1)
  const calls = await page.evaluate(() => (window as unknown as { m3dCalls: string[] }).m3dCalls)
  expect(calls.filter(url => url.includes('/chat-1/preview?'))).toHaveLength(1)
})

test('Designs ignores late permission when the next Mac has no previews', async ({ page }) => {
  await open(page, phone, { chats: [made[0]], holdPreviewPermission: true })
  await page.waitForFunction(() => 'allowPreview' in window)
  await cut(page, true)
  await expect(page.getByText(/Mac offline/)).toBeVisible()
  await cut(page, false)
  const calls = () => page.evaluate(() => (window as unknown as { m3dCalls: string[] }).m3dCalls)
  await expect.poll(async () => (await calls()).filter(call => call === 'phone_requests').length).toBe(2)
  await page.evaluate(async () => {
    (window as unknown as { allowPreview(): void }).allowPreview()
    await new Promise(requestAnimationFrame)
    await new Promise(requestAnimationFrame)
  })
  expect((await calls()).filter(url => url.includes('/preview?'))).toEqual([])
  await tapInPlace(page, page.getByRole('button', { name: 'Chat 1', exact: true }))
  await expect(page.getByRole('heading', { name: 'Chat 1', exact: true })).toBeVisible()
})

test('a delayed preview cannot replace the one loaded after reconnecting', async ({ page }) => {
  await open(page, phone, { chats: [made[0]], preview: draft.pictures[0].data, holdPreview: true })
  await page.waitForFunction(() => 'releasePreview' in window)
  await cut(page, true)
  await expect(page.getByText(/Mac offline/)).toBeVisible()
  await cut(page, false)
  const image = page.getByRole('list').locator('img')
  await expect(image).toHaveJSProperty('naturalWidth', 1)
  const current = await image.getAttribute('src')
  await page.evaluate(async () => {
    (window as unknown as { releasePreview(): void }).releasePreview()
    await new Promise(requestAnimationFrame)
    await new Promise(requestAnimationFrame)
  })
  await expect(image).toHaveAttribute('src', current!)
})
