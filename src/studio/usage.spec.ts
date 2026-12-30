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
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Privacy' }).click()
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
  await page.getByRole('button', { name: 'Close', exact: true }).click()
  await page.getByRole('button', { name: 'All designs', exact: true }).click()
  await page.getByTitle(project.title).click()
  await page.reload()
  await expect(page.getByRole('main', { name: 'Chat' })).toBeVisible()
  await expect(ask(page)).toBeHidden()
  await settle(page)
  expect(posthog.requests).toBe(atOff)

  await (await privacy(page)).check()
  await page.getByRole('button', { name: 'Close', exact: true }).click()
  await expect.poll(() => posthog.requests).toBeGreaterThan(atOff)
  const after = posthog.events[posthog.events.length - 1]
  expect(ids.has(after.properties.distinct_id)).toBe(false)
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
  await sheet.getByRole('button', { name: 'Build options' }).click()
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
})
