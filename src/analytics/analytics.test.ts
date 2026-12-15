import { afterEach, describe, expect, it, vi } from 'vitest'
import fc from 'fast-check'
import { version } from '../../package.json'
import { createAnalytics, FEATURES, postHogConfig, SCREENS, type AppEvent, type Consent, type Site } from './analytics'

const ENDPOINT = 'https://ph.example.test/i/v0/e/'
const config = postHogConfig({ VITE_POSTHOG_KEY: 'phc_test_key', VITE_POSTHOG_HOST: 'https://ph.example.test' })

/**
 * A device's storage that outlives a launch. While `refusing`, as on a full disk, it refuses every write. Removing still
 * works then, as it frees space.
 */
const deviceStorage = () => {
  const items = new Map<string, string>()
  const device = {
    refusing: false,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (device.refusing) throw new DOMException('The quota has been exceeded.', 'QuotaExceededError')
      items.set(key, value)
    },
    removeItem: (key: string) => void items.delete(key),
    items,
  }
  return device
}

/** Every request the module made, as the network saw it. */
function network() {
  const sent: { url: string; body: unknown; signal: AbortSignal }[] = []
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    sent.push({ url, body: JSON.parse(String(init.body)), signal: init.signal as AbortSignal })
    return new Response(null)
  })
  return sent
}

afterEach(() => vi.unstubAllGlobals())

const event: fc.Arbitrary<AppEvent> = fc.oneof(
  fc.constant({ name: 'app_opened' as const }),
  fc.constantFrom(...SCREENS).map((screen) => ({ name: 'screen_viewed' as const, screen })),
  fc.constantFrom(...FEATURES).map((feature) => ({ name: 'feature_used' as const, feature })),
)
/**
 * An event with words a caller must never send stuck on it, as a cast or a spread from chat state could do. Only the
 * event's own fields may reach the network.
 */
const leakyEvent = fc
  .tuple(event, fc.dictionary(fc.constantFrom('text', 'prompt', 'path', 'file', 'title', 'email', 'screen', 'feature', 'site'), fc.string()))
  .map(([e, extra]) => ({ ...extra, ...e }) as AppEvent)

type Step =
  | { kind: 'track'; event: AppEvent }
  | { kind: 'choose'; share: boolean }
  | { kind: 'partBuilt' }
  | { kind: 'hold'; on: boolean }
  | { kind: 'relaunch' }
  | { kind: 'refuse'; on: boolean }

const step: fc.Arbitrary<Step> = fc.oneof(
  { weight: 4, arbitrary: leakyEvent.map((e) => ({ kind: 'track' as const, event: e })) },
  { weight: 2, arbitrary: fc.boolean().map((share) => ({ kind: 'choose' as const, share })) },
  { weight: 1, arbitrary: fc.constant({ kind: 'partBuilt' as const }) },
  { weight: 1, arbitrary: fc.boolean().map((on) => ({ kind: 'hold' as const, on })) },
  { weight: 1, arbitrary: fc.constant({ kind: 'relaunch' as const }) },
  { weight: 1, arbitrary: fc.boolean().map((on) => ({ kind: 'refuse' as const, on })) },
)

const ALLOWED = new Set(['screen', 'feature', 'site', 'environment', 'release', '$process_person_profile', '$geoip_disable'])

