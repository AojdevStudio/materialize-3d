import { expect, type Page } from '@playwright/test'
import type { ProjectStatus } from '../../sidecar/src/protocol'
import type { ProjectFile } from './native-types'
import { asTheApp, expectOnlyAllowed, settle, test } from '../analytics/posthog.fixture'

/**
 * Usage data in the desktop window's production build, with the real posthog-js. Rust and the sidecar are faked inside
 * the page, as `sidecarMock.ts` fakes them for jsdom.
 */

const project = { id: '2026-12-15-clip', conversation: 1, title: 'Desk clip', createdMs: 1, model: { provider: 'anthropic', modelId: 'claude-opus-5-5' }, helper: null, roles: 0, engine: 'manifold' }
const model = { provider: 'anthropic', modelId: 'claude-opus-5-5', name: 'Opus 5.5' }
/** The part the agent built, in the project's folder. */
const part: ProjectFile = { rel: 'clip.stl', size: 84, modifiedMs: 2 }

/**
 * The project holds no part until a test calls `m3dBuild()`, which outlives a reload. Then its folder holds `part` and a
 * print file. With `m3d.fake.model` set in session storage, it holds `part` alone.
 */
type Setup = { project: typeof project; model: typeof model; part: ProjectFile }

function fakeDesktop(setup: Setup) {
  const built = () => sessionStorage.getItem('m3d.fake.built') === '1'
  // Only a model file, with no print file yet.
  const modelOnly = () => sessionStorage.getItem('m3d.fake.model') === '1'
  Object.assign(window, { m3dBuild: () => sessionStorage.setItem('m3d.fake.built', '1') })
  const status = (): Record<string, ProjectStatus> => ({
    [setup.project.id]: { running: false, printed: false, printFiles: built() ? 1 : 0, parts: built() ? 2 : modelOnly() ? 1 : 0, lastMs: 1 },
  })
  const size = (value: number) => ({ id: 'opening', label: 'Opening', path: ['opening'], unit: 'mm', min: 20, max: 60, step: 1, value })
  const sidecar: Record<string, () => unknown> = {
    'app.ping': () => ({ version: '0.4.0' }),
    'state.get': () => ({
      setup: { step: 'ready', done: true },
      settings: { model: setup.model, thinking: 'high', printer: { machine: 'Bambu Lab P2S 0.4 nozzle', process: '0.20mm Standard @BBL P2S', filament: 'Bambu PETG Basic @BBL P2S' } },
      projects: [setup.project],
      drafts: {},
      importBlocked: null,
    }),
    'models.list': () => [setup.model],
    'projects.status': status,
    'chat.open': () => ({
      project: setup.project.id, entries: [], running: false, waiting: null, turn: null, handoffs: [], seq: 1,
      ...JSON.parse(sessionStorage.getItem('m3d.fake.chat') ?? '{}'),
    }),
    'setup.check': () => [],
    'sizes.get': () => ({ sizes: [size(36)] }),
    'sizes.apply': () => ({ ok: true, sizes: [size(37)], files: [], checks: [], stale: [] }),
    'auth.status': () => [{ provider: 'anthropic', name: 'Anthropic', login: 'api_key', kinds: ['api_key', 'oauth'] }],
  }
  let callback = 1
  Object.assign(window, {
    __TAURI_INTERNALS__: {
      metadata: { currentWindow: { label: 'main' }, currentWebview: { windowLabel: 'main', label: 'main' } },
      transformCallback: () => callback++,
      unregisterCallback: () => {},
      convertFileSrc: (path: string, protocol = 'asset') => `${protocol}://localhost/${path}`,
      invoke: async (cmd: string, args: { method?: string }) => {
        if (cmd === 'plugin:event|listen') return callback++
        if (cmd === 'update_check') return { status: 'upToDate', currentVersion: '0.4.0' }
        if (cmd === 'studio_slicer') return { found: 'ready', version: '02.08.02.61' }
        if (cmd === 'studio_files') return built() || modelOnly() ? [setup.part] : []
        if (cmd === 'sidecar') return sidecar[args.method ?? '']?.() ?? null
        return null
      },
    },
  })
}

