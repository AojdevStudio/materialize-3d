import { openUrl } from '@tauri-apps/plugin-opener'
import { useRef, useState, useSyncExternalStore } from 'react'
import { PRIVACY_PAGE, type Analytics, type Consent } from './analytics'

/** The ask's line, the same on the phone and the desktop. */
export const ASK_TEXT = 'Share which screens and features you use, and the app version. No chat text, file names, or personal data. It goes to PostHog.'
export const SWITCH_TEXT = 'Which screens and features you use, and the app version. No chat text, file names, or personal data. Sent to PostHog.'

export function useConsent(analytics: Analytics): Consent {
  return useSyncExternalStore(analytics.subscribe, analytics.consent)
}

/**
 * The privacy page link. A page that fails to open says so beside the link. Each try clears the last error, and only
 * the latest try may set one, so a slow failure never hides a later success.
 */
export function PrivacyLink({ className, label = 'Privacy page' }: { className: string; label?: string }) {
  const [error, setError] = useState<string | null>(null)
  const latest = useRef(0)
  const open = () => {
    const attempt = ++latest.current
    setError(null)
    void openUrl(PRIVACY_PAGE).catch((err: unknown) => {
      if (attempt === latest.current) setError(String(err))
    })
  }
  return (
    <>
      <button type="button" className={className} onClick={open}>
        {label}
      </button>
      {error !== null && (
        <span className="usage-link-error" role="alert">
          {error}
        </span>
      )}
    </>
  )
}

/** Don't share and Share, which look the same so neither is the easy one. */
export function AskButtons({ analytics, className }: { analytics: Analytics; className: string }) {
  return (
    <>
      <button type="button" className={className} onClick={() => analytics.choose(false)}>
        Don't share
      </button>
      <button type="button" className={className} onClick={() => analytics.choose(true)}>
        Share
      </button>
    </>
  )
}

/** The setting both apps show. Off unless the person picked Share. */
export function UsageSwitch({ id, analytics, linkClass }: { id: string; analytics: Analytics; linkClass: string }) {
  const consent = useConsent(analytics)
  return (
    <div className="setup-switch">
      <input
        id={id}
        type="checkbox"
        role="switch"
        checked={consent === 'granted'}
        aria-describedby={`${id}-about`}
        onChange={(event) => analytics.choose(event.target.checked)}
      />
      <label htmlFor={id}>Share usage data</label>
      <span id={`${id}-about`} className="setup-detail">
        {SWITCH_TEXT}
      </span>
      <span className="setup-detail">
        <PrivacyLink className={linkClass} />
      </span>
    </div>
  )
}
