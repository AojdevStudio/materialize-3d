// The build screen in Chrome, on the production build with Rust and the sidecar faked: what a person can do when a build
// ends, how a new version of the part comes in, what the headline says, and where the keyboard goes.
import { expect, type Page } from '@playwright/test'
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

type HarnessOptions = {
  theme: 'light' | 'dark'
  stlUrl: string
  initialFiles: { rel: string; size: number; modifiedMs: number; print?: unknown }[]
  initialChat: Record<string, unknown>
  measurePerf?: boolean
}

async function installHarness(page: Page, opts: HarnessOptions) {
  await asTheApp(page)
  await page.addInitScript(
    ({ theme, stlUrl, initialFiles, initialChat, measurePerf }) => {
      localStorage.setItem('materialize-3d.theme', theme)
      localStorage.setItem('materialize-3d.usage', 'off')

      const lead = { provider: 'anthropic', modelId: 'claude-opus-5-5', name: 'Claude Opus 5.5' }
      const helper = { provider: 'openai-codex', modelId: 'gpt-6.1-sol', name: 'GPT 6.1 Sol', defaultHelper: true }
      const hookProject = {
        id: 'p-hook',
        conversation: 1,
        title: 'Under-desk headphone hook',
        createdMs: 100,
        model: lead,
        helper,
        roles: 0,
        engine: 'manifold',
      }
      const otherProject = {
        id: 'p-other',
        conversation: 2,
        title: 'Cable comb',
        createdMs: 90,
        model: lead,
        helper,
        roles: 0,
        engine: 'manifold',
      }

      let currentFiles = [...initialFiles]
      let currentChat = {
        project: 'p-hook',
        entries: [],
        running: true,
        waiting: null,
        turn: {
          requestId: 'r1',
          model: lead,
          helper,
          engine: 'manifold',
          thinking: 'high',
          tools: ['read', 'write', 'edit', 'run', 'slice'],
          instructions: '',
          app: '0.4.0',
          startedMs: Date.now() - 72_000,
        },
        handoffs: [],
        seq: 1,
        ...initialChat,
      }

      const listeners = new Map<number, { event: string; fn: (e: { payload: unknown }) => void }>()
      let cbSeq = 1
      const callbacks = new Map<number, (e: { payload: unknown }) => void>()

      // Perf & draw instrumentation (zero impact when measurePerf is false)
      const perfState = {
        rafCount: 0,
        drawCalls: 0,
        frameDurationsMs: [] as number[],
        rafTimestamps: [] as number[],
        recording: false,
        meshFetchStartMs: 0,
        firstDrawAfterFetchMs: 0,
      }
      if (measurePerf) {
        const origRaf = window.requestAnimationFrame.bind(window)
        window.requestAnimationFrame = (cb: FrameRequestCallback) => {
          return origRaf((ts) => {
            const t0 = performance.now()
            cb(ts)
            const dt = performance.now() - t0
            if (perfState.recording) {
              perfState.rafCount += 1
              perfState.frameDurationsMs.push(dt)
              perfState.rafTimestamps.push(ts)
            }
          })
        }
        const wrapDraw = (proto: WebGLRenderingContext | WebGL2RenderingContext | undefined) => {
          if (!proto) return
          for (const method of ['drawArrays', 'drawElements'] as const) {
            const orig = proto[method] as (...a: unknown[]) => void
            if (!orig) continue
            ;(proto as unknown as Record<string, unknown>)[method] = function (...args: unknown[]) {
              if (perfState.recording) perfState.drawCalls += 1
              if (perfState.meshFetchStartMs > 0 && perfState.firstDrawAfterFetchMs === 0) {
                perfState.firstDrawAfterFetchMs = performance.now() - perfState.meshFetchStartMs
              }
              return orig.apply(this, args)
            }
          }
        }
        wrapDraw(window.WebGL2RenderingContext?.prototype)
        wrapDraw(window.WebGLRenderingContext?.prototype)
      }

      let hiddenOverride: boolean | null = null
      const origHidden = Object.getOwnPropertyDescriptor(Document.prototype, 'hidden')
      Object.defineProperty(document, 'hidden', {
        configurable: true,
        get() {
          if (hiddenOverride !== null) return hiddenOverride
          return origHidden?.get ? origHidden.get.call(this) : false
        },
      })

      Object.assign(window, {
        __m3dProof: {
          setFiles(next: typeof currentFiles) {
            currentFiles = next
          },
          emitChat(patch: Record<string, unknown>) {
            currentChat = { ...currentChat, ...patch, seq: (currentChat.seq ?? 1) + 1 }
            const payload = { type: 'chat', ...currentChat }
            for (const entry of listeners.values()) {
              if (entry.event === 'sidecar://event') entry.fn({ payload })
            }
          },
          setHidden(hidden: boolean) {
            hiddenOverride = hidden
            document.dispatchEvent(new Event('visibilitychange'))
          },
          startPerf() {
            perfState.rafCount = 0
            perfState.drawCalls = 0
            perfState.frameDurationsMs = []
            perfState.rafTimestamps = []
            perfState.recording = true
          },
          stopPerf() {
            perfState.recording = false
            return {
              rafCount: perfState.rafCount,
              drawCalls: perfState.drawCalls,
              frameDurationsMs: [...perfState.frameDurationsMs],
              rafTimestamps: [...perfState.rafTimestamps],
              firstDrawAfterFetchMs: perfState.firstDrawAfterFetchMs,
            }
          },
        },
      })

      const nativeFetch = window.fetch
      window.fetch = (input, ...rest) => {
        const url = String(input)
        if (url.startsWith('m3dfile:') && url.includes('.stl')) {
          if (measurePerf && perfState.meshFetchStartMs === 0) {
            perfState.meshFetchStartMs = performance.now()
          }
          return nativeFetch(stlUrl)
        }
        return nativeFetch(input, ...rest)
      }

      const sidecar: Record<string, (params: Record<string, unknown>) => unknown> = {
        'app.ping': () => ({ version: '0.4.0' }),
        'state.get': () => ({
          setup: { step: 'ready', done: true },
          settings: {
            model: lead,
            astra: true,
            thinking: 'high',
            printer: {
              machine: 'Bambu Lab P2S 0.4 nozzle',
              process: '0.20mm Standard @BBL P2S',
              filament: 'Bambu PETG Basic @BBL P2S',
            },
          },
          projects: [hookProject, otherProject],
          drafts: {},
          importBlocked: null,
        }),
        'models.list': () => [lead, helper],
        'projects.status': () => ({
          'p-hook': { running: Boolean(currentChat.running), printed: false, parts: currentFiles.some((f) => f.rel.endsWith('.stl')) ? 1 : 0, printFiles: currentFiles.some((f) => f.rel.endsWith('.3mf')) ? 1 : 0, lastMs: 200 },
          'p-other': { running: false, printed: false, parts: 0, printFiles: 0, lastMs: 100 },
        }),
        'setup.check': () => [],
        'auth.status': () => [{ provider: 'anthropic', name: 'Anthropic', login: 'oauth', kinds: ['api_key', 'oauth'] }],
        'chat.open': (params) =>
          params.project === 'p-hook'
            ? currentChat
            : { project: params.project, entries: [], running: false, waiting: null, turn: null, handoffs: [], seq: 1 },
        'chat.stop': () => null,
      }

      Object.assign(window, {
        __TAURI_INTERNALS__: {
          metadata: { currentWindow: { label: 'main' }, currentWebview: { windowLabel: 'main', label: 'main' } },
          transformCallback: (fn: (e: { payload: unknown }) => void) => {
            const id = cbSeq++
            callbacks.set(id, fn)
            return id
          },
          unregisterCallback: (id: number) => {
            callbacks.delete(id)
          },
          invoke: async (cmd: string, args: { event?: string; handler?: number; method?: string; params?: Record<string, unknown>; project?: string }) => {
            if (cmd === 'plugin:event|listen') {
              const id = cbSeq++
              const fn = args.handler !== undefined ? callbacks.get(args.handler) : undefined
              if (fn && args.event) listeners.set(id, { event: args.event, fn })
              return id
            }
            if (cmd === 'plugin:event|unlisten') {
              if (args.handler !== undefined) listeners.delete(args.handler)
              return null
            }
            if (cmd === 'update_check') return { status: 'upToDate', currentVersion: '0.4.0' }
            if (cmd === 'studio_slicer') return { found: 'ready', version: '02.09.02.65' }
            if (cmd === 'sidecar') return sidecar[args.method ?? '']?.(args.params ?? {}) ?? null
            if (cmd === 'studio_files') return args.project === 'p-hook' ? currentFiles : []
            return null
          },
        },
      })
    },
    opts,
  )
}

