import { useEffect, useState } from 'react'

/**
 * Quiet isometric drafting drawing shown before any real model file exists.
 * Uses neutral geometric calibration lines and a blank build-volume prism so it
 * is unmistakably a drafting space and never pretends to be the person's part.
 */
export function BuildPlaceholder({ stage }: { stage: string }) {
  const [hidden, setHidden] = useState(() => (typeof document !== 'undefined' ? document.hidden : false))

  useEffect(() => {
    const onVisibility = () => setHidden(document.hidden)
    document.addEventListener('visibilitychange', onVisibility)
    return () => document.removeEventListener('visibilitychange', onVisibility)
  }, [])

  return (
    <div
      className="build-placeholder"
      data-stage={stage}
      data-paused={hidden ? 'true' : 'false'}
      data-testid="build-placeholder"
      role="img"
      aria-label="Drafting workspace — your part will appear here once built"
    >
      <svg className="build-placeholder-svg" viewBox="0 0 560 440" fill="none" aria-hidden="true">
        {/* Quiet isometric drafting grid */}
        <g className="draft-grid" stroke="currentColor" strokeWidth="1" strokeLinecap="round">
          <path d="M90 278 L280 374 L470 278 L280 182 Z" />
          <path d="M137.5 254 L327.5 350" />
          <path d="M185 230 L375 326" />
          <path d="M232.5 206 L422.5 302" />
          <path d="M422.5 254 L232.5 350" />
          <path d="M375 230 L185 326" />
          <path d="M327.5 206 L137.5 302" />
        </g>

        {/* Neutral build-volume guide box (dashed construction bounds) */}
        <g className="draft-volume" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <path className="draft-back" d="M280 76 L280 182 M280 182 L176 234 M280 182 L384 234" strokeDasharray="5 6" />
          <path className="draft-outline" d="M176 128 L280 76 L384 128 L280 180 Z" />
          <path className="draft-outline" d="M176 128 L176 234 L280 286 L384 234 L384 128" />
          <path className="draft-outline" d="M280 180 L280 286" />
        </g>

        {/* Subtle axis ticks & origin crosshair */}
        <g className="draft-axes" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
          <path d="M280 286 L280 112" />
          <path d="M274 120 L280 110 L286 120" />
          <path d="M160 288 L280 348" />
          <path d="M400 288 L280 348" />
          <circle cx="280" cy="286" r="3.5" fill="currentColor" stroke="none" />
        </g>

        {/* Subtle blueprint measurement brackets (blank — no fake numbers) */}
        <g className="draft-ticks" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round">
          <path d="M154 128 L154 234 M148 128 L160 128 M148 234 L160 234" />
          <path d="M176 254 L280 306 M172 259 L180 249 M276 311 L284 301" />
        </g>
      </svg>
    </div>
  )
}
