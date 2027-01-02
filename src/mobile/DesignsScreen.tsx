import { useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode, type Ref } from 'react'
import type { MobileChat } from '../../sidecar/src/protocol'
import { standingLine, standings, when, type Standing } from './designs'
import { libraryViews, matches, shown, type LibraryView } from './find'
import { DemoBanner, DesignPicture, FeaturedDesign } from './DemoGuide'
import DesignShelf, { previewVersion, ShelfSettingsIcon, StartBar } from './DesignShelf'
import { canPreview } from './remote'
import LibraryScreen from './LibraryScreen'
import {
  BackIcon, CheckIcon, CloseIcon, DesignsIcon, FilterIcon, ListIcon, MacIcon, ModelIcon, NextIcon, RefreshIcon, SearchIcon, SettingsIcon, standingIcons,
} from './icons'
import type { Sender } from './outbox'
import NewDesign from './NewDesign'
import type { PairedView } from './paired'
import { openSheet } from './sheet'

const tabs = [
  { id: 'designs', label: 'Designs', Icon: DesignsIcon },
  { id: 'library', label: 'Library', Icon: ModelIcon },
  { id: 'settings', label: 'Settings', Icon: SettingsIcon },
] as const

/** The side of a design a person asked for: its chat, or its model from a tile of the Library. */
export type Side = 'chat' | 'model'
export type Navigation = { tab: (typeof tabs)[number]['id']; open: { id: string; side: Side } | null }

type Props = {
  view: PairedView
  tab: Navigation['tab']
  notice?: string
  sidebar: boolean
  inert: boolean
  title: Ref<HTMLHeadingElement>
  onTab: (tab: Navigation['tab']) => void
  onOpen: (id: string, side?: Side) => void
  refresh: () => void
  mac: string
  start?: () => Sender
  children: ReactNode
}

function DesignRow({ chat, online, now, onOpen }: { chat: MobileChat; online: boolean; now?: number; onOpen: Props['onOpen'] }) {
  const line = standingLine(chat.status, online)
  const checking = useContext(DemoBanner) && chat.status.running
  const recent = now === undefined
  const id = useId()
  return (
    <button
      type="button"
      className="design-row"
      aria-labelledby={recent ? undefined : `design-${id}`}
      aria-describedby={recent ? undefined : `standing-${id} time-${id}`}
      onClick={() => onOpen(chat.id)}
    >
      <span className="design-tile" role="img" aria-label={chat.title} aria-hidden={recent}>
        <DesignPicture id={chat.id} />
      </span>
      <span className="design-copy">
        <span className="design-title">
          <strong id={recent ? undefined : `design-${id}`}>{chat.title}</strong>
          {!recent && <span id={`time-${id}`}>{when(chat.status.lastMs, now)}</span>}
        </span>
        <span id={recent ? undefined : `standing-${id}`} className="design-standing" data-tone={line.tone}>
          {!recent && standingIcons[line.icon]}
          {recent ? line.label : checking ? 'Working · checking the walls' : line.text}
        </span>
      </span>
      {!recent && <NextIcon />}
    </button>
  )
}

function Loading() {
  const demo = useContext(DemoBanner)
  return (
    <>
      <p role="status">{demo ? 'Loading the sample designs' : 'Loading designs from your Mac'}</p>
      <div aria-hidden="true" className="design-loading">
        <span /><span /><span /><span />
      </div>
    </>
  )
}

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
      <span className="design-unseen" role="status">{count(results.length)}</span>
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
  const banner = useContext(DemoBanner)
  const sheet = useRef<HTMLDialogElement>(null)
  // The browser's own modal: it closes on Escape wherever the focus is, and nothing behind it can be reached.
  useEffect(() => openSheet(sheet.current), [])
  return (
    <dialog ref={sheet} className="mobile-sheet design-filter" aria-labelledby="filter-title" onClose={close}>
      <div className="design-bar">
        <button type="button" aria-label="Close" onClick={close}><CloseIcon /></button>
        <h2 id="filter-title">Filter designs</h2>
      </div>
      {banner}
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

function Browse({ heading, failure, children, onSearch, ...rows }: Rows & {
  heading: ReactNode
  /** Why the list on screen was not read again. A search shows it, since it takes the page's place. */
  failure: ReactNode
  children: ReactNode
  onSearch?: () => void
}) {
  const [query, setQuery] = useState<string | null>(null)
  const opener = useRef<HTMLButtonElement>(null)
  const searching = query !== null
  useEffect(() => {
    if (searching) return () => opener.current?.focus()
  }, [searching])
  // With no designs there is nothing to find, so the next one is not met by an old search.
  if (query !== null && !rows.chats.length) setQuery(null)
  if (query !== null && rows.chats.length) {
    return <Search {...rows} query={query} change={setQuery} back={() => setQuery(null)} failure={failure} />
  }
  const search = () => {
    onSearch?.()
    setQuery('')
  }
  return (
    <>
      <div className="design-heading">
        {heading}
        {!!rows.chats.length && (
          <button ref={opener} type="button" aria-label="Search designs" onClick={search}>
            <SearchIcon />
          </button>
        )}
      </div>
      {children}
    </>
  )
}

/** Only a successful read can say that the Mac has no designs. */
function DesignRead({ view, refresh, children }: Pick<Props, 'view' | 'refresh' | 'children'>) {
  const { chats, link, error, reading } = view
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
    if (link === 'offline') return null
    if (chats === null || reading) return <Loading />
  }
  return (
    <>
      <ListError error={error} refresh={refresh} />
      {children}
    </>
  )
}