const setup: Setup = { project, model, part }
const ask = (page: Page) => page.getByRole('region', { name: 'Your first part is built. Help improve Materialize 3D?' })
const privacy = async (page: Page) => {
  await page.getByTestId('settings-open').click()
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Updates and privacy' }).click()
  return page.getByRole('switch', { name: 'Share usage data' })
}

// The Mac app's web view, as Safari names it, and never driven by a script.
test.use({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)' })
test.beforeEach(async ({ page }) => {
  await asTheApp(page)
  await page.addInitScript(fakeDesktop, setup)
})

test('technical details keep the latest step in view unless the reader scrolled up', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.addInitScript((model) => {
    sessionStorage.setItem('m3d.fake.chat', JSON.stringify({
      running: true,
      turn: { requestId: 'r1', model, engine: 'manifold', thinking: 'high', tools: ['write'], instructions: '', app: '0.4.0', startedMs: Date.now() },
      entries: [
        { id: 1, kind: 'user', text: 'Make a clip for the desk. '.repeat(100), images: [], files: [] },
        { id: 2, kind: 'assistant', model, text: '', calls: [{ id: 'c1', name: 'write', args: { path: 'clip.py' } }] },
      ],
    }))
  }, model)
  await page.goto('./')
  await page.getByRole('button', { name: 'All designs', exact: true }).click()
  await page.getByTitle(project.title).click()
  await page.getByRole('button', { name: 'Show work log' }).click()
  const list = page.getByTestId('messages')
  const filename = list.locator('summary').getByText('clip.py', { exact: true })
  const details = page.getByText('Show technical details')
  const gap = () => list.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)
  await expect(filename).toBeInViewport()
  await expect.poll(gap).toBeLessThanOrEqual(1)
  const height = await list.evaluate(el => el.clientHeight)
  await details.click()
  await expect.poll(() => list.evaluate(el => el.clientHeight)).toBeLessThan(height)
  await expect.poll(gap).toBeLessThanOrEqual(1)
  await expect(filename).toBeInViewport()

  await details.click()
  await expect.poll(() => list.evaluate(el => el.clientHeight)).toBe(height)
  // A height read forces layout before ResizeObserver restores the end. Scroll after that restoration.
  await list.evaluate(el => new Promise<void>(resolve => {
    const observer = new ResizeObserver(() => {
      observer.disconnect()
      resolve()
    })
    observer.observe(el)
  }))
  await expect.poll(gap).toBeLessThanOrEqual(1)
  await list.evaluate(el => { el.scrollTop = 120 })
  await expect(filename).not.toBeInViewport()
  await details.click()
  await expect.poll(() => list.evaluate(el => el.clientHeight)).toBeLessThan(height)
  await expect(filename).not.toBeInViewport()
  expect(await list.evaluate(el => [el.scrollTop, el.parentElement?.scrollTop, window.scrollY])).toEqual([120, 0, 0])
})

test('no request reaches PostHog before Share, through the start screen, a chat, the first built part, and Don\'t share', async ({ page, posthog }) => {
  await page.goto('./')
  await page.getByRole('button', { name: 'All designs', exact: true }).click()
  await page.getByTitle(project.title).click()
  await expect(page.getByRole('main', { name: 'Chat' })).toBeVisible()
  await expect(ask(page)).toBeHidden()

  // The agent builds the first part. The next status read finds it, and the bar asks.
  await page.evaluate(() => (window as unknown as { m3dBuild: () => void }).m3dBuild())
  await page.reload()
  await page.getByRole('button', { name: 'All designs', exact: true }).click()
  await page.getByTitle(project.title).click()
  await expect(ask(page)).toBeVisible()
  await page.screenshot({ path: test.info().outputPath('1-usage-bar.png') })

  await ask(page).getByRole('button', { name: "Don't share", exact: true }).click()
  await expect(ask(page)).toBeHidden()
  await expect(await privacy(page)).not.toBeChecked()
  await page.reload()
  await expect(page.getByRole('main', { name: 'Chat' })).toBeVisible()
  await expect(ask(page)).toBeHidden()
  await settle(page)
  expect(posthog.requests).toBe(0)
})

