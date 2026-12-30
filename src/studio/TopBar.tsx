import { UpdateBanner } from '../update/UpdateBanner'
import { BrandRow, Icon } from './marks'
import gear from '../assets/icons/settings.svg?raw'

type Props = {
  updatesOnly: boolean
  designs: boolean
  searching: boolean
  onDesigns: () => void
  onSearch: () => void
  onSettings: () => void
}

export default function TopBar({ updatesOnly, designs, searching, onDesigns, onSearch, onSettings }: Props) {
  return (
    // Keep the focused update panel mounted when a build returns to Files.
    <header className={updatesOnly ? 'studio-updates' : 'studio-top'} role={updatesOnly ? 'presentation' : undefined}>
      {!updatesOnly && <BrandRow />}
      {!updatesOnly && <button type="button" className="designs" aria-expanded={designs} onClick={onDesigns}>Designs</button>}
      <div className={updatesOnly ? undefined : 'update-slot'}><UpdateBanner /></div>
      {!updatesOnly && (
        <>
          <button type="button" aria-label="Search designs" aria-expanded={searching} onClick={onSearch}>
            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <circle cx="10" cy="10" r="7" />
              <path d="m15 15 6 6" />
            </svg>
          </button>
          <button type="button" aria-label="Settings" onClick={onSettings} data-testid="settings-open">
            <Icon className="side-icon" svg={gear} />
          </button>
        </>
      )}
    </header>
  )
}
