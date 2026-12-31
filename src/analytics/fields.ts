/**
 * The fixed lists that bound what a usage event can hold. They live apart from analytics.ts so that runners which must
 * not load posthog-js can read them: the Playwright fixture (posthog.fixture.ts) and the privacy claims check
 * (scripts/ci/privacy-claims.test.ts), which fails when a name here has no phrase on the privacy page.
 */

/** The screens `screen_viewed` may name. */
export const SCREENS = ['chats', 'chat', 'settings', 'start', 'setup'] as const
/** The features `feature_used` may name. */
export const FEATURES = ['paired', 'message_sent', 'size_changed'] as const

/** Every property an event may hold once it passes `gate` in analytics.ts. */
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