test('Share sends only the allowed fields, and Off stops new events and changes the id', async ({ page, posthog }) => {
  await page.addInitScript(() => sessionStorage.setItem('m3d.fake.built', '1'))
  await page.goto('./')
  await ask(page).getByRole('button', { name: 'Share', exact: true }).click()
  await expect(ask(page)).toBeHidden()
  const share = await privacy(page)
  await expect(share).toBeChecked()
  await page.reload()
  await expect(page.getByRole('main', { name: 'Chat' })).toBeVisible()
  await expect.poll(() => posthog.events.map(({ event, properties }) => [event, properties.screen])).toEqual([
    ['screen_viewed', 'settings'],
    ['app_opened', undefined],
    ['screen_viewed', 'start'],
  ])
  expectOnlyAllowed(posthog, 'desktop')
  const ids = new Set(posthog.events.map(({ properties }) => properties.distinct_id))
  expect(ids.size).toBe(1)

  await (await privacy(page)).uncheck()
  await settle(page)
  const atOff = posthog.requests
  await page.getByRole('button', { name: 'Done', exact: true }).click()
  await page.getByRole('button', { name: 'All designs', exact: true }).click()
  await page.getByTitle(project.title).click()
  await page.reload()
  await expect(page.getByRole('main', { name: 'Chat' })).toBeVisible()
  await expect(ask(page)).toBeHidden()
  await settle(page)
  expect(posthog.requests).toBe(atOff)

  await (await privacy(page)).check()
  await page.getByRole('button', { name: 'Done', exact: true }).click()
  await expect.poll(() => posthog.requests).toBeGreaterThan(atOff)
  const after = posthog.events[posthog.events.length - 1]
  expect(ids.has(after.properties.distinct_id)).toBe(false)
})

test('Share counts a size change without the size', async ({ page, posthog }) => {
  await page.addInitScript(() => sessionStorage.setItem('m3d.fake.model', '1'))
  await page.goto('./')
  await ask(page).getByRole('button', { name: 'Share', exact: true }).click()
  await page.getByTestId(`recent-${project.id}`).click()
  await page.getByRole('button', { name: 'Adjust the sizes' }).click()
  await page.getByRole('button', { name: 'Larger Opening' }).click()
  await expect.poll(() => posthog.events.filter(({ event }) => event === 'feature_used').map(({ properties }) => properties.feature)).toEqual(['size_changed'])
  expectOnlyAllowed(posthog, 'desktop')
  expect(JSON.stringify(posthog.events)).not.toMatch(/opening|\b3[67]\b mm/i)
})

/**
 * The agent builds an STL, with no print file, in a chat the person is not looking at. The relaunch lands on the start
 * screen and never opens that chat, yet the bar asks, and keeps asking in a new project.
 */
test('the bar asks after a part built in a chat the person never opened, from the start screen after a relaunch', async ({ page }) => {
  await page.goto('./')
  await page.getByRole('button', { name: 'All designs', exact: true }).click()
  await expect(page.getByRole('button', { name: 'New design' })).toBeVisible()
  await expect(ask(page)).toBeHidden()
  await page.evaluate(() => sessionStorage.setItem('m3d.fake.model', '1'))
  await page.reload()
  await expect(ask(page)).toBeVisible()
  await page.getByRole('button', { name: 'All designs', exact: true }).click()
  await page.getByRole('button', { name: 'New design' }).click()
  await expect(ask(page)).toBeVisible()
})

test('a full storage keeps the window up and the bar asking when the first part shows', async ({ page }) => {
  await page.addInitScript(() => {
    sessionStorage.setItem('m3d.fake.built', '1')
    const setItem = Storage.prototype.setItem
    Storage.prototype.setItem = function (key, value) {
      if (this === localStorage) throw new DOMException('The quota has been exceeded.', 'QuotaExceededError')
      setItem.call(this, key, value)
    }
  })
  await page.goto('./')
  await page.getByRole('button', { name: 'All designs', exact: true }).click()
  await expect(page.getByRole('button', { name: 'New design' })).toBeVisible()
  await expect(ask(page)).toBeVisible()
})

