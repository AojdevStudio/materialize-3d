import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { gate, postHogConfig, type Stamp } from './analytics'
import { ALLOWED_PROPERTIES, FEATURES, SCREENS } from './fields'

const stamp: Stamp = { site: 'ios', environment: 'production', release: '0.4.0' }

/** Any value PostHog or a caller could put in a property, including the names the apps use. */
const value = fc.oneof(fc.string(), fc.constantFrom<unknown>(...SCREENS, ...FEATURES), fc.integer(), fc.boolean(), fc.constant(null), fc.object())
const properties = fc.dictionary(
  fc.oneof(fc.string(), fc.constantFrom('screen', 'feature', 'token', 'distinct_id', '$set', '$current_url', '$os', '$device_id', 'text', ...ALLOWED_PROPERTIES)),
  value,
)
const event = fc.record({
  uuid: fc.uuid(),
  event: fc.oneof(fc.string(), fc.constantFrom('app_opened', 'screen_viewed', 'feature_used', '$opt_in', '$pageview', '$identify')),
  properties,
  $set: fc.option(properties, { nil: undefined }),
  $set_once: fc.option(properties, { nil: undefined }),
  timestamp: fc.option(fc.date(), { nil: undefined }),
})

describe('gate', () => {
  it('passes nothing while the person has not picked Share', () => {
    fc.assert(fc.property(event, (input) => {
      expect(gate(input, false, stamp)).toBeNull()
    }))
  })

  it('keeps only allowed fields, the app stamp, and a screen or feature from the fixed lists', () => {
    fc.assert(
      fc.property(event, (input) => {
        const out = gate(input, true, stamp)
        if (out === null) return
        expect(Object.keys(out).sort()).toEqual(['event', 'properties', 'timestamp', 'uuid'])
        expect(Object.keys(out.properties).every((key) => (ALLOWED_PROPERTIES as readonly string[]).includes(key))).toBe(true)
        expect(out.properties).toMatchObject({ ...stamp, $process_person_profile: false, $geoip_disable: true })
        expect(['app_opened', 'screen_viewed', 'feature_used']).toContain(out.event)
        if (out.event === 'screen_viewed') expect(SCREENS).toContain(out.properties.screen)
        if (out.event === 'feature_used') expect(FEATURES).toContain(out.properties.feature)
      }),
      { numRuns: 500 },
    )
  }, 20_000)

  it('lets every event the apps send through once shared', () => {
    const app = fc.oneof(
      fc.constant({ event: 'app_opened', properties: {} }),
      fc.constantFrom(...SCREENS).map((screen) => ({ event: 'screen_viewed', properties: { screen } })),
      fc.constantFrom(...FEATURES).map((feature) => ({ event: 'feature_used', properties: { feature } })),
    )
    fc.assert(fc.property(app, fc.uuid(), (input, uuid) => {
      expect(gate({ uuid, ...input }, true, stamp)?.properties).toMatchObject(input.properties)
    }))
  })
})

describe('postHogConfig', () => {
  it('gives a project only for a key and an https host', () => {
    fc.assert(
      fc.property(fc.option(fc.string(), { nil: undefined }), fc.oneof(fc.webUrl(), fc.string(), fc.constant(undefined)), (key, host) => {
        const config = postHogConfig({ VITE_POSTHOG_KEY: key, VITE_POSTHOG_HOST: host })
        if (config === null) return
        expect(config.key).toBe(key)
        expect(new URL(config.host).protocol).toBe('https:')
        expect(config.host).toBe(new URL(host!).origin)
      }),
    )
  })
})
