import type { ReactNode } from 'react'

/** The phone's line icons, drawn on one 20 px grid with one stroke. Each sits beside its word, so none is announced. */
function Icon({ children }: { children: ReactNode }) {
  return (
    <svg className="mobile-icon" viewBox="0 0 20 20" width={22} height={22} aria-hidden="true" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round">
      {children}
    </svg>
  )
}

export const BackIcon = () => (
  <Icon>
    <path d="M12.5 4L6.5 10l6 6" />
  </Icon>
)
export const ChatIcon = () => (
  <Icon>
    <path d="M3 4.5h14v9.5H9l-4 3v-3H3z" />
  </Icon>
)
export const ModelIcon = () => (
  <Icon>
    <path d="M10 2.5l6.5 3.7v7.6L10 17.5l-6.5-3.7V6.2zM3.5 6.2L10 10l6.5-3.8M10 10v7.5" />
  </Icon>
)
export const RefreshIcon = () => (
  <Icon>
    <path d="M16 10a6 6 0 1 1-1.8-4.3M16 3v3.4h-3.4" />
  </Icon>
)
export const SettingsIcon = () => (
  <Icon>
    <path d="M3 6h7M14 6h3M3 14h3M10 14h7" />
    <circle cx="12" cy="6" r="2" />
    <circle cx="8" cy="14" r="2" />
  </Icon>
)