test('the new design sheet traps focus, keeps a draft on Escape and returns focus to the opener', async ({ page }) => {
  await page.goto('./')
  const opener = page.getByRole('button', { name: 'New design' })
  await opener.click()
  const sheet = page.getByRole('dialog', { name: 'New design' })
  const field = sheet.getByRole('textbox')
  await expect(field).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Shift+Tab')
  await expect(sheet.getByRole('button', { name: 'Replace a broken stove knob' })).toBeFocused()
  await sheet.getByText('Hold my phone upright').click()
  await expect(field).toHaveValue('Hold my phone upright')
  await expect(field).toBeFocused()
  await field.fill('Hold my phone upright at 70 degrees')
  // The button moves when the options open and close, and the focus stays on it.
  const options = sheet.getByRole('button', { name: 'Build options' })
  await options.focus()
  for (const open of ['true', 'false', 'true']) {
    await page.keyboard.press('Enter')
    await expect(options).toHaveAttribute('aria-expanded', open)
    await expect(options).toBeFocused()
  }
  await sheet.getByTestId('helper-picker').click()
  await page.keyboard.press('Escape')
  await expect(sheet.getByRole('menu')).toBeHidden()
  await expect(sheet).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(sheet).toBeHidden()
  await expect(opener).toBeFocused()
  await page.keyboard.press('Meta+n')
  await expect(field).toHaveValue('Hold my phone upright at 70 degrees')
  await sheet.getByRole('button', { name: 'Esc to close' }).click()
  await expect(opener).toBeFocused()
  await page.getByRole('button', { name: 'Settings' }).click()
  await expect(page.getByRole('heading', { name: 'Agents and models' })).toBeVisible()
  await page.keyboard.press('Meta+n')
  await expect(field).toHaveValue('Hold my phone upright at 70 degrees')
})

