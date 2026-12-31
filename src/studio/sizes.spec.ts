// Changing sizes in Chrome, on the production build with Rust and the sidecar faked: a last change is never lost, the
// part never shows a size it lacks, and the labels on it never cover each other.
import { expect } from '@playwright/test'
import { asTheApp, test } from '../analytics/posthog.fixture'

test.use({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)' })

/** A closed little part as wide as the plate, so the labels land where they do on the real hook. */
function partStl() {
  const [a, b, c, d] = [[-46, -27, 0], [46, 27, 0], [-46, 27, 74], [46, -27, 74]]
  const faces = [[a, c, b], [a, b, d], [a, d, c], [b, c, d]]
  const stl = Buffer.alloc(84 + 50 * faces.length)
  stl.writeUInt32LE(faces.length, 80)
  faces.forEach((face, f) => face.flat().forEach((value, i) => stl.writeFloatLE(value, 84 + 50 * f + 12 + 4 * i)))
  return `data:model/stl;base64,${stl.toString('base64')}`
}

async function boot(page: import('@playwright/test').Page, opts: { delayApply?: boolean; printOld?: boolean; longNames?: boolean; manyPoints?: boolean } = {}) {
  await asTheApp(page)
  await page.addInitScript(({ opts, stl }) => {
    const nativeFetch = window.fetch
    window.fetch = (input, ...rest) => nativeFetch(String(input).startsWith('m3dfile:') && String(input).includes('.stl') ? stl : input, ...rest)
    localStorage.setItem('materialize-3d.theme', 'light')
    localStorage.setItem('materialize-3d.usage', 'off')
    const lead = { provider: 'anthropic', modelId: 'claude-opus-5-5', name: 'Claude Opus 5.5' }
    const helper = { provider: 'openai-codex', modelId: 'gpt-6.1-sol', name: 'GPT 6.1 Sol', defaultHelper: true }
    const hookProject = {
      id: 'p-hook', conversation: 1, title: 'Your hook is ready', createdMs: 100, model: lead, helper, roles: 0, engine: 'manifold',
    }
    let currentOpening = 36
    let modelVersion = 60_000
    const printMs = opts.printOld ? 10_000 : 60_000
    const makeSizes = (openingVal: number) => {
      const half = openingVal / 2
      const opening = { id: 'opening', label: opts.longNames ? 'Inside opening of the under-desk headphone hook for a thick headband' : 'Opening', path: ['opening'], unit: 'mm', min: 20, max: 60, step: 1, points: [[-half, 0, 28], [half, 0, 28]], value: openingVal }
      const depth = { id: 'depth', label: 'Hook depth', path: ['depth'], unit: 'mm', min: 20, max: 70, step: 1, value: 40, ...(opts.manyPoints ? { points: [[0, -20, 27], [0, 20, 27]] } : {}) }
      const plate = { id: 'plate_len', label: 'Plate length', path: ['plate_len'], unit: 'mm', min: 60, max: 130, step: 2, value: 92, ...(opts.manyPoints ? { points: [[-46, 0, 30], [46, 0, 30]] } : {}) }
      return [opening, depth, plate]
    }
    const entries = [
      { id: 1, kind: 'user', text: 'A hook.', images: [], files: [] },
      { id: 4, kind: 'assistant', model: lead, text: 'It holds a headband up to 36 mm wide.', calls: [] },
    ]
    let callback = 1
    let releaseApply: (() => void) | null = null
    ;(window as unknown as { __releaseApply?: () => void; __applyCalls: unknown[] }).__applyCalls = []
    ;(window as unknown as { __releaseApply?: () => void }).__releaseApply = () => releaseApply?.()
    Object.assign(window, {
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: 'main' }, currentWebview: { windowLabel: 'main', label: 'main' } },
        transformCallback: () => callback++,
        unregisterCallback: () => {},
        invoke: async (cmd: string, args: { method?: string; params?: Record<string, unknown> }) => {
          if (cmd === 'plugin:event|listen') return callback++
          if (cmd === 'update_check') return { status: 'upToDate', currentVersion: '0.4.0' }
          if (cmd === 'studio_slicer') return { found: 'ready', version: '02.09.02.65' }
          if (cmd === 'studio_files') {
            const files: { rel: string; size: number; modifiedMs: number; print?: unknown }[] = [
              { rel: 'hook.stl', size: 51084, modifiedMs: modelVersion },
              { rel: 'params.json', size: 220, modifiedMs: modelVersion },
              { rel: 'sizes.json', size: 420, modifiedMs: modelVersion },
              { rel: 'guide.html', size: 100, modifiedMs: opts.printOld && currentOpening === 36 ? 60_000 : modelVersion },
            ]
            if (opts.printOld) {
              files.push({
                rel: 'print/hook.3mf',
                size: 8000,
                modifiedMs: currentOpening === 36 ? 60_000 : printMs,
                print: { printSeconds: 5400, filamentGrams: 45, filaments: ['PETG Basic'] },
              })
            }
            return files
          }
          if (cmd === 'sidecar') {
            const method = args.method ?? ''
            if (method === 'app.ping') return { version: '0.4.0' }
            if (method === 'state.get') {
              return {
                setup: { step: 'ready', done: true },
                settings: { model: lead, astra: true, thinking: 'high', printer: { machine: 'Bambu Lab P2S 0.4 nozzle', process: '0.20mm Standard @BBL P2S', filament: 'Bambu PETG Basic @BBL P2S' } },
                projects: [hookProject], drafts: {}, importBlocked: null,
              }
            }
            if (method === 'models.list') return [lead, helper]
            if (method === 'projects.status') return { 'p-hook': { running: false, printed: false, parts: 1, printFiles: opts.printOld ? 1 : 0, lastMs: 200 } }
            if (method === 'setup.check') return []
            if (method === 'auth.status') return [{ provider: 'anthropic', name: 'Anthropic', login: 'oauth', kinds: ['api_key', 'oauth'] }]
            if (method === 'chat.open') return { project: 'p-hook', entries, running: false, waiting: null, turn: null, handoffs: [], seq: 1 }
            if (method === 'sizes.get') return { sizes: makeSizes(currentOpening), ...(currentOpening !== 36 ? { resized: true as const } : {}) }
            if (method === 'sizes.apply') {
              const vals = (args.params?.values ?? {}) as Record<string, number>
              ;(window as unknown as { __applyCalls: unknown[] }).__applyCalls.push(vals)
              const finish = () => {
                if (typeof vals.opening === 'number') currentOpening = vals.opening
                modelVersion += 10_000
                return {
                  ok: true,
                  sizes: makeSizes(currentOpening),
                  files: [{ rel: 'hook.stl', size: 52100, modifiedMs: modelVersion }],
                  checks: ['check ok: 1 parts, no unplanned overlap above 1e-6 mm3'],
                  stale: ['print', 'guide'],
                }
              }
              if (opts.delayApply) {
                return await new Promise((resolve) => {
                  releaseApply = () => resolve(finish())
                })
              }
              return finish()
            }
          }
          return null
        },
      },
    })
  }, { opts, stl: partStl() })
}