const LEAD = { provider: 'anthropic', modelId: 'claude-opus-5-5' }
const CHECK_OK =
  'hook  WT yes  NM ok  genus 0  size 92.00 x 54.00 x 74.00  bbox (0,0,0)..(92,54,74)  vol 42180.00\n' +
  'check ok: 1 parts, no unplanned overlap above 1e-6 mm3'

const STAGES = {
  gettingStarted: [{ id: 1, kind: 'user', text: 'A hook that screws under my desk and holds my headphones.', images: [], files: [] }],
  outline: [
    { id: 1, kind: 'user', text: 'A hook that screws under my desk and holds my headphones.', images: [], files: [] },
    {
      id: 2,
      kind: 'assistant',
      model: LEAD,
      text: '',
      calls: [
        { id: 'c1', name: 'write', args: { path: 'params.json' } },
        { id: 'c2', name: 'write', args: { path: 'build/model.py' } },
      ],
    },
    { id: 3, kind: 'tool', callId: 'c1', name: 'write', text: 'ok', failed: false, durationMs: 1100 },
  ],
  shaping: [
    { id: 1, kind: 'user', text: 'A hook that screws under my desk and holds my headphones.', images: [], files: [] },
    {
      id: 2,
      kind: 'assistant',
      model: LEAD,
      text: '',
      calls: [
        { id: 'c1', name: 'write', args: { path: 'params.json' } },
        { id: 'c2', name: 'write', args: { path: 'build/model.py' } },
        { id: 'c3', name: 'run', args: { args: ['run', 'python', 'build/model.py'] } },
      ],
    },
    { id: 3, kind: 'tool', callId: 'c1', name: 'write', text: 'ok', failed: false, durationMs: 1100 },
    { id: 4, kind: 'tool', callId: 'c2', name: 'write', text: 'ok', failed: false, durationMs: 18000 },
  ],
  checking: [
    { id: 1, kind: 'user', text: 'A hook that screws under my desk and holds my headphones.', images: [], files: [] },
    {
      id: 2,
      kind: 'assistant',
      model: LEAD,
      text: '',
      calls: [
        { id: 'c1', name: 'write', args: { path: 'params.json' } },
        { id: 'c2', name: 'write', args: { path: 'build/model.py' } },
        { id: 'c3', name: 'run', args: { args: ['run', 'python', 'build/model.py'] } },
        { id: 'c4', name: 'read', args: { path: 'build/preview.png' } },
      ],
    },
    { id: 3, kind: 'tool', callId: 'c1', name: 'write', text: 'ok', failed: false, durationMs: 1100 },
    { id: 4, kind: 'tool', callId: 'c2', name: 'write', text: 'ok', failed: false, durationMs: 18000 },
    { id: 5, kind: 'tool', callId: 'c3', name: 'run', text: CHECK_OK, failed: false, durationMs: 9000 },
  ],
  writingGuide: [
    { id: 1, kind: 'user', text: 'A hook that screws under my desk and holds my headphones.', images: [], files: [] },
    {
      id: 2,
      kind: 'assistant',
      model: LEAD,
      text: '',
      calls: [
        { id: 'c1', name: 'write', args: { path: 'params.json' } },
        { id: 'c2', name: 'write', args: { path: 'build/model.py' } },
        { id: 'c3', name: 'run', args: { args: ['run', 'python', 'build/model.py'] } },
        { id: 'c4', name: 'read', args: { path: 'build/preview.png' } },
        { id: 'c5', name: 'write', args: { path: 'build/guide.py' } },
      ],
    },
    { id: 3, kind: 'tool', callId: 'c1', name: 'write', text: 'ok', failed: false, durationMs: 1100 },
    { id: 4, kind: 'tool', callId: 'c2', name: 'write', text: 'ok', failed: false, durationMs: 18000 },
    { id: 5, kind: 'tool', callId: 'c3', name: 'run', text: CHECK_OK, failed: false, durationMs: 9000 },
    { id: 6, kind: 'tool', callId: 'c4', name: 'read', text: 'ok', failed: false, durationMs: 4000 },
  ],
  printFile: [
    { id: 1, kind: 'user', text: 'A hook that screws under my desk and holds my headphones.', images: [], files: [] },
    {
      id: 2,
      kind: 'assistant',
      model: LEAD,
      text: '',
      calls: [
        { id: 'c1', name: 'write', args: { path: 'params.json' } },
        { id: 'c2', name: 'write', args: { path: 'build/model.py' } },
        { id: 'c3', name: 'run', args: { args: ['run', 'python', 'build/model.py'] } },
        { id: 'c4', name: 'read', args: { path: 'build/preview.png' } },
        { id: 'c5', name: 'write', args: { path: 'build/guide.py' } },
        { id: 'c6', name: 'slice', args: { inputs: ['hook.stl'], output: 'print/hook.3mf' } },
      ],
    },
    { id: 3, kind: 'tool', callId: 'c1', name: 'write', text: 'ok', failed: false, durationMs: 1100 },
    { id: 4, kind: 'tool', callId: 'c2', name: 'write', text: 'ok', failed: false, durationMs: 18000 },
    { id: 5, kind: 'tool', callId: 'c3', name: 'run', text: CHECK_OK, failed: false, durationMs: 9000 },
    { id: 6, kind: 'tool', callId: 'c4', name: 'read', text: 'ok', failed: false, durationMs: 4000 },
    { id: 7, kind: 'tool', callId: 'c5', name: 'write', text: 'ok', failed: false, durationMs: 14000 },
  ],
  done: [
    { id: 1, kind: 'user', text: 'A hook that screws under my desk and holds my headphones.', images: [], files: [] },
    {
      id: 2,
      kind: 'assistant',
      model: LEAD,
      text: '',
      calls: [
        { id: 'c1', name: 'write', args: { path: 'params.json' } },
        { id: 'c2', name: 'write', args: { path: 'build/model.py' } },
        { id: 'c3', name: 'run', args: { args: ['run', 'python', 'build/model.py'] } },
        { id: 'c4', name: 'read', args: { path: 'build/preview.png' } },
        { id: 'c5', name: 'write', args: { path: 'build/guide.py' } },
      ],
    },
    { id: 3, kind: 'tool', callId: 'c1', name: 'write', text: 'ok', failed: false, durationMs: 1100 },
    { id: 4, kind: 'tool', callId: 'c2', name: 'write', text: 'ok', failed: false, durationMs: 18000 },
    { id: 5, kind: 'tool', callId: 'c3', name: 'run', text: CHECK_OK, failed: false, durationMs: 9000 },
    { id: 6, kind: 'tool', callId: 'c4', name: 'read', text: 'ok', failed: false, durationMs: 4000 },
    { id: 7, kind: 'tool', callId: 'c5', name: 'write', text: 'ok', failed: false, durationMs: 14000 },
    {
      id: 8,
      kind: 'assistant',
      model: LEAD,
      text: 'It screws up under your desk and holds a headband up to 36 mm wide. The top plate is 92 × 54 mm with two 4 mm screw holes.',
      calls: [],
    },
  ],
}

