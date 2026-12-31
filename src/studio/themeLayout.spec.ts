// Dark mode tokens, WCAG AA text contrast in dark mode, real build/preview.png dark treatment,
// and 1024x768 smallest-window layout checks (no overflow, clipping, or covered controls).
import { expect } from '@playwright/test'
import { asTheApp, test } from '../analytics/posthog.fixture'

test.use({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)' })

function hookStl() {
  const [a, b, c, d] = [[-46, -27, 0], [46, 27, 0], [-46, 27, 59], [46, -27, 59]]
  const faces = [[a, c, b], [a, b, d], [a, d, c], [b, c, d]]
  const buf = Buffer.alloc(84 + 50 * faces.length)
  buf.writeUInt32LE(faces.length, 80)
  faces.forEach((face, f) => face.flat().forEach((v, i) => buf.writeFloatLE(v, 84 + 50 * f + 12 + 4 * i)))
  return `data:model/stl;base64,${buf.toString('base64')}`
}

// 1x1 opaque white RGB PNG matching the white background of m3d.py's build/preview.png.
const whitePreviewPng =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC'

const stlUrl = hookStl()

async function bootStudio(
  page: import('@playwright/test').Page,
  opts: {
    theme: 'light' | 'dark'
    width: number
    height: number
    notices?: boolean
    longText?: boolean
    compareError?: boolean
    manyVersions?: boolean
    setup?: boolean
    updateFlow?: 'availableThenDownloading'
  },
) {
  await asTheApp(page)
  await page.setViewportSize({ width: opts.width, height: opts.height })
  await page.addInitScript(
    ({ opts, stlUrl, whitePreviewPng }) => {
      localStorage.setItem('materialize-3d.theme', opts.theme)
      if (!opts.notices) localStorage.setItem('m3d.analytics.consent', '0')
      else localStorage.setItem('m3d.analytics.partBuilt', '1')

      const lead = { provider: 'anthropic', modelId: 'claude-opus-5-5', name: 'Claude Opus 5.5' }
      const sonnet = { provider: 'anthropic', modelId: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5' }
      const helper = { provider: 'openai-codex', modelId: 'gpt-6.1-sol', name: 'GPT 6.1 Sol', defaultHelper: true }
      const P2S = { machine: 'Bambu Lab P2S 0.4 nozzle', process: '0.20mm Standard @BBL P2S', filament: 'Bambu PETG Basic @BBL P2S' }
      const printers = [
        {
          printer: 'Bambu Lab P2S',
          plates: ['Textured PEI Plate', 'Supertack Plate'],
          defaultPlate: 'Textured PEI Plate',
          nozzles: [{ nozzle: '0.4', ...P2S, processes: [P2S.process], filaments: [P2S.filament] }],
        },
      ]
      const longTitle = opts.longText
        ? 'Under-desk headphone hook with reinforced chamfered gusset and extra wide studio band support'
        : 'Under-desk headphone hook'
      const projects = [
        { id: 'p-1', conversation: 1, title: longTitle, createdMs: 500, model: lead, helper, roles: 0, engine: 'manifold' },
        { id: 'p-2', conversation: 2, title: 'Pantry spice riser', createdMs: 400, model: lead, helper: null, roles: 0, engine: 'manifold' },
        { id: 'p-3', conversation: 3, title: 'Twist herb planter', createdMs: 300, model: lead, helper: null, roles: 0, engine: 'manifold' },
        { id: 'p-4', conversation: 4, title: 'Desk phone stand', createdMs: 200, model: lead, helper: null, roles: 0, engine: 'manifold' },
        { id: 'p-5', conversation: 5, title: 'Stove knob', createdMs: 100, model: lead, helper: null, roles: 0, engine: 'manifold' },
      ]
      const status = {
        'p-1': { running: false, printed: false, parts: 1, printFiles: 0, lastMs: 500 },
        'p-2': { running: true, printed: false, parts: 1, printFiles: 0, lastMs: 400 },
        'p-3': { running: false, printed: true, parts: 1, printFiles: 1, lastMs: 300 },
        'p-4': { running: false, printed: false, parts: 1, printFiles: 0, lastMs: 200 },
        'p-5': { running: false, printed: false, parts: 0, printFiles: 0, lastMs: 100 },
      }
      const sizes = [
        { id: 'opening', label: 'Opening', path: ['hook', 'opening'], unit: 'mm', min: 20, max: 60, step: 1, points: [[-18, 0, 28], [18, 0, 28]], value: 36 },
        { id: 'depth', label: 'Hook depth', path: ['hook', 'depth'], unit: 'mm', min: 20, max: 70, step: 1, value: 40 },
        { id: 'plate_len', label: 'Plate length', path: ['hook', 'plate_len'], unit: 'mm', min: 60, max: 130, step: 2, value: 92 },
        { id: 'plate_w', label: 'Plate width', path: ['hook', 'plate_w'], unit: 'mm', min: 36, max: 80, step: 2, value: 54 },
        { id: 'holes', label: 'Screw holes', path: ['hook', 'holes'], unit: 'mm', min: 3, max: 6, step: 0.5, value: 4 },
      ]
      let currentSizes = sizes.map((s) => ({ ...s }))

      const versionCount = opts.manyVersions ? 16 : 3
      const versions = Array.from({ length: versionCount }, (_, i) => ({
        number: i + 1,
        createdMs: (i + 1) * 1000,
        source: i % 2 === 0 ? 'turn' : 'sizes',
        label: opts.longText
          ? `Iteration ${i + 1} with reinforced gusset and extra wide studio headband clearance`
          : `Version ${i + 1}, ${28 + i * 4} mm`,
        prompt: i === versionCount - 1 ? 'Make it wide enough for two pairs of studio headphones' : undefined,
        assistantEntryId: i === 0 ? 2 : i === 1 ? 4 : undefined,
        modelRel: 'hook.stl',
        previewRel: 'build/preview.png',
        hasPrint: false,
        printOutdated: false,
        sizes: sizes.map((s) => ({ id: s.id, label: s.label, value: s.id === 'opening' ? 28 + i * 2 : s.value, unit: s.unit })),
        checks: ['check ok: 1 parts, no unplanned overlap above 1e-6 mm3'],
        fingerprint: `fp-${i + 1}`,
      }))

      const longAnswer = opts.longText
        ? 'Your hook is ready. ' + 'superlongunbrokenmeasurementidentifier_92x54x59mm_reinforced_headband_clearance_'.repeat(3)
        : 'It screws up under your desk and holds a headband up to 36 mm wide.'
      const entries = [
        { id: 1, kind: 'user', text: 'A hook that screws under my desk.', images: [], files: [] },
        { id: 2, kind: 'assistant', model: lead, text: longAnswer, calls: [{ id: 'c1', name: 'run', args: { args: ['run', 'python', 'build/model.py'] } }] },
        { id: 3, kind: 'tool', callId: 'c1', name: 'run', text: 'hook WT yes NM ok genus 0 size 92.00 x 54.00 x 59.00\ncheck ok: 1 parts, no unplanned overlap above 1e-6 mm3', failed: false },
      ]
      const handoffs = [{ id: 'h1', model: helper, task: 'Check the screw holes', state: 'done', result: '14 mm of material on every side.', steps: 2 }]

      const nativeFetch = window.fetch
      window.fetch = (input, ...rest) => {
        const u = String(input)
        if (u.startsWith('m3dfile:') && u.includes('.stl')) return nativeFetch(stlUrl)
        if (u.startsWith('m3dfile:') && u.includes('preview.png')) return nativeFetch(whitePreviewPng)
        return nativeFetch(input, ...rest)
      }
      const imgSrc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src')!
      Object.defineProperty(HTMLImageElement.prototype, 'src', {
        get() { return imgSrc.get!.call(this) },
        set(value: string) {
          if (typeof value === 'string' && value.startsWith('m3dfile:') && value.includes('preview.png')) {
            imgSrc.set!.call(this, whitePreviewPng)
            return
          }
          imgSrc.set!.call(this, value)
        },
      })

      const qrSvg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 21 21"><rect width="21" height="21" fill="#fff"/><rect x="2" y="2" width="6" height="6" fill="#000"/></svg>'
      let cb = 1
      let updateCheckCalls = 0
      const callbacks = new Map<number, (event: { payload: unknown }) => void>()
      const listeners = new Map<number, { event: string; fn: (event: { payload: unknown }) => void }>()
      const emit = (event: string, payload: unknown) => {
        for (const l of listeners.values()) {
          if (l.event === event) l.fn({ payload })
        }
      }
      Object.assign(window, {
        __TAURI_INTERNALS__: {
          metadata: { currentWindow: { label: 'main' }, currentWebview: { windowLabel: 'main', label: 'main' } },
          transformCallback: (fn: (event: { payload: unknown }) => void) => {
            const id = cb++
            callbacks.set(id, fn)
            return id
          },
          unregisterCallback: (id: number) => {
            callbacks.delete(id)
          },
          invoke: async (cmd: string, args: { event?: string; handler?: number; method?: string; params?: Record<string, unknown>; project?: string }) => {
            if (cmd === 'plugin:event|listen') {
              const id = cb++
              const fn = args.handler !== undefined ? callbacks.get(args.handler) : undefined
              if (fn && args.event) listeners.set(id, { event: args.event, fn })
              return id
            }
            if (cmd === 'plugin:event|unlisten') {
              if (args.handler !== undefined) listeners.delete(args.handler)
              return null
            }
            if (cmd === 'update_check') {
              updateCheckCalls++
              if (opts.updateFlow === 'availableThenDownloading') {
                if (updateCheckCalls === 1) {
                  return {
                    status: 'available',
                    version: '0.5.0',
                    currentVersion: '0.4.0',
                    packageId: 'pkg-050',
                    notes: '- Approved dark mode and 1024x768 layout',
                  }
                }
                setTimeout(() => emit('update:progress', { downloaded: 35, total: 100 }), 25)
                return await new Promise(() => {})
              }
              return { status: 'upToDate', currentVersion: '0.4.0' }
            }
            if (cmd === 'studio_slicer') return { found: 'ready', version: '02.09.02.65' }
            if (cmd === 'studio_printers') return printers
            if (cmd === 'bambu_last_used') return { printer: 'Bambu Lab P2S', nozzle: '0.4', machine: { name: P2S.machine, system: P2S.machine }, process: { name: P2S.process, system: P2S.process }, filament: { name: P2S.filament, system: P2S.filament }, plate: 'Textured PEI Plate' }
            if (cmd === 'studio_projects_folder') return '/Users/aojadmin/Documents/Materialize 3D/very-long-workspace-folder-name-for-narrow-windows'
            if (cmd === 'studio_files') {
              if (args.project === 'p-5') return []
              return [
                { rel: 'hook.stl', size: 91884, modifiedMs: 2000 },
                { rel: 'build/preview.png', size: 27472, modifiedMs: 2000 },
                { rel: 'guide.html', size: 42000, modifiedMs: 2000 },
                { rel: 'params.json', size: 270, modifiedMs: 2000 },
                { rel: 'build/model.py', size: 4052, modifiedMs: 2000 },
              ]
            }
            if (cmd === 'sidecar') {
              const m = args.method ?? ''
              if (m === 'app.ping') return { version: '0.4.0' }
              if (m === 'drafts.set') return { rev: 1 }
              if (m === 'state.get') {
                return {
                  setup: { step: opts.setup ? 'welcome' : 'ready', done: !opts.setup },
                  settings: { model: lead, astra: true, thinking: 'high', printer: { ...P2S, plate: 'Textured PEI Plate' } },
                  projects,
                  drafts: {},
                  importBlocked: null,
                }
              }
              if (m === 'models.list') return [lead, sonnet, helper]
              if (m === 'projects.status') return status
              if (m === 'setup.tools') return { uv: '0.9.2', python: '3.12.1' }
              if (m === 'setup.check') return []
              if (m === 'auth.status') {
                return [
                  { provider: 'anthropic', name: 'Anthropic', login: opts.setup ? null : 'oauth', kinds: ['oauth', 'api_key'] },
                  { provider: 'openai-codex', name: 'ChatGPT', login: opts.setup ? null : 'oauth', kinds: ['oauth'] },
                ]
              }
              if (m === 'chat.open') {
                return { project: args.params?.project ?? 'p-1', entries, running: false, waiting: null, turn: null, handoffs, seq: 1 }
              }
              if (m === 'sizes.get') return { sizes: currentSizes }
              if (m === 'sizes.apply') {
                const vals = (args.params?.values ?? {}) as Record<string, number>
                currentSizes = currentSizes.map((s) => (typeof vals[s.id] === 'number' ? { ...s, value: vals[s.id] } : s))
                return {
                  ok: true,
                  sizes: currentSizes,
                  files: [{ rel: 'hook.stl', size: 92100, modifiedMs: 3000 }],
                  checks: ['check ok: 1 parts, no unplanned overlap above 1e-6 mm3', 'fit Your 30 mm headband still fits'],
                  stale: [],
                }
              }
              if (m === 'versions.list') return { versions, current: versionCount, unsaved: false }
              if (m === 'versions.restore' && opts.compareError) throw new Error('Could not restore version 15 while another task holds the folder.')
              if (m === 'mobile.pair') return { kind: 'ready', url: 'https://example.ts.net/pair?code=1', svg: qrSvg, expiresMs: Date.now() + 240_000 }
              if (m === 'mobile.devices') return [{ id: 'd1', name: 'iPhone', pairedMs: Date.UTC(2026, 11, 15, 18), connected: true }]
            }
            return null
          },
        },
      })
    },
    { opts, stlUrl, whitePreviewPng },
  )
}

/** Measures WCAG 2.1 contrast for every visible text-bearing element on screen against its effective opaque background. */
async function checkDarkContrast(page: import('@playwright/test').Page, screenName: string) {
  const failures = await page.evaluate(() => {
    const parse = (color: string): [number, number, number, number] | null => {
      const m = color.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/)
      if (!m) return null
      return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])]
    }
    const over = (fg: [number, number, number, number], bg: [number, number, number]): [number, number, number] => {
      const a = fg[3]
      return [
        Math.round(fg[0] * a + bg[0] * (1 - a)),
        Math.round(fg[1] * a + bg[1] * (1 - a)),
        Math.round(fg[2] * a + bg[2] * (1 - a)),
      ]
    }
    const effectiveBg = (el: Element): [number, number, number] => {
      const layers: [number, number, number, number][] = []
      let cur: Element | null = el
      while (cur) {
        const parsed = parse(getComputedStyle(cur).backgroundColor)
        if (parsed && parsed[3] > 0) layers.push(parsed)
        cur = cur.parentElement
      }
      let bg: [number, number, number] = [0, 0, 0]
      for (let i = layers.length - 1; i >= 0; i--) bg = over(layers[i]!, bg)
      return bg
    }
    const lum = ([r, g, b]: [number, number, number]) => {
      const [rl, gl, bl] = [r, g, b].map((c) => {
        const s = c / 255
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
      })
      return 0.2126 * rl! + 0.7152 * gl! + 0.0722 * bl!
    }
    const ratio = (a: [number, number, number], b: [number, number, number]) => {
      const l1 = lum(a)
      const l2 = lum(b)
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
    }
    const bad: string[] = []
    for (const el of document.querySelectorAll('*')) {
      if (!(el instanceof HTMLElement)) continue
      if (el.closest('.sr-only, [hidden], [aria-hidden="true"]')) continue
      if (el.matches(':disabled') || el.closest(':disabled')) continue
      const style = getComputedStyle(el)
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) < 0.9) continue
      const rect = el.getBoundingClientRect()
      if (rect.width < 2 || rect.height < 2) continue
      const directText = [...el.childNodes]
        .filter((n) => n.nodeType === Node.TEXT_NODE)
        .map((n) => n.textContent?.trim() ?? '')
        .join('')
      if (!directText) continue
      const fgParsed = parse(style.color)
      if (!fgParsed) continue
      const bg = effectiveBg(el)
      const fg = over(fgParsed, bg)
      const size = parseFloat(style.fontSize)
      const weight = Number(style.fontWeight) || 400
      const large = size >= 24 || (size >= 18.66 && weight >= 700)
      const minRatio = large ? 3.0 : 4.5
      const cr = ratio(fg, bg)
      if (cr < minRatio) {
        bad.push(`${el.tagName}.${el.className} "${directText.slice(0, 30)}": ${cr.toFixed(2)} < ${minRatio} (fg=${fg.join(',')} bg=${bg.join(',')})`)
      }
    }
    return bad
  })
  expect(failures, `WCAG AA contrast in dark mode (${screenName})`).toEqual([])
}