describe('usage data', () => {
  it('sends exactly when the person picked Share, with only the allowed fields, aborts every send on its way at an off, and uses a new id after each Share that follows an off, on a device that can start refusing writes at any step', () => {
    fc.assert(
      fc.property(fc.constantFrom<Site>('ios', 'desktop'), fc.boolean(), fc.boolean(), fc.array(step, { maxLength: 40 }), (site, configured, heldAtStart, steps) => {
        const sent = network()
        const storage = deviceStorage()
        const launch = () => createAnalytics(site, configured ? config : null, storage, heldAtStart)
        let analytics = launch()
        // The model: what the person answered, whether sending is held, and the ids each run of sharing used.
        let consent: Consent = 'unasked'
        // What the device kept for the next launch, and whether it refused a write in this run of sharing.
        let kept: Consent = 'unasked'
        let refusedInRun = false
        // The answer shown before a choice the device refused to save. The ask and the switch then say so.
        let refusedFrom: Consent | null = null
        let held = heldAtStart
        let runs: string[][] = [[]]
        // The sends of this launch. A relaunch stops the app, and its sends on their way stop with it.
        let launched = 0
        for (const s of steps) {
          const before = sent.length
          if (s.kind === 'relaunch') {
            analytics = launch()
            held = heldAtStart
            launched = sent.length
            // The next launch reads what the device kept. An id the device refused to keep is new after it.
            if (consent === 'shared' && (kept !== 'shared' || refusedInRun)) runs = [...runs, []]
            consent = kept
            refusedInRun = storage.refusing
            refusedFrom = null
          } else if (s.kind === 'refuse') {
            storage.refusing = s.on
            refusedInRun = refusedInRun || s.on
          } else if (s.kind === 'choose') {
            analytics.choose(s.share)
            refusedFrom = storage.refusing ? (refusedFrom ?? consent) : null
            if (consent === 'shared' && !s.share) runs = [...runs, []]
            consent = s.share ? 'shared' : 'declined'
            // Off removes the copy before it writes, so a refused write still leaves the next launch off.
            if (!storage.refusing) kept = consent
            else if (!s.share) kept = 'unasked'
          } else if (s.kind === 'partBuilt') {
            analytics.partBuilt()
            if (consent === 'unasked') {
              consent = 'asking'
              if (!storage.refusing) kept = 'asking'
            }
          } else if (s.kind === 'hold') {
            analytics.hold(s.on)
            held = s.on
          } else analytics.track(s.event)

          expect(analytics.consent()).toBe(consent)
          expect(analytics.refusedFrom()).toBe(refusedFrom)
          // Off and a hold abort every send still on its way, so none of them can reach PostHog after it.
          if (held || consent !== 'shared') expect(sent.slice(launched).every((one) => one.signal.aborted)).toBe(true)
          const shouldSend = s.kind === 'track' && configured && !held && consent === 'shared'
          expect(sent.length - before).toBe(shouldSend ? 1 : 0)
          if (s.kind !== 'track' || !shouldSend) continue

          const { url, body } = sent[sent.length - 1]
          const { name, ...detail } = { ...s.event }
          const own = name === 'screen_viewed' ? { screen: (detail as { screen: string }).screen } : name === 'feature_used' ? { feature: (detail as { feature: string }).feature } : {}
          expect(url).toBe(ENDPOINT)
          expect(body).toEqual({
            api_key: 'phc_test_key',
            event: name,
            distinct_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
            properties: { ...own, site, environment: 'test', release: version, $process_person_profile: false, $geoip_disable: true },
          })
          const properties = (body as { properties: Record<string, unknown> }).properties
          expect(Object.keys(properties).every((key) => ALLOWED.has(key))).toBe(true)
          runs[runs.length - 1].push((body as { distinct_id: string }).distinct_id)
        }
        // One id per run of sharing, and never one an earlier run used.
        const ids = runs.map((run) => new Set(run)).filter((run) => run.size > 0)
        expect(ids.every((run) => run.size === 1)).toBe(true)
        expect(new Set(ids.flatMap((run) => [...run])).size).toBe(ids.length)
        // Off keeps no id on the device.
        if (consent !== 'shared') expect(storage.items.has('m3d.analytics.id')).toBe(false)
      }),
      { numRuns: 300 },
    )
  })

  it('keeps an off at the next launch when the device refuses to save it', () => {
    const sent = network()
    const storage = deviceStorage()
    const sharing = createAnalytics('ios', config, storage)
    sharing.choose(true)
    storage.refusing = true
    sharing.choose(false)
    expect(sharing.consent()).toBe('declined')
    expect(sharing.refusedFrom()).toBe('shared')
    // The next launch is off, says nothing of a refused save, and asks again.
    const next = createAnalytics('ios', config, storage)
    next.track({ name: 'app_opened' })
    expect(next.consent()).toBe('unasked')
    expect(next.refusedFrom()).toBeNull()
    expect(sent).toEqual([])
  })

  it('is off for a build with no key or no usable host', () => {
    expect(postHogConfig({})).toBeNull()
    expect(postHogConfig({ VITE_POSTHOG_HOST: 'https://ph.example.test' })).toBeNull()
    expect(postHogConfig({ VITE_POSTHOG_KEY: 'phc_test_key' })).toBeNull()
    expect(postHogConfig({ VITE_POSTHOG_KEY: 'phc_test_key', VITE_POSTHOG_HOST: 'not a host' })).toBeNull()
    expect(config).toEqual({ key: 'phc_test_key', endpoint: ENDPOINT })
  })
})
