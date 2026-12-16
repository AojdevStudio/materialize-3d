import { createAnalytics, postHogConfig } from '../analytics/analytics'

/**
 * The phone's usage data. Off until the person picks Share in the ask or in Settings. Only a real pairing tracks
 * (MobileApp.tsx), so the demo sends nothing. A message sent before Forget can still report when the computer takes it.
 */
export const analytics = createAnalytics('ios', postHogConfig(import.meta.env))