function DesignList({ chats, online, now, onOpen, standing, filter, showAll, offline, start, previews }: Rows & {
  start?: (button: HTMLButtonElement) => void
  previews?: Map<string, Blob>
  standing: Standing | null
  filter: ReactNode
  showAll: () => void
  offline: boolean
}) {
  const banner = useContext(DemoBanner)
  if (!chats.length) {
    return (
      <div className="design-state">
        <ModelIcon />
        <h2>Your first design</h2>
        <p>What are we making? Describe it and your Mac builds it.</p>
      </div>
    )
  }
  const featured = banner && !standing ? chats[0] : null
  const results = featured ? chats.slice(1) : shown(chats, standing)
  return (
    <>
      {featured && <FeaturedDesign chat={featured} now={now} open={onOpen} />}
      <div className="design-heading">
        {standing ? (
          <>
            <button type="button" className="design-chip" aria-label={`Remove the filter ${standings[standing].label}`} onClick={showAll}>
              <span>{standings[standing].label}</span> <CloseIcon />
            </button>
            <span role="status">{count(results.length)}</span>
          </>
        ) : <h2>{featured ? 'Other designs' : offline ? 'As your Mac left them' : 'Recent designs'}</h2>}
        {filter}
      </div>
      {standing && !results.length ? <p>{noDesigns[standing]}</p> : banner ? (
        <DesignRows chats={results} now={now} online={online} onOpen={onOpen} />
      ) : (
        <DesignShelf chats={results} now={now} online={online} onOpen={onOpen} previews={previews} start={standing ? undefined : start} />
      )}
      {standing && <button type="button" className="mobile-link design-all" onClick={showAll}>Show all designs</button>}
    </>
  )
}

