import { BrandRow, Icon } from './marks'
import gear from '../assets/icons/settings.svg?raw'

type Props = {
  expanded: boolean
  onDesigns: () => void
  onSearch: () => void
  onSettings: () => void
}

export default function TopBar({ expanded, onDesigns, onSearch, onSettings }: Props) {
  return (
    <header className="studio-top">
      <BrandRow />
      <button type="button" className="designs" aria-expanded={expanded} onClick={onDesigns}>Designs</button>
      <div className="update-slot" />
      <button type="button" aria-label="Search designs" onClick={onSearch}>
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
          <circle cx="10" cy="10" r="7" />
          <path d="m15 15 6 6" />
        </svg>
      </button>
      <button type="button" aria-label="Settings" onClick={onSettings} data-testid="settings-open">
        <Icon className="side-icon" svg={gear} />
      </button>
    </header>
  )
}
