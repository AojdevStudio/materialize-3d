import type { ReactNode } from 'react'

/** The phone's line icons, drawn on one 20 px grid with one stroke. Each sits beside its word, so none is announced. */
export function Icon({ children }: { children: ReactNode }) {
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
export const SearchIcon = ({ empty = false }: { empty?: boolean }) => (
  <Icon>
    <circle cx="8.5" cy="8.5" r="6.5" />
    <path d="M13.5 13.5L18 18" />
    {empty && <path d="M6.5 6.5l4 4m0-4l-4 4" />}
  </Icon>
)
export const CloseIcon = ({ circled = false }: { circled?: boolean }) => (
  <Icon>
    {circled ? <><circle cx="10" cy="10" r="8" /><path d="M7.5 7.5l5 5m0-5l-5 5" /></> : <path d="M5 5l10 10M15 5L5 15" />}
  </Icon>
)
export const FilterIcon = () => <Icon><path d="M2 5h16M5 10h10M8 15h4" /></Icon>
export const ListIcon = () => <Icon><path d="M2 5h.1M2 10h.1M2 15h.1M6 5h12M6 10h12M6 15h12" /></Icon>
export const CheckIcon = () => <Icon><path d="M3.5 10l4 4 9-9" /></Icon>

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

export const DesignsIcon = () => (
  <Icon>
    <rect x="2.5" y="2.5" width="15" height="15" rx="2" />
    <path d="M3 7h14M8 7v10" />
  </Icon>
)

export const MacIcon = () => (
  <Icon>
    <rect x="2" y="3" width="16" height="11" rx="2" />
    <path d="M10 14v3M7 17h6" />
  </Icon>
)

export const NextIcon = () => (
  <Icon>
    <path d="M7.5 4l6 6-6 6" />
  </Icon>
)

export const standingIcons = {
  progress: <Icon><path d="M17 10a7 7 0 1 1-7-7" /></Icon>,
  printed: <Icon><path d="M1.5 11l4 4L15 5.5M9 14l1 1 8.5-8.5" /></Icon>,
  ready: <Icon><circle cx="10" cy="10" r="8" /><path d="M6 10l3 3 5-6" /></Icon>,
  model: <ModelIcon />,
  empty: <Icon><circle cx="10" cy="10" r="7.5" strokeDasharray="3 3" /></Icon>,
  unknown: <Icon><circle cx="10" cy="10" r="8" /><path d="M7.5 8a2.5 2.5 0 1 1 4 2l-1.5 1.5M10 14h.01" /></Icon>,
}

export const FilesIcon = () => <Icon><path d="M7 2h7l3 3v10H7zM3 6v12h10" /></Icon>
export const ShareIcon = () => <Icon><path d="M6 9H3v9h14V9h-3M10 12V2m-4 4 4-4 4 4" /></Icon>
export const PrintIcon = () => <Icon><path d="m2 6 8-4 8 4-8 4zM2 10l8 4 8-4M2 14l8 4 8-4" /></Icon>