type Proof = { __m3dProof: { setFiles: (files: unknown[]) => void; emitChat: (chat: unknown) => void } }

test('a step that failed before a good one leaves a part the person can turn', async ({ page }) => {
  const recovered = structuredClone(STAGES.done) as { kind: string; calls?: unknown[]; [key: string]: unknown }[]
  const assistant = recovered.find((entry) => entry.kind === 'assistant' && entry.calls?.length)
  assistant!.calls!.unshift({ id: 'c0', name: 'run', args: { args: ['python', 'build/model.py'] } })
  recovered.splice(2, 0, {
    id: 90,
    kind: 'tool',
    callId: 'c0',
    name: 'run',
    text: 'first attempt failed; a later attempt succeeded',
    failed: true,
    durationMs: 100,
  })
  await installHarness(page, {
    theme: 'light',
    stlUrl: partStl(),
    initialFiles: [{ rel: 'hook.stl', size: 284, modifiedMs: 10 }],
    initialChat: { entries: recovered.slice(0, -1), running: true },
  })
  await page.goto('./')
  await page.getByTestId('recent-p-hook').click()
  await page.locator('.model-view[aria-busy=false] canvas').waitFor()
  await page.evaluate((entries) => {
    const p = (window as unknown as Proof).__m3dProof
    p.emitChat({ entries, running: false, turn: null, waiting: null })
  }, recovered)
  await page.getByText('It screws up under your desk', { exact: false }).waitFor()
  await page.waitForTimeout(1000)
  const state = await page.evaluate(() => ({
    controls: document.querySelectorAll('.view-controls').length,
    stopped: document.querySelectorAll('[data-testid="stopped-build"]').length,
    text: document.querySelector('.stage-left')?.textContent,
  }))
  expect(state.controls, 'a successful retry must settle and return camera controls').toBe(1)
})

