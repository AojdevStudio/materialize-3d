import { version } from '../../package.json'

/**
 * Usage data, off until the person picks Share. Each event goes straight to PostHog's capture API in one request. No
 * PostHog library runs, so nothing is captured on its own: no clicks, no page views, no screen recordings, no surveys.
 * No app calls it yet. Before one asks, the privacy page (site/src/privacy.tsx) must say exactly what this file sends.
 */

/** Which app sends. The iPhone and the iPad both send `ios`. */
export type Site = 'ios' | 'desktop'

export const SCREENS = ['chats', 'chat', 'settings', 'start', 'setup'] as const
export const FEATURES = ['paired', 'message_sent'] as const
export type Screen = (typeof SCREENS)[number]
export type Feature = (typeof FEATURES)[number]

/** Every event the apps send. A name from a fixed list is the only detail an event carries. */
export type AppEvent = { name: 'app_opened' } | { name: 'screen_viewed'; screen: Screen } | { name: 'feature_used'; feature: Feature }

/**
 * The person's answer, kept on the device. `asking` is the desktop's: its first part was built, so its bar asks until
 * it is answered. Only `shared` sends.
 */
export type Consent = 'unasked' | 'asking' | 'shared' | 'declined'

/** Where events go. The build sets both from `VITE_POSTHOG_KEY` and `VITE_POSTHOG_HOST`. */
export interface PostHogConfig {
  key: string
  endpoint: string
}

/** The build's PostHog project, or null when the build has no key or no valid host. Then nothing asks and nothing sends. */
export function postHogConfig(env: { VITE_POSTHOG_KEY?: string; VITE_POSTHOG_HOST?: string }): PostHogConfig | null {
  const { VITE_POSTHOG_KEY: key, VITE_POSTHOG_HOST: host } = env
  if (!key || !host) return null
  try {
    const endpoint = new URL('/i/v0/e/', host)
    // Usage data goes out only over HTTPS, the rule release-ios.sh holds the iOS build's host to.
    return endpoint.protocol === 'https:' ? { key, endpoint: endpoint.href } : null
  } catch {
    return null
  }
}

const CONSENT_KEY = 'm3d.analytics.consent'
const ID_KEY = 'm3d.analytics.id'

export type Analytics = ReturnType<typeof createAnalytics>

/**
 * `held` starts sending on hold, for an app that sends only once a screen lets go of it. The device keeps the answer and
 * the id. One the device refuses to save holds in memory for this launch, and a refused save never undoes an
 * off.
 */
export function createAnalytics(site: Site, config: PostHogConfig | null, storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> = localStorage, held = false) {
  const listeners = new Set<() => void>()
  // What the device refused to save, which holds until a later save works.
  let unsaved: { consent: Consent | null; id: string | null } = { consent: null, id: null }
  // The answer shown before a choice the device refused to save, or null when the last choice was saved. The ask that
  // showed that answer stays open and says so, the switch says so too, and the next launch asks again.
  let refusedFrom: Consent | null = null
  // Every send of the current run of sharing. Turning sharing off, or a hold, aborts them, so none on its way goes out.
  let sending = new AbortController()
  const abort = () => {
    sending.abort()
    sending = new AbortController()
  }

  const consent = (): Consent => {
    if (unsaved.consent !== null) return unsaved.consent
    const kept = storage.getItem(CONSENT_KEY)
    return kept === 'asking' || kept === 'shared' || kept === 'declined' ? kept : 'unasked'
  }
  /** Applies `next` and saves it for the next launch. Answers whether the device took the save. */
  const keep = (next: Consent): boolean => {
    // The anonymous id lives only while sharing, so turning sharing off and on again starts a new one.
    const newRun = next !== 'shared' || consent() !== 'shared'
    if (next !== 'shared') {
      unsaved = { consent: unsaved.consent, id: null }
      abort()
    }
    try {
      // Removing never runs out of space. An off removes the saved answer first, so an off that stops after any of its
      // writes still reads as off at the next launch. An id that such an off left behind goes at the next Share.
      if (next !== 'shared') storage.removeItem(CONSENT_KEY)
      if (newRun) storage.removeItem(ID_KEY)
      storage.setItem(CONSENT_KEY, next)
      unsaved = { consent: null, id: unsaved.id }
      return true
    } catch {
      unsaved = { consent: next, id: unsaved.id }
      return false
    }
  }
  const tell = () => {
    for (const listener of listeners) listener()
  }

  return {
    /** Whether this build can send at all. Without it, nothing asks. */
    enabled: config !== null,
    consent,
    refusedFrom: () => refusedFrom,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    choose: (share: boolean) => {
      // A second refused try keeps the answer the first one was made from, so the ask it came from stays open.
      const from = refusedFrom ?? consent()
      refusedFrom = keep(share ? 'shared' : 'declined') ? null : from
      tell()
    },
    /** The desktop's first built part starts its ask. An answer given before stays. */
    partBuilt: () => {
      if (consent() !== 'unasked') return
      // A refused save still asks for this launch. Nothing was answered, so there is no failed choice to report.
      keep('asking')
      tell()
    },
    /**
     * While held, nothing sends whatever the answer, and a hold aborts every send still on its way.
     */
    hold: (on: boolean) => {
      held = on
      if (on) abort()
    },
    track: (event: AppEvent) => {
      if (config === null || held || consent() !== 'shared') return
      let id = unsaved.id ?? storage.getItem(ID_KEY)
      if (id === null) {
        id = crypto.randomUUID()
        try {
          storage.setItem(ID_KEY, id)
        } catch {
          unsaved = { consent: unsaved.consent, id }
        }
      }
      const detail = event.name === 'screen_viewed' ? { screen: event.screen } : event.name === 'feature_used' ? { feature: event.feature } : {}
      const body = {
        api_key: config.key,
        event: event.name,
        distinct_id: id,
        properties: {
          ...detail,
          site,
          environment: import.meta.env.MODE,
          release: version,
          // An anonymous event: PostHog makes no person profile for the id and looks up no location from the address.
          $process_person_profile: false,
          $geoip_disable: true,
        },
      }
      // A lost event is fine, so a failed or aborted send is dropped.
      void fetch(config.endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        keepalive: true,
        signal: sending.signal,
      }).catch(() => {})
    },
  }
}