function svgPicture(width: number, height: number, fill: string) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="${width}" height="${height}" fill="${fill}"/></svg>`
  return 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64')
}

function stlBox(dx: number, dy: number, dz: number) {
  const v = [
    [0, 0, 0], [dx, 0, 0], [dx, dy, 0], [0, dy, 0],
    [0, 0, dz], [dx, 0, dz], [dx, dy, dz], [0, dy, dz],
  ]
  const faces = [
    [0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7],
    [0, 1, 5], [0, 5, 4], [2, 3, 7], [2, 7, 6],
    [0, 4, 7], [0, 7, 3], [1, 2, 6], [1, 6, 5],
  ]
  const body = faces.map(([a, b, c]) => `facet normal 0 0 0\nouter loop\nvertex ${v[a].join(' ')}\nvertex ${v[b].join(' ')}\nvertex ${v[c].join(' ')}\nendloop\nendfacet`).join('\n')
  return 'data:model/stl;base64,' + Buffer.from(`solid box\n${body}\nendsolid box\n`).toString('base64')
}

for (const [width, height] of [[1440, 900], [1024, 768]] as const) {
  test(`previews stay inside their tiles and never cover titles or buttons at ${width}x${height}`, async ({ page }) => {
    const assets = {
      tallPng: svgPicture(200, 1600, '#c7ddff'),
      widePng: svgPicture(1600, 200, '#ffd8b8'),
      isoPng: svgPicture(1200, 1200, '#d8f3dc'),
      tallStl: stlBox(12, 12, 140),
      wideStl: stlBox(140, 12, 12),
    }
    await page.setViewportSize({ width, height })
    await page.addInitScript(({ assets, model }) => {
      const mode = new URLSearchParams(location.search).get('preview') ?? 'tall-img'
      const projects = [
        { id: 'p0', conversation: 1, title: `Lead ${mode} design`, createdMs: 10, model, helper: null, roles: 0, engine: 'manifold' },
        { id: 'p1', conversation: 2, title: 'Tall part', createdMs: 9, model, helper: null, roles: 0, engine: 'manifold' },
        { id: 'p2', conversation: 3, title: 'Wide part', createdMs: 8, model, helper: null, roles: 0, engine: 'manifold' },
        { id: 'p3', conversation: 4, title: 'Isometric part', createdMs: 7, model, helper: null, roles: 0, engine: 'manifold' },
        { id: 'p4', conversation: 5, title: 'Missing part', createdMs: 6, model, helper: null, roles: 0, engine: 'manifold' },
        { id: 'p5', conversation: 6, title: 'Broken picture part', createdMs: 5, model, helper: null, roles: 0, engine: 'manifold' },
      ]
      const status = {
        p0: { running: false, printed: false, parts: 1, printFiles: 1, lastMs: 100 },
        p1: { running: false, printed: false, parts: 1, printFiles: 1, lastMs: 90 },
        p2: { running: false, printed: false, parts: 1, printFiles: 1, lastMs: 80 },
        p3: { running: true, printed: false, parts: 1, printFiles: 0, lastMs: 70 },
        p4: { running: false, printed: false, parts: 0, printFiles: 0, lastMs: 60 },
        p5: { running: false, printed: false, parts: 1, printFiles: 0, lastMs: 50 },
      }
      const nativeFetch = window.fetch
      window.fetch = (input, ...rest) => {
        const s = String(input)
        if (!s.startsWith('m3dfile:')) return nativeFetch(input, ...rest)
        if (s.includes('tall.stl')) return nativeFetch(assets.tallStl)
        if (s.includes('wide.stl')) return nativeFetch(assets.wideStl)
        return Promise.resolve(new Response(null, { status: 404 }))
      }
      const srcDesc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src')!
      Object.defineProperty(HTMLImageElement.prototype, 'src', {
        ...srcDesc,
        set(path: string) {
          if (!path.startsWith('m3dfile:')) return srcDesc.set!.call(this, path)
          const u = new URL(path)
          if (u.pathname.includes('broken.png')) return srcDesc.set!.call(this, 'data:image/png;base64,INVALID')
          if (u.pathname.includes('tall.png')) return srcDesc.set!.call(this, assets.tallPng)
          if (u.pathname.includes('wide.png')) return srcDesc.set!.call(this, assets.widePng)
          if (u.pathname.includes('preview.png')) return srcDesc.set!.call(this, assets.isoPng)
          return srcDesc.set!.call(this, path)
        },
      })
      const sidecar: Record<string, unknown> = {
        'app.ping': { version: '0.4.0' },
        'state.get': { setup: { step: 'ready', done: true }, settings: { model, thinking: 'high' }, projects, drafts: {}, importBlocked: null },
        'models.list': [model],
        'projects.status': status,
        'setup.check': [],
        'auth.status': [{ provider: 'anthropic', name: 'Anthropic', login: 'api_key', kinds: ['api_key', 'oauth'] }],
      }
      let cb = 1
      Object.assign(window, {
        __TAURI_INTERNALS__: {
          metadata: { currentWindow: { label: 'main' }, currentWebview: { windowLabel: 'main', label: 'main' } },
          transformCallback: () => cb++,
          unregisterCallback: () => {},
          invoke: async (cmd: string, args: { method?: string; project?: string }) => {
            if (cmd === 'plugin:event|listen') return cb++
            if (cmd === 'update_check') return { status: 'upToDate', currentVersion: '0.4.0' }
            if (cmd === 'studio_slicer') return { found: 'ready', version: '02.09.02.65' }
            if (cmd === 'sidecar') return sidecar[args.method ?? ''] ?? null
            if (cmd === 'studio_files') {
              const id = args.project
              if (id === 'p0') {
                const print = { rel: 'part.3mf', modifiedMs: 2, size: 8200, print: { printSeconds: 5400, filamentGrams: 64, filaments: ['PETG Basic'] } }
                if (mode === 'tall-img') return [{ rel: 'tall.png', modifiedMs: 1, size: 100 }, print]
                if (mode === 'wide-img') return [{ rel: 'wide.png', modifiedMs: 1, size: 100 }, print]
                if (mode === 'iso-img') return [{ rel: 'build/preview.png', modifiedMs: 1, size: 100 }, print]
                if (mode === 'tall-stl') return [{ rel: 'tall.stl', modifiedMs: 1, size: 100 }, print]
                if (mode === 'wide-stl') return [{ rel: 'wide.stl', modifiedMs: 1, size: 100 }, print]
                if (mode === 'missing-404') return [{ rel: 'broken.png', modifiedMs: 1, size: 100 }, print]
                return [print]
              }
              if (id === 'p1') return [{ rel: 'tall.png', modifiedMs: 1, size: 100 }]
              if (id === 'p2') return [{ rel: 'wide.png', modifiedMs: 1, size: 100 }]
              if (id === 'p3') return [{ rel: 'build/preview.png', modifiedMs: 1, size: 100 }]
              if (id === 'p5') return [{ rel: 'broken.png', modifiedMs: 1, size: 100 }]
              return []
            }
            return null
          },
        },
      })
    }, { assets, model })

    const checkContainment = async (label: string) => {
      const problems = await page.evaluate(() => {
        const overlaps = (a: DOMRect, b: DOMRect) => a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1
        const found: string[] = []
        for (const el of document.querySelectorAll('main, .studio-top')) {
          if (el.scrollWidth > el.clientWidth) found.push(`horizontal-overflow:${el.className}`)
        }
        for (const tile of document.querySelectorAll('.lead-design, .recent-chip')) {
          const box = tile.querySelector('.lead-part, .recent-part')
          const text = tile.querySelector('.lead-info, .recent-text')
          if (!box || !text) continue
          const br = box.getBoundingClientRect()
          const tr = text.getBoundingClientRect()
          if (overlaps(br, tr)) found.push(`box-overlaps-text:${tile.className}`)
          for (const child of box.querySelectorAll('.part-picture, .part-picture img, .part-isometric, .model-view, canvas')) {
            const cr = child.getBoundingClientRect()
            if (cr.left < br.left - 1 || cr.top < br.top - 1 || cr.right > br.right + 1 || cr.bottom > br.bottom + 1 || cr.width < 1 || cr.height < 1) {
              found.push(`child-out-of-bounds:${child.className || child.tagName}`)
            }
            if (overlaps(cr, tr)) found.push(`child-overlaps-text:${child.className || child.tagName}`)
          }
          if (tile.classList.contains('lead-design')) {
            for (const target of tile.querySelectorAll('.lead-info h1, .lead-info button')) {
              const r = target.getBoundingClientRect()
              const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
              if (!hit || !target.contains(hit)) found.push(`covered:${target.tagName}:${target.textContent}`)
            }
          }
        }
        for (const img of document.querySelectorAll('img')) {
          if (img.complete && img.naturalWidth === 0) found.push(`broken-img:${img.src}`)
        }
        return found
      })
      expect(problems, `${width}x${height} ${label}`).toEqual([])
    }

    for (const mode of ['tall-img', 'wide-img', 'iso-img', 'tall-stl', 'wide-stl', 'missing-none', 'missing-404'] as const) {
      await page.goto(`./?preview=${mode}`)
      if (mode === 'tall-img') await page.getByRole('button', { name: "Don't share" }).click()
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(`Lead ${mode} design`)
      if (mode.endsWith('stl')) {
        await expect(page.locator('.model-view[aria-busy=false] canvas')).toHaveCount(1)
        await expect(page.locator('canvas')).toHaveCount(1)
      } else if (mode === 'missing-none' || mode === 'missing-404') {
        await expect(page.locator('.lead-part[data-empty="true"]')).toHaveCount(1)
      } else {
        await expect(page.locator('.lead-part img')).toHaveCount(1)
      }
      await checkContainment(`home-${mode}`)
      if (mode === 'wide-stl') {
        // The system can take the drawing context back. The lead then shows what it has without the 3D view.
        await page.locator('canvas').evaluate((canvas: HTMLCanvasElement) => canvas.getContext('webgl2')!.getExtension('WEBGL_lose_context')!.loseContext())
        await expect(page.locator('.lead-part[data-empty="true"]')).toHaveCount(1)
        await expect(page.locator('canvas')).toHaveCount(0)
      }
    }

    await page.getByRole('button', { name: 'All designs' }).click()
    await expect(page.getByTitle('Tall part').locator('img')).toHaveCount(1)
    await expect(page.getByTitle('Broken picture part').locator('[data-empty="true"]')).toHaveCount(1)
    await checkContainment('library-grid')

    await page.getByRole('searchbox').fill('part')
    await expect(page.getByRole('status')).toHaveText('5 designs')
    await expect(page.getByTitle('Broken picture part').locator('[data-empty="true"]')).toHaveCount(1)
    await checkContainment('library-search')
  })
}
