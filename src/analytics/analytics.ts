import posthog, { type CaptureResult } from 'posthog-js/dist/module.slim.no-external'
import { version } from '../../package.json'

/**
 * Usage data, off until the person picks Share. PostHog's own library sends it, in its slim build with no extensions,
 * so nothing is captured on its own: no clicks, no page views, no screen recordings, no surveys, no feature flags.
 * PostHog's consent state is the answer. `gate` is the one place an event passes, and it rebuilds each event from a
 * fixed list of fields. The privacy page (site/src/privacy.tsx) describes exactly what this file sends.
 */

/** Which app sends. The iPhone and the iPad both send `ios`. */
export type Site = 'ios' | 'desktop'

export const SCREENS = ['chats', 'chat', 'settings', 'start', 'setup'] as const
export const FEATURES = ['paired', 'message_sent'] as const
export type Screen = (typeof SCREENS)[number]
export type Feature = (typeof FEATURES)[number]

/** Every event the apps send. A name from a fixed list is the only detail an event carries. */
export type AppEvent = { name: 'app_opened' } | { name: 'screen_viewed'; screen: Screen } | { name: 'feature_used'; feature: Feature }

/** PostHog's consent state: `pending` until the person answers. Only `granted` sends. */
export type Consent = 'pending' | 'granted' | 'denied'

/** Where events go. The build sets both from `VITE_POSTHOG_KEY` and `VITE_POSTHOG_HOST`. */
export interface PostHogConfig {
  key: string
  /** An HTTPS origin, such as `https://us.i.posthog.com`. */
  host: string
}

/** The privacy page on the project site (`SITE_URL` in site/src/site.ts, served at /privacy). */
export const PRIVACY_PAGE = 'https://materialize-3d.pages.dev/privacy'

/** Where the answer stays on the device: `1` for Share, `0` for Don't share, nothing before an answer. */
const CONSENT_KEY = 'm3d.analytics.consent'
/** Where posthog-js keeps the random id on the device: `ph_` and its `persistence_name`. */
const PERSISTENCE_NAME = 'm3d.analytics'

/** The build's PostHog project, or null when the build has no key or no HTTPS host. Then nothing asks and nothing sends. */
export function postHogConfig(env: { VITE_POSTHOG_KEY?: string; VITE_POSTHOG_HOST?: string }): PostHogConfig | null {
  const { VITE_POSTHOG_KEY: key, VITE_POSTHOG_HOST: host } = env
  if (!key || !host || !URL.canParse(host)) return null
  const url = new URL(host)
  return url.protocol === 'https:' ? { key, host: url.origin } : null
}

/** The fields the app stamps on every event. They come from the build, never from the event. */
export interface Stamp {
  site: Site
  environment: 'production' | 'development'
  /** The app version, from package.json. */
  release: string
}

/** Every property an event may hold once it passes `gate`. */
export const ALLOWED_PROPERTIES = [
  'token',
  'distinct_id',
  '$process_person_profile',
  '$geoip_disable',
  'site',
  'environment',
  'release',
  'screen',
  'feature',
] as const

const isIn = <T extends string>(list: readonly T[], value: unknown): value is T => list.includes(value as T)

/** The one detail an event may carry, or null for an event the apps never send. */
function detail(name: string, properties: CaptureResult['properties']): { screen: Screen } | { feature: Feature } | {} | null {
  if (name === 'app_opened') return {}
  if (name === 'screen_viewed') return isIn(SCREENS, properties.screen) ? { screen: properties.screen } : null
  if (name === 'feature_used') return isIn(FEATURES, properties.feature) ? { feature: properties.feature } : null
  return null
}

/**
 * PostHog's `before_send`. Drops every event while the person has not picked Share, and every event the apps do not
 * send, such as `$opt_in`. Rebuilds the rest from `ALLOWED_PROPERTIES`, so device, browser, and page properties and
 * `$set` never leave.
 */
export function gate(event: CaptureResult | null, optedIn: boolean, stamp: Stamp): CaptureResult | null {
  if (event === null || !optedIn) return null
  const kept = detail(event.event, event.properties)
  if (kept === null) return null
  const { token, distinct_id } = event.properties
  return {
    uuid: event.uuid,
    event: event.event,
    timestamp: event.timestamp,
    properties: { token, distinct_id, $process_person_profile: false, $geoip_disable: true, ...stamp, ...kept },
  }
}

export interface Analytics {
  /** False when the build has no PostHog project. Then nothing asks and nothing sends. */
  readonly enabled: boolean
  consent(): Consent
  subscribe(listener: () => void): () => void
  /**
   * Share turns sending on. Don't share, or the switch going off, stops new events at once and makes a new random id.
   * Events already being sent when it goes off can still finish.
   */
  choose(share: boolean): void
  track(event: AppEvent): void
}

const off: Analytics = {
  enabled: false,
  consent: () => 'pending',
  subscribe: () => () => {},
  choose: () => {},
  track: () => {},
}

/** Starts PostHog for `site`, off until the person picks Share. A build with no PostHog project gets one that does nothing. */
export function createAnalytics(site: Site, config: PostHogConfig | null): Analytics {
  if (config === null) return off
  const stamp: Stamp = { site, environment: import.meta.env.PROD ? 'production' : 'development', release: version }
  const client = posthog.init(config.key, {
    api_host: config.host,
    opt_out_capturing_by_default: true,
    // The answer stays on the device under its own name, whatever the key.
    opt_out_capturing_persistence_type: 'localStorage',
    consent_persistence_name: CONSENT_KEY,
    persistence: 'localStorage',
    persistence_name: PERSISTENCE_NAME,
    // One request per event, so Off leaves no batch waiting to go (posthog-js issue #5477). `track` sends each one as a
    // beacon, which the retry queue never holds.
    request_batching: false,
    autocapture: false,
    capture_pageview: false,
    capture_pageleave: false,
    capture_exceptions: false,
    capture_performance: false,
    capture_dead_clicks: false,
    capture_heatmaps: false,
    rageclick: false,
    disable_session_recording: true,
    disable_surveys: true,
    disable_web_experiments: true,
    disable_product_tours: true,
    disable_conversations: true,
    advanced_disable_flags: true,
    disable_external_dependency_loading: true,
    person_profiles: 'never',
    save_referrer: false,
    before_send: (event) => gate(event, client.has_opted_in_capturing(), stamp),
  })
  const listeners = new Set<() => void>()
  return {
    enabled: true,
    consent: () => client.get_explicit_consent_status(),
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    choose: (share) => {
      if (share) {
        client.opt_in_capturing({ captureEventName: false })
      } else {
        // When storage was full at launch, posthog-js keeps the answer and the id in memory only, and a saved Share and
        // id would come back on the next launch. Removing a key works on a full quota, so both go first.
        try {
          localStorage.removeItem(CONSENT_KEY)
          localStorage.removeItem(`ph_${PERSISTENCE_NAME}`)
        } catch {
          // Storage that refuses the removal must not stop the off or the screen that waits on it.
        }
        // reset() clears the consent with the id, so it goes before the off, and the off is the answer that stays.
        client.reset(true)
        client.opt_out_capturing()
      }
      for (const listener of listeners) listener()
    },
    track: (event) => {
      const { name, ...properties } = event
      // A beacon goes out once and gets no answer, so the retry queue never holds it and never sends it after Off.
      client.capture(name, properties, { transport: 'sendBeacon' })
    },
  }
}