/** Keep the list mounted under Settings so the browser holds its scroll position. */
export default function DesignsScreen({ view, tab, notice, sidebar, inert, title, onTab, onOpen, refresh, mac, start, children }: Props) {
  const demo = useContext(DemoBanner)
  const { chats, link, reading, readMs, error, forgetError } = view
  const [standing, setStanding] = useState<Standing | null>(null)
  const [library, setLibrary] = useState<LibraryView>(libraryViews[0])
  // Drawn from the first visit on, and then kept, so the browser holds its scroll place as it does the list's.
  const [libraryOpened, setLibraryOpened] = useState(false)
  if (tab === 'library' && !libraryOpened) setLibraryOpened(true)
  const [starting, setStarting] = useState<HTMLButtonElement | null>(null)
  const [previewConnection, setPreviewConnection] = useState<number>()
  const hasPreviews = !demo && link === 'connected' && !!chats?.some(chat => previewVersion(chat) !== null)
  const [refreshes, setRefreshes] = useState(0)
  const refreshDesigns = () => {
    // Older Macs have no preview timestamps. Recheck those images on demand.
    if (chats?.some(chat => !('previewMs' in chat))) setRefreshes(n => n + 1)
    refresh()
  }
  // Returning from chat checks permission again, but it is still the same Mac.
  const previewCache = useMemo(() => new Map<string, Blob>(), [view.reconnects, refreshes])
  const previews = hasPreviews && previewConnection === view.reconnects ? previewCache : undefined
  useEffect(() => {
    setPreviewConnection(undefined)
    if (!hasPreviews || typeof IntersectionObserver === 'undefined') return
    let current = true
    canPreview().then(allowed => {
      if (current && allowed) setPreviewConnection(view.reconnects)
    }, () => {})
    return () => { current = false }
  }, [hasPreviews, view.reconnects])
  const [choosing, setChoosing] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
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
  // With no designs there is nothing to find, so the next one is not met by an old filter.
  if (!chats?.length && standing !== null) setStanding(null)
  if (!chats?.length && choosing) setChoosing(false)
  const showAll = () => setStanding(null)
  useEffect(() => {
    if (choosing) return () => trigger.current?.focus()
  }, [choosing])
  useEffect(() => {
    if (starting) return () => starting.focus({ preventScroll: true })
  }, [starting])
  const age = readMs === null ? null : when(readMs, now)
  const elapsed = age === 'Just now' || age === 'Yesterday' ? age.toLowerCase() : age
  const shelves = !demo && tab === 'designs'
  const filter = (
    <button ref={trigger} type="button" className="design-filter-open" aria-label="Filter designs" aria-haspopup="dialog" onClick={() => setChoosing(true)}>
      <FilterIcon /> {standing ? 'Filter' : 'Filter designs'}
    </button>
  )
  const connection = !demo && (
    <span className="design-link" data-tone={link}>
      <MacIcon />
      {shelves && !sidebar && link === 'connected' ? (
        <><span>{mac} is on</span><span className="design-unseen">Mac connected</span></>
      ) : offline ? (elapsed ? `Mac offline · Last seen ${elapsed}` : 'Mac offline') : link === 'connected' ? 'Mac connected' : 'Connecting'}
    </span>
  )
  const rows = { chats: chats ?? [], online: link === 'connected', now, onOpen }
  // A Forget that failed after the person left Settings still says so on the tab in sight. The device stays paired.
  const forgetFailure = forgetError && <p className="mobile-error" role="alert">{forgetError}</p>
  const failure = <ListError error={error} refresh={refresh} />
  const offlineCard = offline && (
    <div className="design-card">
      <p>Wake your Mac and open Materialize 3D. You can still write replies here.</p>
      <button type="button" className="mobile-link" onClick={refresh}>
        <RefreshIcon />{reading ? 'Checking' : 'Check again'}
      </button>
    </div>
  )
  return (
    <div inert={inert} data-shelves={shelves || undefined} className={sidebar ? 'designs-shell with-sidebar' : 'designs-shell'}>
      <nav className="mobile-actions">
        {sidebar && <strong className="design-brand"><ModelIcon /> Materialize 3D</strong>}
        {tabs.map(({ id, label, Icon }) => (
          <button type="button" key={id} className="mobile-nav" aria-current={tab === id ? 'page' : undefined} onClick={() => onTab(id)}>
            {shelves && id === 'settings' ? <ShelfSettingsIcon /> : <Icon />}
            {id === 'settings' ? <span>{label}</span> : label}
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
      <section className="mobile-chats shelf-list" hidden={tab !== 'designs'}>
        <Browse {...rows} failure={failure} heading={<h1 ref={title} tabIndex={-1}>Designs</h1>} onSearch={showAll}>
          {notice && <p role="status">{notice}</p>}
          {!demo && <div className="design-sync">
            {/* The sidebar's foot says it on a tablet. Offline it is said here too, beside what to do about it. */}
            {(!sidebar || offline) && connection}
            {!offline && (
              <button type="button" className="mobile-link" aria-label={!reading && elapsed ? `Refresh, Synced ${elapsed}` : undefined} onClick={refreshDesigns}>
                <RefreshIcon />
                {reading ? 'Refreshing' : elapsed ? `Synced ${elapsed}` : 'Refresh'}
              </button>
            )}
            {!!chats?.length && !standing && filter}
          </div>}
          {offlineCard}
          {tab === 'designs' && forgetFailure}
          <DesignRead view={view} refresh={refresh}>
            <DesignList
              {...rows}
              offline={offline}
              start={start && setStarting}
              previews={previews}
              standing={standing}
              showAll={showAll}
              filter={(demo || standing) && filter}
            />
          </DesignRead>
        </Browse>
      </section>
      {libraryOpened && (
        <section className="mobile-chats mobile-library" aria-label="Library" hidden={tab !== 'library'}>
          <Browse {...rows} failure={failure} heading={<h1>Library</h1>}>
            <p className="library-intro">Models from all your designs</p>
            {offline && connection}
            {offlineCard}
            {tab === 'library' && forgetFailure}
            <DesignRead view={view} refresh={refresh}>
              <LibraryScreen
                chats={rows.chats}
                online={rows.online}
                choice={library}
                choose={setLibrary}
                onOpen={(id) => onOpen(id, 'model')}
                onDesigns={() => onTab('designs')}
              />
            </DesignRead>
          </Browse>
        </section>
      )}
      {shelves && start && <StartBar open={setStarting} />}
      {starting && start && (
        <NewDesign mac={mac} view={view} refresh={refresh} start={start} close={() => setStarting(null)} open={(id) => {
          setStarting(null)
          showAll()
          onOpen(id)
        }} />
      )}
      {choosing && (
        <FilterSheet
          standing={standing}
          close={() => setChoosing(false)}
          apply={(choice) => {
            setStanding(choice)
            setChoosing(false)
          }}
        />
      )}
      {children}
    </div>
  )
}