/** Verifies top-bar children never collide and no primary layout container overflows horizontally. */
async function checkSmallLayout(page: import('@playwright/test').Page, screenName: string, mustBeReachable: string[] = []) {
  const problems = await page.evaluate((selectors) => {
    const found: string[] = []
    const vw = window.innerWidth
    const vh = window.innerHeight
    const overlaps = (a: DOMRect, b: DOMRect) => a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1

    for (const el of document.querySelectorAll('.studio-top, .project-shell, .stage-grid, .project-compare, .compare-header, .compare-footer, .settings-view')) {
      if (el.scrollWidth > el.clientWidth + 1) found.push(`h-overflow:${el.className}(${el.scrollWidth}>${el.clientWidth})`)
    }

    const top = document.querySelector('.studio-top')
    if (top) {
      const items = [...top.children].filter((el) => {
        const r = el.getBoundingClientRect()
        return r.width > 0 && r.height > 0 && getComputedStyle(el).display !== 'none'
      })
      for (let i = 0; i < items.length; i++) {
        const a = items[i]!.getBoundingClientRect()
        if (a.left < -1 || a.right > vw + 1) found.push(`topbar-oob:${items[i]!.className}`)
        for (let j = i + 1; j < items.length; j++) {
          const b = items[j]!.getBoundingClientRect()
          if (overlaps(a, b)) found.push(`topbar-overlap:${items[i]!.className}<->${items[j]!.className}`)
        }
      }
    }

    for (const sel of selectors) {
      const el = document.querySelector(sel)
      if (!el) {
        found.push(`missing:${sel}`)
        continue
      }
      const r = el.getBoundingClientRect()
      if (r.width < 1 || r.height < 1) {
        found.push(`zero-size:${sel}`)
        continue
      }
      if (r.left < -1 || r.top < -1 || r.right > vw + 1 || r.bottom > vh + 1) {
        found.push(`clipped:${sel}(${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.right)},${Math.round(r.bottom)})`)
        continue
      }
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
      if (!hit || (!el.contains(hit) && !hit.contains(el))) {
        found.push(`covered:${sel}(by ${hit?.tagName}.${hit?.className})`)
      }
    }
    return found
  }, mustBeReachable)
  expect(problems, `1024x768 layout (${screenName})`).toEqual([])
}

