// The project screen in Chrome, on the production build with Rust and the sidecar faked: what stays reachable on every
// tab, long text inside its column, and the drawing contexts quick tab switches use.
import { expect, test } from '@playwright/test'
import { asTheApp } from '../analytics/posthog.fixture'

const lead = { provider: 'anthropic', modelId: 'claude-opus-5-5', name: 'Opus 5.5' }
const project = { id: 'p-1', conversation: 1, title: 'Desk hook', createdMs: 1, model: lead, helper: null, roles: 0, engine: 'manifold' }

function triangleStl() {
  const b = Buffer.alloc(84 + 50)
  b.writeUInt32LE(1, 80)
  const values = [0, 0, 0, 0, 0, 0, 10, 0, 0, 0, 20, 30]
  values.forEach((v, i) => b.writeFloatLE(v, 84 + i * 4))
  return 'data:model/stl;base64,' + b.toString('base64')
}
const stl = triangleStl()

test.use({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)' })
test.beforeEach(async ({ page }) => {
  await asTheApp(page)
  await page.setViewportSize({ width: 1024, height: 768 })
  await page.addInitScript(({ stl, lead, project }) => {
    localStorage.setItem('materialize-3d.theme', 'light')
    localStorage.setItem('materialize-3d.usage', 'off')
    const scene = new URLSearchParams(location.search).get('scene') ?? 'normal'
    const longName = 'build/' + 'a'.repeat(180) + '.stl'
    const files = scene === 'no-slicer-print'
      ? [{ rel: 'part.stl', size: 100, modifiedMs: 1 }, { rel: 'print/part.3mf', size: 100, modifiedMs: 2, print: { printer: 'P2S', filaments: ['PLA'], layerHeightMm: 0.2 } }]
      : scene === 'stopped'
      ? [{ rel: 'part.stl', size: 100, modifiedMs: 2 }, { rel: 'guide.html', size: 100, modifiedMs: 1 }]
      : scene === 'refs-only'
      ? [{ rel: 'refs/theirs.3mf', size: 100, modifiedMs: 1 }]
      : scene === 'stale-print'
      ? [{ rel: 'print/old.3mf', size: 100, modifiedMs: 1, print: { printer: 'P2S', filaments: ['PLA'], layerHeightMm: 0.2, printSeconds: 60, filamentGrams: 2 } }, { rel: 'new.stl', size: 100, modifiedMs: 60_000 }]
      : scene === 'many-files'
        ? [
            { rel: 'new.stl', size: 100, modifiedMs: 8 },
            { rel: 'print/rev-a.3mf', size: 100, modifiedMs: 6 },
            { rel: 'print/rev-b.3mf', size: 100, modifiedMs: 7 },
            { rel: 'guide.html', size: 100, modifiedMs: 1 },
            { rel: 'guide-adapter.html', size: 100, modifiedMs: 2 },
            { rel: 'drawing-old.png', size: 100, modifiedMs: 3 },
            { rel: 'drawing-new.png', size: 100, modifiedMs: 4 },
            { rel: 'refs/theirs.3mf', size: 100, modifiedMs: 9 },
            { rel: 'refs/input.pdf', size: 100, modifiedMs: 10 },
          ]
        : scene === 'long-file'
          ? [{ rel: longName, size: 100, modifiedMs: 2 }]
          : [{ rel: 'part.stl', size: 100, modifiedMs: 2 }]
    const entries = scene === 'refs-only'
      ? [{ id: 1, kind: 'user', text: 'Use the attached 3MF as a reference', images: [], files: ['refs/theirs.3mf'] }, { id: 2, kind: 'assistant', model: lead, text: 'What would you like me to change?', calls: [] }]
      : scene === 'stale-checks'
      ? [
          { id: 1, kind: 'user', text: 'Build version one', images: [], files: [] },
          { id: 2, kind: 'assistant', model: lead, text: '', calls: [{ id: 'c1', name: 'run', args: { args: ['run', 'python', 'v1.py'] } }] },
          { id: 3, kind: 'tool', callId: 'c1', name: 'run', text: 'hook WT yes NM ok genus 0 size 10.00 x 20.00 x 30.00\ncheck ok: 1 parts, no unplanned overlap above 1e-6 mm3', failed: false },
          { id: 4, kind: 'assistant', model: lead, text: 'Version one is checked.', calls: [] },
          { id: 5, kind: 'user', text: 'Build version two', images: [], files: [] },
          { id: 6, kind: 'assistant', model: lead, text: '', calls: [{ id: 'c2', name: 'run', args: { args: ['run', 'python', 'v2.py'] } }] },
          { id: 7, kind: 'tool', callId: 'c2', name: 'run', text: 'Wrote part.stl; no geometry check was run.', failed: false },
          { id: 8, kind: 'assistant', model: lead, text: 'Version two is ready.', calls: [] },
        ]
      : scene === 'long-answer'
        ? [{ id: 1, kind: 'user', text: 'Build', images: [], files: [] }, { id: 2, kind: 'assistant', model: lead, text: 'a'.repeat(500), calls: [] }]
        : [{ id: 1, kind: 'user', text: 'Build', images: [], files: [] }, { id: 2, kind: 'assistant', model: lead, text: 'The part is ready.', calls: [] }]
    const nativeFetch = window.fetch
    window.fetch = (input, ...rest) => String(input).startsWith('m3dfile:') && String(input).includes('.stl')
      ? nativeFetch(stl)
      : String(input).startsWith('m3dfile:')
        ? Promise.resolve(new Response('no preview', { status: 404 }))
        : nativeFetch(input, ...rest)
    const sidecar: Record<string, unknown> = {
      'app.ping': { version: '0.4.0' },
      'state.get': { setup: { step: 'ready', done: true }, settings: { model: lead, thinking: 'high', printer: null }, projects: [project], drafts: {}, importBlocked: null },
      'models.list': [lead],
      'projects.status': { [project.id]: { running: false, printed: false, parts: scene === 'refs-only' ? 0 : 1, printFiles: ['stale-print', 'no-slicer-print'].includes(scene) ? 1 : scene === 'many-files' ? 2 : 0, lastMs: 2 } },
      'setup.check': [],
      'auth.status': [{ provider: 'anthropic', name: 'Anthropic', login: 'oauth', kinds: ['oauth'] }],
      'chat.open': { project: project.id, entries, running: false, waiting: scene === 'stopped' ? { kind: 'error', detail: 'The build script exited with code 1.', fix: 'Try again' } : null, turn: null, handoffs: [], seq: 1 },
    }
    let callback = 1
    Object.assign(window, { __TAURI_INTERNALS__: {
      metadata: { currentWindow: { label: 'main' }, currentWebview: { windowLabel: 'main', label: 'main' } },
      transformCallback: () => callback++, unregisterCallback: () => {},
      invoke: async (cmd: string, args: { method?: string }) => {
        if (cmd === 'plugin:event|listen') return callback++
        if (cmd === 'update_check') return { status: 'upToDate', currentVersion: '0.4.0' }
        if (cmd === 'studio_slicer') return scene === 'no-slicer-print' ? { found: 'none' } : { found: 'ready', version: '02.09.02.65' }
        if (cmd === 'sidecar') return sidecar[args.method ?? ''] ?? null
        if (cmd === 'studio_files') return files
        return null
      },
    } })
  }, { stl, lead, project })
})

async function openProject(page: import('@playwright/test').Page, scene: string) {
  await page.goto('./?scene=' + scene)
  await page.getByTestId('recent-p-1').click()
  await page.getByTestId('project-screen').waitFor()
}

test('reference-only projects keep Files reachable', async ({ page }) => {
  await openProject(page, 'refs-only')
  await expect(page.getByTestId('files-tab')).toBeVisible()
  await page.getByTestId('files-tab').click()
  await expect(page.getByText('refs/theirs.3mf', { exact: true })).toBeVisible()
})

test('print ready keeps the missing-slicer problem and fix visible', async ({ page }) => {
  await openProject(page, 'no-slicer-print')
  await expect(page.getByText('No slicer found', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Fix in setup' })).toBeVisible()
})

for (const tab of ['guide', 'files'] as const) test(`stopped build keeps retry visible on ${tab}`, async ({ page }) => {
  await openProject(page, 'stopped')
  await page.getByTestId(`${tab}-tab`).click()
  await expect(page.getByRole('button', { name: 'Try again', exact: true })).toBeVisible()
  // The message takes its own height only, and the guide or file keeps the rest of the window.
  const room = await page.locator(tab === 'guide' ? '.guide-frame-wrap' : '.file-preview-wrap').boundingBox()
  expect(room?.height).toBeGreaterThan(300)
})

test('a newer model is not presented as an older print file ready', async ({ page }) => {
  await openProject(page, 'stale-print')
  await expect(page.getByRole('heading', { name: 'Print file out of date', exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Print file ready', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Make new print file' })).toBeVisible()
  await page.getByTestId('conversation-tab').click()
  await expect(page.getByRole('button', { name: 'Make new print file' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Open in Bambu Studio' })).toHaveCount(0)
})

test('checks from version one disappear after version two builds without checks', async ({ page }) => {
  await openProject(page, 'stale-checks')
  await expect(page.getByText('Version two is ready.', { exact: true })).toBeVisible()
  await expect(page.getByText('One solid, closed part', { exact: true })).toHaveCount(0)
  await expect(page.getByText(/Checked size/)).toHaveCount(0)
})

test('a long file name stays inside the preview at 1024px', async ({ page }) => {
  await openProject(page, 'long-file')
  await page.getByTestId('files-tab').click()
  const caption = page.locator('.file-preview-caption strong')
  await caption.waitFor()
  const m = await caption.evaluate(el => { const r = el.getBoundingClientRect(); const p = el.parentElement!.getBoundingClientRect(); return { left: r.left, right: r.right, parentLeft: p.left, parentRight: p.right } })
  expect(m.left).toBeGreaterThanOrEqual(m.parentLeft)
  expect(m.right).toBeLessThanOrEqual(m.parentRight)
})

test('a long unbroken answer wraps inside its column', async ({ page }) => {
  await openProject(page, 'long-answer')
  const answer = page.locator('.stage-subtitle')
  await answer.waitFor()
  const m = await answer.evaluate(el => ({ client: el.clientWidth, scroll: el.scrollWidth }))
  expect(m.scroll).toBeLessThanOrEqual(m.client + 1)
})

test('rapid model/conversation switches do not exhaust WebGL contexts', async ({ page }) => {
  const messages: string[] = []
  page.on('console', msg => { if (/WebGL|context|THREE/i.test(msg.text())) messages.push(msg.type() + ': ' + msg.text()) })
  await openProject(page, 'normal')
  await page.locator('.model-view[aria-busy=false] canvas').waitFor()
  for (let i = 0; i < 30; i++) {
    await page.getByTestId('conversation-tab').click()
    await page.locator('.model-view').waitFor()
    await page.getByTestId('model-tab').click()
    await page.locator('.model-view').waitFor()
  }
  expect(messages.filter(x => /Too many active|context lost|could not start/i.test(x))).toEqual([])
})

test('all file kinds, own 3MF, multiple prints, guides and drawings remain reachable', async ({ page }) => {
  await openProject(page, 'many-files')
  await page.getByTestId('files-tab').click()
  const list = page.getByTestId('files-list')
  for (const rel of ['print/rev-a.3mf', 'print/rev-b.3mf', 'guide.html', 'guide-adapter.html', 'drawing-old.png', 'drawing-new.png', 'refs/theirs.3mf', 'refs/input.pdf']) await expect(list.getByText(rel, { exact: true })).toBeVisible()
  await list.getByText('refs/theirs.3mf', { exact: true }).click()
  await expect(page.getByRole('button', { name: 'Open in Bambu Studio' })).toBeVisible()
  await expect(page.getByTestId('pop-out')).toBeVisible()
})