async function openHook(page: import('@playwright/test').Page) {
  await page.goto('./')
  const dismiss = page.getByRole('button', { name: "Don't share", exact: true })
  if (await dismiss.isVisible().catch(() => false)) await dismiss.click()
  await page.getByTestId('recent-p-hook').click()
  await page.getByTestId('project-screen').waitFor()
  if (await dismiss.isVisible().catch(() => false)) await dismiss.click()
  await page.locator('.model-view[aria-busy=false] canvas').waitFor()
}

test('Close right after a step still builds that step', async ({ page }) => {
  await boot(page)
  await openHook(page)
  await page.getByRole('button', { name: 'Adjust the sizes' }).click()
  const panel = page.getByTestId('all-sizes-panel')
  await panel.waitFor()
  await panel.getByRole('button', { name: 'Larger Opening' }).click()
  await expect(panel.getByLabel('Opening in mm')).toHaveValue('37')
  await page.getByTestId('all-sizes-panel').getByRole('button', { name: 'Close' }).click()
  const calls = () => page.evaluate(() => (window as unknown as { __applyCalls: unknown[] }).__applyCalls)
  await expect.poll(calls).toEqual([{ opening: 37 }])
  await expect(page.getByTestId('size-pill-opening')).toHaveText('37 mm')
})

test('a second change made during a rebuild is built after Close', async ({ page }) => {
  await boot(page, { delayApply: true })
  await openHook(page)
  await page.getByTestId('size-pill-opening').click()
  const single = page.getByTestId('single-size-panel')
  await single.getByLabel('Opening in mm').fill('38')
  await single.getByLabel('Opening in mm').press('Enter')
  await page.getByTestId('size-stage-working').waitFor()
  await single.getByRole('button', { name: 'Larger Opening' }).click()
  await single.getByRole('button', { name: 'Larger Opening' }).click()
  await expect(page.getByTestId('size-pill-opening')).toContainText('40')
  await single.getByRole('button', { name: 'Close' }).click()
  const release = () => page.evaluate(() => (window as unknown as { __releaseApply: () => void }).__releaseApply())
  const calls = () => page.evaluate(() => (window as unknown as { __applyCalls: unknown[] }).__applyCalls)
  await release()
  await expect.poll(calls).toEqual([{ opening: 38 }, { opening: 40 }])
  await release()
  await expect(page.getByTestId('size-pill-opening')).toHaveText('40 mm')
})

test('print-ready after resize shows new size and outdated print', async ({ page }) => {
  await boot(page, { printOld: true })
  await openHook(page)
  await expect(page.getByRole('heading', { name: 'Print file ready' })).toBeVisible()
  await page.getByRole('button', { name: 'Adjust the sizes' }).click()
  const input = page.getByTestId('all-sizes-panel').getByLabel('Opening in mm')
  await input.fill('38')
  await input.press('Enter')
  await page.getByTestId('size-checks').waitFor()
  await page.getByTestId('all-sizes-panel').getByRole('button', { name: 'Close' }).click()
  const heading = await page.getByRole('heading', { level: 1 }).textContent()
  const pill = await page.getByTestId('size-pill-opening').textContent()
  expect(pill).toContain('38')
  expect(heading).toBe('Print file out of date')
  await expect(page.getByRole('button', { name: 'Open the old file' })).toBeVisible()
})

test('labels never cover each other at 1024x768', async ({ page }) => {
  await boot(page, { longNames: true, manyPoints: true })
  await page.setViewportSize({ width: 1024, height: 768 })
  await openHook(page)
  const boxes = await page.locator('.size-line-pill').evaluateAll((pills) =>
    pills.map((pill) => pill.getBoundingClientRect()).map(({ left, right, top, bottom }) => ({ left, right, top, bottom })),
  )
  expect(boxes).toHaveLength(3)
  for (const [i, a] of boxes.entries()) for (const b of boxes.slice(i + 1)) {
    expect(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top).toBe(true)
  }
  await page.getByRole('button', { name: 'Adjust the sizes' }).click()
  const save = await page.getByRole('button', { name: 'Save as a new version' }).boundingBox()
  expect(save!.y + save!.height).toBeLessThanOrEqual(768)
})