test('dark mode applies approved tokens, WCAG AA contrast, and dark-safe build/preview.png across screens', async ({ page }) => {
  test.setTimeout(90_000)
  await bootStudio(page, { theme: 'dark', width: 1440, height: 900, notices: true })
  await page.goto('./')
  await page.getByTestId('start-screen').waitFor()
  await page.locator('.lead-part canvas').waitFor()

  // Approved dark tokens on :root[data-theme="dark"]
  const tokens = await page.evaluate(() => {
    const s = getComputedStyle(document.documentElement)
    return {
      bg: s.getPropertyValue('--s-bg').trim(),
      scene: s.getPropertyValue('--s-scene').trim(),
      stage: s.getPropertyValue('--s-stage').trim(),
      line: s.getPropertyValue('--s-line').trim(),
      soft: s.getPropertyValue('--s-soft').trim(),
      stroke: s.getPropertyValue('--s-stroke').trim(),
      muted: s.getPropertyValue('--s-muted').trim(),
      text: s.getPropertyValue('--s-text').trim(),
      accent: s.getPropertyValue('--s-accent').trim(),
      select: s.getPropertyValue('--s-select').trim(),
      primary: s.getPropertyValue('--s-primary').trim(),
      primaryText: s.getPropertyValue('--s-primary-text').trim(),
      error: s.getPropertyValue('--s-error').trim(),
      ready: s.getPropertyValue('--s-ready').trim(),
    }
  })
  expect(tokens).toEqual({
    bg: '#000000',
    scene: '#000000',
    stage: '#1c1c1f',
    line: '#232326',
    soft: '#2c2c30',
    stroke: '#3a3a3f',
    muted: '#a1a1a8',
    text: '#ffffff',
    accent: '#4c9dff',
    select: '#0d2c50',
    primary: '#1a6ee0',
    primaryText: '#ffffff',
    error: '#ff8a80',
    ready: '#4cc36a',
  })

  // Real build/preview.png tiles invert luminance and blend cleanly in dark mode
  const isoStyles = await page.locator('.part-isometric').first().evaluate((el) => ({
    blend: getComputedStyle(el).mixBlendMode,
    filter: getComputedStyle(el.querySelector('img')!).filter,
  }))
  expect(isoStyles.blend).toBe('lighten')
  expect(isoStyles.filter).toContain('invert(1)')
  expect(isoStyles.filter).toContain('hue-rotate(180deg)')

  await checkDarkContrast(page, 'home-with-usage-notice')

  // New design sheet + Build options
  await page.getByRole('button', { name: 'New design' }).click()
  await page.locator('dialog.new-sheet').waitFor()
  await checkDarkContrast(page, 'new-sheet')
  await page.getByTestId('prompt').fill('A hook for headphones')
  await page.getByRole('button', { name: 'Build options' }).click()
  await checkDarkContrast(page, 'new-sheet-options')
  await page.getByRole('button', { name: 'Cancel' }).click()

  // All designs + Search
  await page.getByRole('button', { name: 'All designs' }).click()
  await page.locator('.design-grid').waitFor()
  await checkDarkContrast(page, 'all-designs')
  await page.getByLabel('Search designs').fill('hook')
  await page.locator('.design-results').waitFor()
  await checkDarkContrast(page, 'search')

  // Settings (all 4 tabs including danger Forget button)
  await page.getByTestId('settings-open').click()
  await page.getByRole('heading', { name: 'Agents and models' }).waitFor()
  await checkDarkContrast(page, 'settings-agents')
  await page.getByRole('button', { name: 'Printer and tools' }).click()
  await checkDarkContrast(page, 'settings-printer')
  await page.getByRole('button', { name: 'Phone and tablet' }).click()
  const forgetColor = await page.getByRole('button', { name: 'Forget' }).evaluate((el) => getComputedStyle(el).color)
  expect(forgetColor).toBe('rgb(255, 138, 128)')
  await checkDarkContrast(page, 'settings-phone')
  await page.getByRole('button', { name: 'Updates and privacy' }).click()
  await checkDarkContrast(page, 'settings-updates')
  await page.getByRole('button', { name: 'Done' }).click()

  // Project screens: Result, All sizes, Conversation, Files, Compare
  await page.getByRole('button', { name: 'Home' }).click()
  await page.getByTestId('recent-p-1').click()
  await page.getByTestId('project-screen').waitFor()
  await page.locator('.model-view[aria-busy=false] canvas').waitFor()
  await checkDarkContrast(page, 'project-result')

  await page.getByRole('button', { name: 'Adjust the sizes' }).click()
  await page.getByTestId('all-sizes-panel').waitFor()
  await checkDarkContrast(page, 'project-all-sizes')
  await page.getByTestId('all-sizes-panel').getByRole('button', { name: 'Close' }).click()

  await page.getByTestId('conversation-tab').click()
  await checkDarkContrast(page, 'project-conversation')

  await page.getByTestId('files-tab').click()
  await checkDarkContrast(page, 'project-files')

  await page.getByTestId('versions-button').click()
  await page.getByTestId('compare-screen').waitFor()
  await checkDarkContrast(page, 'project-compare')
  const thumbStyle = await page.locator('.version-card-thumb img[data-views]').first().evaluate((img) => ({
    blend: getComputedStyle(img).mixBlendMode,
    filter: getComputedStyle(img).filter,
  }))
  expect(thumbStyle.blend).toBe('lighten')
  expect(thumbStyle.filter).toContain('invert(1)')
})

