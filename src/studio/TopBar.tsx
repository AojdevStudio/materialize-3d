import type { ReactNode } from 'react'
import { Icon } from './marks'
import { PROJECT_TABS, type ProjectTab } from './projectScreen'
import mark from '../../src-tauri/icons/128x128.png'
import gear from '../assets/icons/settings.svg?raw'

const TAB_LABELS: Record<ProjectTab, string> = {
  model: 'Model',
  conversation: 'Conversation',
  guide: 'Guide',
  files: 'Files',
}

type Actions = { onNew: () => void; onSettings: () => void }
type Mode =
  | { mode: 'plain' }
  | { mode: 'settings'; onClose: () => void; updates?: ReactNode }
  | (Actions & { mode: 'home'; onDesigns: () => void; onSearch: () => void })
  | (Actions & { mode: 'library'; onHome: () => void })
  | {
      mode: 'project'
      title: string
      tab: ProjectTab | null
      hasGuide: boolean
      versions?: { count: number; open: boolean; onToggle: () => void }
      onTab: (tab: ProjectTab) => void
      onHome: () => void
      onSettings: () => void
    }

export function SearchIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
      <circle cx="10" cy="10" r="7" /><path d="m15 15 6 6" />
    </svg>
  )
}

export default function TopBar(props: Mode) {
  const brand = <span className="brand" data-testid="brand"><img src={mark} alt="" width={23} height={23} />Materialize 3D</span>
  return (
    <header className="studio-top" data-tauri-drag-region="" data-mac={navigator.userAgent.includes('Mac')}>
      {brand}
      {'onHome' in props && (
        <button type="button" className="back-home" onClick={props.onHome}>
          <svg width="15" height="15" viewBox="0 0 24 24" aria-hidden="true"><path d="M15 6l-6 6 6 6" /></svg>
          Home
        </button>
      )}
      {props.mode === 'settings' && (
        <>
          <b className="top-title">Settings</b>
          {props.updates}
          <button type="button" className="done" onClick={props.onClose}>Done</button>
        </>
      )}
      {props.mode === 'project' && (
        <>
          {props.tab === null ? (
            <span className="top-title" title={props.title}>{props.title}</span>
          ) : (
            <nav className="top-tabs" role="tablist" aria-label="Project views">
              {PROJECT_TABS.map((tab) => (
                <button
                  key={tab}
                  type="button"
                  role="tab"
                  aria-selected={props.tab === tab}
                  disabled={tab === 'guide' && !props.hasGuide}
                  onClick={() => props.onTab(tab)}
                  data-testid={`${tab}-tab`}
                >
                  {TAB_LABELS[tab]}
                </button>
              ))}
            </nav>
          )}
          <div className="top-actions">
            {props.tab !== null && props.versions && props.versions.count >= 2 && (
              <button
                type="button"
                className="top-versions"
                aria-pressed={props.versions.open}
                onClick={props.versions.onToggle}
                data-testid="versions-button"
              >
                <svg width="17" height="17" viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M3 5v5h5M3 10a9 9 0 1 1 1 7M12 7v6l4 2" />
                </svg>
                Versions
              </button>
            )}
            <button type="button" aria-label="Settings" onClick={props.onSettings} data-testid="settings-open">
              <Icon className="side-icon" svg={gear} />
            </button>
          </div>
        </>
      )}
      {'onNew' in props && (
        <>
          <button type="button" className="make" aria-label="New design" aria-keyshortcuts="Meta+N" onClick={props.onNew}>
            <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v16M4 12h16" /></svg>
            What would you like to make?
            <kbd>⌘N</kbd>
          </button>
          <div className="top-actions">
            {'onDesigns' in props && (
              <>
                <button type="button" onClick={props.onDesigns}>
                  <svg width="17" height="17" viewBox="0 0 24 24" aria-hidden="true">
                    {[3, 14].flatMap(x => [3, 14].map(y => <rect key={x + '-' + y} x={x} y={y} width="7" height="7" rx="1" />))}
                  </svg>
                  All designs
                </button>
                <button type="button" aria-label="Search designs" onClick={props.onSearch}><SearchIcon /></button>
              </>
            )}
            <button type="button" aria-label="Settings" onClick={props.onSettings} data-testid="settings-open">
              <Icon className="side-icon" svg={gear} />
            </button>
          </div>
        </>
      )}
    </header>
  )
}
