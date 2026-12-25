import { useEffect, useRef, useState, type ReactNode, type Ref } from 'react'
import type { MobileChat } from '../../sidecar/src/protocol'
import { standingLine, standings, when, type Standing } from './designs'
import { matches, shown } from './find'
import {
  BackIcon, CheckIcon, CloseIcon, DesignsIcon, FilterIcon, ListIcon, MacIcon, ModelIcon, NextIcon, RefreshIcon, SearchIcon, SettingsIcon, standingIcons,
} from './icons'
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

type Page = { kind: 'all' } | { kind: 'standing'; standing: Standing } | { kind: 'search'; query: string }

type Rows = Pick<Props, 'onOpen'> & { chats: MobileChat[]; online: boolean; now: number }

function DesignRows({ chats, online, now, onOpen }: Rows) {
  return (
    <ul>
      {chats.map((chat) => (
        <li key={chat.id}>
          <DesignRow chat={chat} online={online} now={now} onOpen={onOpen} />
        </li>
      ))}
    </ul>
  )
}

/** A list read that failed while the last list stays on screen. */
function ListError({ error, refresh }: { error: string | null; refresh: () => void }) {
  return error && (
    <p className="mobile-error" role="alert">
      {error}{' '}
      <button type="button" className="mobile-link" onClick={refresh}>Try again</button>
    </p>
  )
}

const count = (n: number) => (n === 1 ? '1 design' : `${n} designs`)

function Search({ chats, query, change, back, failure, ...rows }: Rows & { query: string; change: (text: string) => void; back: () => void; failure: ReactNode }) {
  const field = useRef<HTMLInputElement>(null)
  const results = chats.filter((chat) => matches(chat.title, query))
  const clear = () => {
    change('')
    field.current?.focus()
  }
  return (
    <>
      <div className="design-search">
        <div className="design-bar">
          <button type="button" aria-label="Back" onClick={back}><BackIcon /></button>
          <h1>Search designs</h1>
        </div>
        <div className="design-field">
          <SearchIcon />
          <input
            ref={field}
            autoFocus
            type="search"
            aria-label="Search designs"
            enterKeyHint="search"
            autoCorrect="off"
            autoCapitalize="none"
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(event) => change(event.target.value)}
          />
          {query && <button type="button" aria-label="Clear text" onClick={clear}><CloseIcon circled /></button>}
        </div>
      </div>
      {failure}
      <span className="design-count" role="status">{count(results.length)}</span>
      {results.length ? (
        <>
          <h2>Designs</h2>
          <DesignRows {...rows} chats={results} />
        </>
      ) : (
        <div className="design-state design-miss">
          <SearchIcon empty />
          <h2>No matches</h2>
          <p>Check the spelling or try part of a design name.</p>
          <button type="button" className="mobile-secondary" onClick={clear}>Clear search</button>
        </div>
      )}
    </>
  )
}

const choices = [null, 'working', 'made', 'ready', 'printed', 'empty'] as const

function FilterSheet({ standing, close, apply }: { standing: Standing | null; close: () => void; apply: (choice: Standing | null) => void }) {
  const [choice, setChoice] = useState(standing)
  const sheet = useRef<HTMLDialogElement>(null)
  // The browser's own modal: it closes on Escape wherever the focus is, and nothing behind it can be reached.
  useEffect(() => sheet.current?.showModal(), [])
  return (
    <dialog ref={sheet} className="mobile-sheet design-filter" aria-labelledby="filter-title" onClose={close}>
      <div className="design-bar">
        <button type="button" aria-label="Close" onClick={close}><CloseIcon /></button>
        <h2 id="filter-title">Filter designs</h2>
      </div>
      <h3 id="filter-options">Show designs</h3>
      <div role="radiogroup" aria-labelledby="filter-options">
        {choices.map((value) => (
          <label key={value ?? 'all'}>
            <input type="radio" name="standing" checked={choice === value} onChange={() => setChoice(value)} />
            {value ? standingIcons[standings[value].icon] : <ListIcon />}
            <span>{value ? standings[value].label : 'All designs'}</span>
            {choice === value && <CheckIcon />}
          </label>
        ))}
      </div>
      <button type="button" className="mobile-primary" onClick={() => apply(choice)}>
        <FilterIcon /> Show results
      </button>
    </dialog>
  )
}