test('dark mode keeps UpdateBanner primary button blue and progress track readable', async ({ page }) => {
  test.setTimeout(60_000)
  await bootStudio(page, { theme: 'dark', width: 1440, height: 900, updateFlow: 'availableThenDownloading' })
  await page.goto('./')
  await page.getByTestId('start-screen').waitFor()
  await page.getByTestId('update-banner').waitFor()

  const bannerStyles = await page.evaluate(() => {
    const now = getComputedStyle(document.querySelector('[data-testid="update-now"]')!)
    const later = getComputedStyle(document.querySelector('[data-testid="update-later"]')!)
    return {
      nowBg: now.backgroundColor,
      nowColor: now.color,
      laterBg: later.backgroundColor,
      laterColor: later.color,
    }
  })
  expect(bannerStyles).toEqual({
    nowBg: 'rgb(26, 110, 224)',
    nowColor: 'rgb(255, 255, 255)',
    laterBg: 'rgb(28, 28, 31)',
    laterColor: 'rgb(255, 255, 255)',
  })
  await checkDarkContrast(page, 'update-banner-available')

  await page.getByTestId('settings-open').click()
  await page.getByRole('button', { name: 'Updates and privacy' }).click()
  const installBtn = page.getByRole('button', { name: 'Update to 0.5.0' })
  await installBtn.waitFor()
  const installStyles = await installBtn.evaluate((el) => ({
    bg: getComputedStyle(el).backgroundColor,
    color: getComputedStyle(el).color,
    shadow: getComputedStyle(el).boxShadow,
  }))
  expect(installStyles).toEqual({
    bg: 'rgb(26, 110, 224)',
    color: 'rgb(255, 255, 255)',
    shadow: 'none',
  })
  await checkDarkContrast(page, 'settings-update-available')

  await page.getByRole('button', { name: 'Check again' }).click()
  const progress = page.getByRole('progressbar')
  await expect(progress).toContainText('35%')
  const progressStyles = await progress.evaluate((el) => ({
    bg: getComputedStyle(el).backgroundColor,
    color: getComputedStyle(el).color,
  }))
  expect(progressStyles).toEqual({
    bg: 'rgb(58, 58, 63)',
    color: 'rgb(255, 255, 255)',
  })
  await checkDarkContrast(page, 'settings-update-downloading')
})