test('the headline follows the work when the agent goes back to the model', async ({ page }) => {
  const entries = structuredClone(STAGES.writingGuide) as { kind: string; calls?: unknown[]; [key: string]: unknown }[]
  entries.push(
    { id: 70, kind: 'tool', callId: 'c5', name: 'write', text: 'guide written', failed: false, durationMs: 100 },
    {
      id: 80,
      kind: 'assistant',
      model: LEAD,
      text: '',
      calls: [{ id: 'c8', name: 'run', args: { args: ['python', 'build/model.py'] } }],
    },
  )
  await installHarness(page, {
    theme: 'light',
    stlUrl: partStl(),
    initialFiles: [],
    initialChat: { entries, running: true },
  })
  await page.goto('./')
  await page.getByTestId('recent-p-hook').click()
  const headline = page.getByRole('heading', { level: 1 })
  await headline.waitFor()
  await expect(headline, 'the active model run is shaping, not guide writing').toHaveText('Shaping the part')
})

test('a new version of the part comes into the same view during a build', async ({ page }) => {
  await installHarness(page, {
    theme: 'light',
    stlUrl: partStl(),
    initialFiles: [{ rel: 'hook.stl', size: 284, modifiedMs: 10 }],
    initialChat: { entries: STAGES.shaping, running: true },
  })
  await page.goto('./')
  await page.getByTestId('recent-p-hook').click()
  await page.locator('.model-view[aria-busy=false] canvas').waitFor()
  await page.waitForTimeout(2_500)
  await page.locator('.model-view canvas').evaluate((canvas) => ((canvas as HTMLElement).dataset.first = 'original'))
  await page.evaluate((entries) => {
    const p = (window as unknown as Proof).__m3dProof
    p.setFiles([{ rel: 'hook.stl', size: 51084, modifiedMs: 11 }])
    p.emitChat({ entries, running: true })
  }, STAGES.checking)
  // The running project polls files every 1500 ms; wait for that refresh and the URL-dependent effect.
  await page.waitForTimeout(2200)
  await page.locator('.model-view[aria-busy=false] canvas').waitFor()
  const identity = await page.locator('.model-view canvas').evaluate((canvas) => (canvas as HTMLElement).dataset.first)
  expect(identity, 'a mid-build revision must not tear down the canvas and reset its camera').toBe('original')
})

