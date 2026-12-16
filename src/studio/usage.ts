import { createAnalytics, postHogConfig } from '../analytics/analytics'

/** The desktop's usage data. Off until the person picks Share in the bar or in Settings, Privacy. */
export const analytics = createAnalytics('desktop', postHogConfig(import.meta.env))

/** Set once a part is built on this computer, so the bar asks from then on, in any chat, until it is answered. */
export const PART_BUILT = 'm3d.analytics.partBuilt'
