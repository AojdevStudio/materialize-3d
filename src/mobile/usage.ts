import { createAnalytics, postHogConfig } from '../analytics/analytics'

/**
 * The phone's usage data. Off until the person picks Share in the ask or in Settings. Only a real pairing's screens
 * track (MobileApp.tsx), so the pairing screen and the demo send nothing.
 */
export const analytics = createAnalytics('ios', postHogConfig(import.meta.env))