test('Show work log takes the keyboard to the conversation', async ({ page }) => {
  await installHarness(page, {
    theme: 'light',
    stlUrl: partStl(),
    initialFiles: [],
    initialChat: { entries: STAGES.gettingStarted, running: true },
  })
  await page.goto('./')
  await page.getByTestId('recent-p-hook').click()
  const show = page.getByRole('button', { name: 'Show work log' })
  await show.focus()
  await page.keyboard.press('Enter')
  await page.getByTestId('messages').waitFor()
  const active = await page.evaluate(() => ({
    tag: document.activeElement?.tagName,
    testid: (document.activeElement as HTMLElement | null)?.dataset?.testid,
    label: document.activeElement?.getAttribute('aria-label'),
  }))
  expect(active.tag, 'focus must move into the work log, not fall back to the document').toBe('MAIN')
})

test('Stop takes the keyboard to what comes after', async ({ page }) => {
  await installHarness(page, {
    theme: 'light',
    stlUrl: partStl(),
    initialFiles: [],
    initialChat: { entries: STAGES.gettingStarted, running: true },
  })
  await page.goto('./')
  await page.getByTestId('recent-p-hook').click()
  await page.getByTestId('stop').focus()
  await page.keyboard.press('Enter')
  await page.evaluate((entries) => {
    (window as unknown as Proof).__m3dProof.emitChat({
      entries,
      running: false,
      turn: null,
      waiting: { kind: 'error', detail: 'The build stopped.', fix: 'Try again' },
    })
  }, STAGES.gettingStarted)
  await page.getByRole('heading', { name: 'The build stopped' }).waitFor()
  const active = await page.evaluate(() => ({ tag: document.activeElement?.tagName, text: document.activeElement?.textContent }))
  expect(active.tag, 'Stop must move focus to the stopped problem or Try again').not.toBe('BODY')
})

