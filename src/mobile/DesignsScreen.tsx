import { useEffect, useState, type ReactNode, type Ref } from 'react'
import type { MobileChat } from '../../sidecar/src/protocol'
import { standingLine, when } from './designs'
import { DesignsIcon, MacIcon, ModelIcon, NextIcon, RefreshIcon, SettingsIcon, standingIcons } from './icons'
import { deviceName } from './live'
import type { PairedView } from './paired'

const tabs = [
  { id: 'designs', label: 'Designs', Icon: DesignsIcon },
  { id: 'settings', label: 'Settings', Icon: SettingsIcon },
] as const

export type Navigation = { tab: (typeof tabs)[number]['id']; open: string | null }

type Props = {
  view: PairedView
  tab: Navigation['tab']
  /** The demo has no Mac, so it says nothing of a connection. */
  demo: boolean
  sidebar: boolean
  inert: boolean
  title: Ref<HTMLHeadingElement>
  onTab: (tab: Navigation['tab']) => void
  onOpen: (id: string) => void
  refresh: () => void
  children: ReactNode
}

function DesignRow({ chat, online, now, onOpen }: { chat: MobileChat; online: boolean; now?: number; onOpen: Props['onOpen'] }) {
  const line = standingLine(chat.status, online)
  const recent = now === undefined
  return (
    <button
      type="button"
      className="design-row"
      aria-labelledby={recent ? undefined : `design-${chat.id}`}
      aria-describedby={recent ? undefined : `standing-${chat.id} time-${chat.id}`}
      onClick={() => onOpen(chat.id)}
    >
      <span className="design-tile" role="img" aria-label={chat.title} aria-hidden={recent}>
        <ModelIcon />
      </span>
      <span className="design-copy">
        <span className="design-title">
          <strong id={recent ? undefined : `design-${chat.id}`}>{chat.title}</strong>
          {!recent && <span id={`time-${chat.id}`}>{when(chat.status.lastMs, now)}</span>}
        </span>
        <span id={recent ? undefined : `standing-${chat.id}`} className="design-standing" data-tone={line.tone}>
          {!recent && standingIcons[line.icon]}
          {recent ? line.label : line.text}
        </span>
      </span>
      {!recent && <NextIcon />}
    </button>
  )
}

function Loading() {
  return (
    <>
      <p role="status">Loading designs from your Mac</p>
      <div aria-hidden="true" className="design-loading">
        <span /><span /><span /><span />
      </div>
    </>
  )
}

/** Only a successful read can say that the Mac has no designs. */
function DesignList({ view, now, onOpen, refresh }: Pick<Props, 'view' | 'onOpen' | 'refresh'> & { now: number }) {
  const { chats, link, error, reading } = view
  const offline = link === 'offline'
  if (!chats?.length) {
    // Said offline too: a Mac that refuses this device is not one to wake.
    if (error)
      return (
        <div className="design-state" role="alert">
          <RefreshIcon />
          <h2>Designs didn't load</h2>
          <p>{error}</p>
          <button type="button" className="mobile-primary" onClick={refresh}>Load again</button>
        </div>
      )
    if (offline) return null
    if (chats === null || reading) return <Loading />
    return (
      <div className="design-state">
        <ModelIcon />
        <h2>Your first design</h2>
        <p>Start a design on your Mac. It will show up here.</p>
      </div>
    )
  }
  return (
    <>
      {error && (
        <p className="mobile-error" role="alert">
          {error}{' '}
          <button type="button" className="mobile-link" onClick={refresh}>Try again</button>
        </p>
      )}
      {!offline && (
        <div className="design-card">
          <h2>Start new designs on your Mac</h2>
          <p>For now, designs start on your Mac. They show up here, and you can reply from this {deviceName()}.</p>
        </div>
      )}
      <h2>{offline ? 'As your Mac left them' : 'Recent designs'}</h2>
      <ul>
        {chats.map((chat) => (
          <li key={chat.id}>
            <DesignRow chat={chat} online={link === 'connected'} now={now} onOpen={onOpen} />
          </li>
        ))}
      </ul>
    </>
  )
}

/** Keep the list mounted under Settings so the browser holds its scroll position. */
export default function DesignsScreen({ view, tab, demo, sidebar, inert, title, onTab, onOpen, refresh, children }: Props) {
  const { chats, link, reading, readMs, forgetError } = view
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const tick = () => setNow(Date.now())
    const timer = setInterval(tick, 60_000)
    // iOS stops the timer in the background, so the times are read again on the way back.
    document.addEventListener('visibilitychange', tick)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [])
  const offline = link === 'offline'
  const age = readMs === null ? null : when(readMs, now)
  const elapsed = age === 'Just now' || age === 'Yesterday' ? age.toLowerCase() : age
  const connection = !demo && (
    <span className="design-link" data-tone={link}>
      <MacIcon />
      {offline ? (elapsed ? `Mac offline · Last seen ${elapsed}` : 'Mac offline') : link === 'connected' ? 'Mac connected' : 'Connecting'}
    </span>
  )
  return (
    <div inert={inert} className={sidebar ? 'designs-shell with-sidebar' : 'designs-shell'}>
      <nav className="mobile-actions">
        {sidebar && <strong className="design-brand"><ModelIcon /> Materialize 3D</strong>}
        {tabs.map(({ id, label, Icon }) => (
          <button type="button" key={id} className="mobile-nav" aria-current={tab === id ? 'page' : undefined} onClick={() => onTab(id)}>
            <Icon />
            {label}
          </button>
        ))}
        {sidebar && (
          <>
            {!!chats?.length && (
              <div className="design-recent">
                <h2>Recent designs</h2>
                {chats.slice(0, 4).map((chat) => (
                  <DesignRow key={chat.id} chat={chat} online={link === 'connected'} onOpen={onOpen} />
                ))}
              </div>
            )}
            {connection}
          </>
        )}
      </nav>
      <section className="mobile-chats" hidden={tab !== 'designs'}>
        <h1 ref={title} tabIndex={-1}>Designs</h1>
        <div className="design-sync">
          {/* The sidebar's foot says it on a tablet. Offline it is said here too, beside what to do about it. */}
          {(!sidebar || offline) && connection}
          {!offline && (
            <button type="button" className="mobile-link" aria-label="Refresh" aria-describedby="design-read" onClick={refresh}>
              <RefreshIcon />
              <span id="design-read">{reading ? 'Refreshing' : elapsed ? `Synced ${elapsed}` : 'Refresh'}</span>
            </button>
          )}
        </div>
        {offline && (
          <div className="design-card">
            <p>Wake your Mac and open Materialize 3D. You can still write replies here.</p>
            <button type="button" className="mobile-link" aria-label="Check again" onClick={refresh}>
              <RefreshIcon />{reading ? 'Checking' : 'Check again'}
            </button>
          </div>
        )}
        {forgetError && tab === 'designs' && <p className="mobile-error" role="alert">{forgetError}</p>}
        <DesignList view={view} now={now} onOpen={onOpen} refresh={refresh} />
      </section>
      {children}
    </div>
  )
}