for (const theme of ['light', 'dark'] as const) {
  test(`1024x768 (${theme}): no overflow, clipping, or covered controls across stress screens`, async ({ page }) => {
    test.setTimeout(90_000)
    await bootStudio(page, {
      theme,
      width: 1024,
      height: 768,
      notices: true,
      longText: true,
      manyVersions: true,
      compareError: true,
    })
    await page.goto('./')
    await page.getByTestId('start-screen').waitFor()
    await page.locator('.lead-part canvas').waitFor()

    // Home with notices and long lead title
    await checkSmallLayout(page, `${theme}-home`, ['.studio-top .make', '.lead-info .action.primary'])

    // All designs (top bar has both < Home and .make!)
    await page.getByRole('button', { name: 'All designs' }).click()
    await page.locator('.design-grid').waitFor()
    await checkSmallLayout(page, `${theme}-all-designs`, ['.studio-top .back-home', '.studio-top .make', '.search-field input'])

    // Open project with long title, long answer, and notices
    await page.getByRole('button', { name: 'Home' }).click()
    await page.getByTestId('recent-p-1').click()
    await page.getByTestId('project-screen').waitFor()
    await page.locator('.model-view[aria-busy=false] canvas').waitFor()

    // At 1024x768, view-controls sits at top-left above the headline and never covers it
    const vcAndHead = await page.evaluate(() => {
      const vc = document.querySelector('.view-controls')!.getBoundingClientRect()
      const h1 = document.querySelector('.stage-left h1')!.getBoundingClientRect()
      return { vcLeft: vc.left, vcBottom: vc.bottom, h1Top: h1.top }
    })
    expect(vcAndHead.vcLeft).toBeLessThan(100)
    expect(vcAndHead.vcBottom).toBeLessThanOrEqual(vcAndHead.h1Top + 1)
    await checkSmallLayout(page, `${theme}-result`, [
      '.view-controls',
      '.stage-left h1',
      '.project-prompt .composer textarea',
      '.prompt-cta .action.primary',
    ])

    // Dismiss usage ask so we also check full 5-row All sizes card + checks fit cleanly
    await page.getByRole('button', { name: "Don't share", exact: true }).click()
    await page.getByRole('button', { name: 'Adjust the sizes' }).click()
    const panel = page.getByTestId('all-sizes-panel')
    await panel.waitFor()
    await expect(page.locator('.view-controls')).toBeHidden()
    const opening = panel.getByLabel('Opening in mm')
    await opening.fill('38')
    await opening.press('Enter')
    await page.getByTestId('size-checks').waitFor()
    await checkSmallLayout(page, `${theme}-all-sizes`, [
      '[data-testid="all-sizes-panel"]',
      '[data-testid="size-checks"]',
      '.project-prompt .composer textarea',
      '[data-testid="save-new-version"]',
    ])
    await panel.getByRole('button', { name: 'Close' }).click()

    // Conversation with long unbroken answer
    await page.getByTestId('conversation-tab').click()
    await checkSmallLayout(page, `${theme}-conversation`, ['.project-chat-column .composer textarea', '.conversation-stage-cta .action.primary'])

    // Compare with 16 versions, long labels, AND an error banner (must not push footer off-screen!)
    await page.getByTestId('versions-button').click()
    await page.getByTestId('compare-screen').waitFor()
    await page.getByTestId('restore-version-15').click()
    await page.getByTestId('compare-error').waitFor()
    await checkSmallLayout(page, `${theme}-compare-many-with-error`, [
      '.compare-header .action',
      '[data-testid="compare-error"]',
      '[data-testid="restore-version-15"]',
      '.compare-pane-right .action.primary',
      '[data-testid="version-card-16"]',
      '.compare-composer textarea',
    ])
    await page.getByRole('button', { name: 'Close compare' }).click()

    // Settings at 1024x768
    await page.getByTestId('settings-open').click()
    await checkSmallLayout(page, `${theme}-settings-agents`, ['.studio-top .done', '.settings-nav'])
    await page.getByRole('button', { name: 'Printer and tools' }).click()
    await checkSmallLayout(page, `${theme}-settings-printer`, ['.settings-folder-path'])
    await page.getByRole('button', { name: 'Phone and tablet' }).click()
    await checkSmallLayout(page, `${theme}-settings-phone`, ['.settings-qr', '.settings-btn[data-tone="danger"]'])
    await page.getByRole('button', { name: 'Updates and privacy' }).click()
    await checkSmallLayout(page, `${theme}-settings-updates`, ['.settings-appearance'])
  })
}