test('a plain Stop leaves a part the person can turn', async ({ page }) => {
  await installHarness(page, {
    theme: 'light',
    stlUrl: partStl(),
    initialFiles: [{ rel: 'hook.stl', size: 284, modifiedMs: 10 }],
    initialChat: { entries: STAGES.shaping, running: true },
  })
  await page.goto('./')
  await page.getByTestId('recent-p-hook').click()
  await page.locator('.model-view[aria-busy=false] canvas').waitFor()
  await page.getByTestId('stop').click()
  await page.evaluate(() => (window as unknown as Proof).__m3dProof.emitChat({ running: false, turn: null, waiting: null }))
  await expect(page.locator('.view-controls')).toBeVisible()
})

test('a new part still loading is never replaced on screen by the old one beside its print button', async ({ page }) => {
  await installHarness(page, {
    theme: 'light',
    stlUrl: partStl(),
    initialFiles: [{ rel: 'hook.stl', size: 284, modifiedMs: 10 }],
    initialChat: { entries: STAGES.done, running: false, turn: null },
  })
  await page.goto('./')
  await page.getByTestId('recent-p-hook').click()
  await page.locator('.model-view[aria-busy=false] canvas').waitFor()
  await page.evaluate(() => {
    const w = window as unknown as { __held: number; __release: () => void; fetch: typeof window.fetch }
    w.__held = 0
    const oldFetch = w.fetch
    w.fetch = (input, ...rest) => {
      if (String(input).startsWith('m3dfile:') && String(input).includes('?v=11')) {
        w.__held += 1
        return new Promise<Response>((resolve) => { w.__release = () => resolve(oldFetch(input, ...rest)) })
      }
      return oldFetch(input, ...rest)
    }
  })
  await page.evaluate(() => {
    const p = (window as unknown as Proof).__m3dProof
    p.setFiles([
      { rel: 'hook.stl', size: 51084, modifiedMs: 11 },
      { rel: 'print/hook.3mf', size: 8200, modifiedMs: 11, print: { printSeconds: 60, filamentGrams: 2, filaments: ['PETG'] } },
    ])
    p.emitChat({ running: false, turn: null, waiting: null })
  })
  await page.waitForFunction(() => (window as unknown as { __held: number }).__held === 1)
  const open = page.getByRole('button', { name: 'Open in Bambu Studio' })
  await expect(open).toBeDisabled()
  await expect(page.locator('.model-view')).toHaveAttribute('aria-busy', 'true')
  await expect(page.locator('.model-view canvas')).toHaveCSS('opacity', '0')
  await expect(page.getByText('Loading the new part…')).toHaveCSS('opacity', '1')

  await page.evaluate(() => (window as unknown as { __release: () => void }).__release())
  await expect(open).toBeEnabled()
  await expect(page.locator('.model-view canvas')).toHaveCSS('opacity', '1')
})