const noDesigns: Record<Standing, string> = {
  working: 'No designs are working right now.',
  made: 'No designs have a model without a print file right now.',
  ready: 'No designs are ready to print right now.',
  printed: 'No designs are marked printed right now.',
  empty: 'No designs are waiting for a model right now.',
}

/** Only a successful read can say that the Mac has no designs. */
function DesignList({ view, refresh, now, onOpen, standing, filter, showAll }: Pick<Props, 'view' | 'refresh' | 'onOpen'> & {
  now: number
  standing: Standing | null
  filter: ReactNode
  showAll: () => void
}) {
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
  const results = shown(chats, standing)
  return (
    <>
      <ListError error={error} refresh={refresh} />
      {!standing && !offline && (
        <div className="design-card">
          <h2>Start new designs on your Mac</h2>
          <p>For now, designs start on your Mac. They show up here, and you can reply from this {deviceName()}.</p>
        </div>
      )}
      <div className="design-heading">
        {standing ? (
          <>
            <button type="button" className="design-chip" aria-label={`Remove the filter ${standings[standing].label}`} onClick={showAll}>
              <span>{standings[standing].label}</span> <CloseIcon />
            </button>
            <span role="status">{count(results.length)}</span>
          </>
        ) : <h2>{offline ? 'As your Mac left them' : 'Recent designs'}</h2>}
        {filter}
      </div>
      {standing && !results.length ? <p>{noDesigns[standing]}</p> : <DesignRows chats={results} now={now} online={link === 'connected'} onOpen={onOpen} />}
      {standing && <button type="button" className="mobile-link design-all" onClick={showAll}>Show all designs</button>}
    </>
  )
}

/** Keep the list mounted under Settings so the browser holds its scroll position. */
export default function DesignsScreen({ view, tab, demo, sidebar, inert, title, onTab, onOpen, refresh, children }: Props) {
  const { chats, link, reading, readMs, error, forgetError } = view
  const [page, setPage] = useState<Page>({ kind: 'all' })
  const [choosing, setChoosing] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const opener = useRef<HTMLButtonElement>(null)
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const tick = () => setNow(Date.now())
    tick()
    const timer = setInterval(tick, 60_000)
    // iOS stops the timer in the background, so the times are read again on the way back.
    document.addEventListener('visibilitychange', tick)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [])
  const offline = link === 'offline'
  const canFind = !!chats?.length
  // With no designs there is nothing to find, so the next one is not met by an old search or filter.
  if (!canFind && page.kind !== 'all') setPage({ kind: 'all' })
  if (!canFind && choosing) setChoosing(false)
  const standing = page.kind === 'standing' ? page.standing : null
  const showAll = () => setPage({ kind: 'all' })
  useEffect(() => {
    if (choosing) return () => trigger.current?.focus()
  }, [choosing])
  const searching = page.kind === 'search'
  useEffect(() => {
    if (searching) return () => opener.current?.focus()
  }, [searching])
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
        {page.kind === 'search' && chats?.length ? (
          <Search
            chats={chats}
            online={link === 'connected'}
            now={now}
            onOpen={onOpen}
            query={page.query}
            change={(query) => setPage({ kind: 'search', query })}
            back={showAll}
            failure={<ListError error={error} refresh={refresh} />}
          />
        ) : (
          <>
            <div className="design-heading">
              <h1 ref={title} tabIndex={-1}>Designs</h1>
              {canFind && (
                <button ref={opener} type="button" aria-label="Search designs" onClick={() => setPage({ kind: 'search', query: '' })}>
                  <SearchIcon />
                </button>
              )}
            </div>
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
            <DesignList
              view={view}
              refresh={refresh}
              now={now}
              onOpen={onOpen}
              standing={standing}
              showAll={showAll}
              filter={canFind && (
                <button ref={trigger} type="button" className="design-filter-open" aria-label="Filter designs" aria-haspopup="dialog" onClick={() => setChoosing(true)}>
                  {/* Beside a filter and its count a phone has room for one word. */}
                  <FilterIcon /> {standing ? 'Filter' : 'Filter designs'}
                </button>
              )}
            />
          </>
        )}
      </section>
      {choosing && (
        <FilterSheet
          standing={standing}
          close={() => setChoosing(false)}
          apply={(choice) => {
            setPage(choice ? { kind: 'standing', standing: choice } : { kind: 'all' })
            setChoosing(false)
          }}
        />
      )}
      {children}
    </div>
  )
}
