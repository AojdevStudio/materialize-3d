import { type FocusEventHandler, type MouseEventHandler, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { UpdateProgress } from '../studio/api'
import gear from '../assets/icons/settings.svg?raw'
import { BrandRow, Icon } from '../studio/marks'
import { formatSize } from '../studio/files'
import { useStudio } from '../studio/store'
import { useBuildViews } from './buildWaits'
import { checkForUpdates, dismissUpdate, installUpdate, type UpdateState, useUpdateStore } from './store'
import styles from './UpdateBanner.module.css'

function Waiting({ count }: { count: number }) {
  const projects = useStudio((s) => s.projects)
  const status = useStudio((s) => s.status)
  // A turn parked for sign-in still reports running. The gate counts passes, not project IDs.
  const views = useBuildViews()
  const running = projects.filter(({ id }) => views[id]?.building ?? status[id]?.running)
  return running.length === 1 ? <>It waits for <b>{running[0].title}</b> to finish building before it restarts.</>
    : <>Waiting for {count === 1 ? '1 build' : `${count} builds`} to finish. Then the update installs and the app restarts.</>
}

function Progress({ label, progress }: { label: string; progress?: UpdateProgress | null }) {
  const percent = progress?.total ? Math.floor(100 * progress.downloaded / progress.total) : undefined
  const amount = progress && (percent === undefined ? formatSize(progress.downloaded) : `${percent}%`)
  return (
    <div className={styles.progress} role="progressbar" aria-label={label} aria-valuenow={percent} aria-valuetext={amount ?? undefined}>
      <span className={styles.fill} style={percent === undefined ? undefined : { width: `${percent}%` }} />
      <span>{label}</span>
      {amount && <span>{amount}</span>}
    </div>
  )
}

function Notes({ notes }: { notes: string | null }) {
  if (!notes?.trim()) return null
  return (
    <div className={styles.notes}>
      <h2>What’s new</h2>
      <ul data-testid="update-notes">
        {notes.trim().split(/\r?\n/).filter((line) => line.trim()).map((line, i) => (
          <li key={i}>{line.replace(/^[-*•]\s+/, '')}</li>
        ))}
      </ul>
    </div>
  )
}

function Installing({ available, waitingFor, heading: Heading }: Extract<UpdateState, { phase: 'installing' }> & { heading: 'h1' | 'h2' }) {
  return (
    <>
      <Heading className={styles.installTitle}>Installing version {available.version}</Heading>
      <p>You have {available.currentVersion}. The app closes and opens again by itself, right where you left it.</p>
      <Progress label="Updating" />
      <div className={styles.wait} data-testid="update-progress">
        {waitingFor > 0 && <Waiting count={waitingFor} />}
      </div>
    </>
  )
}

function Failure({ state, settings = false, onInstall = installUpdate }: {
  state: Extract<UpdateState, { phase: 'error' }>
  settings?: boolean
  onInstall?: MouseEventHandler<HTMLButtonElement>
}) {
  const { failed, available, error, dismissed } = state
  const lastCheck = failed === 'check' ? state.lastCheck : available
  const Title = settings ? 'h1' : 'strong'
  return (
    <>
      <Title>{failed === 'install' ? `Materialize 3D ${available.version} did not install.` : 'Could not check for updates.'}</Title>
      <p className={styles.error} data-testid="update-error">{error}</p>
      {settings && lastCheck
        ? <p>You have {lastCheck.currentVersion}. <Checked checked={lastCheck.checked} lastSuccess={failed === 'check'} /></p>
        : <p>The current version keeps running.</p>}
      <div className={styles.actions}>
        {available && (
          <button type="button" className={styles.install} onClick={onInstall}>
            {failed === 'install' ? 'Try again' : `Update to ${available.version}`}
          </button>
        )}
        {settings && <button type="button" onClick={checkForUpdates}>{failed === 'check' ? 'Try again' : 'Check again'}</button>}
        {!dismissed && <button type="button" onClick={dismissUpdate}>{available ? 'Later' : 'Dismiss'}</button>}
      </div>
      {settings && available && <Notes notes={available.notes} />}
    </>
  )
}

function useUpdateFocus(phase: UpdateState['phase']) {
  const panel = useRef<HTMLDivElement>(null)
  const requested = useRef(false)
  const onBlur: FocusEventHandler<HTMLDivElement> = (event) => {
    // Saving makes the window inert. Only reclaim focus if that displaced this panel.
    if (event.target === event.currentTarget && event.currentTarget.closest('[inert]')) requested.current = true
  }
  useLayoutEffect(() => {
    if (requested.current) panel.current?.focus()
    requested.current = false
  }, [phase])
  const startInstall: MouseEventHandler<HTMLButtonElement> = (event) => {
    requested.current = event.detail === 0
    void installUpdate()
  }
  return { panel, onBlur, startInstall }
}

export function UpdateBanner() {
  const state = useUpdateStore()
  const { panel, onBlur, startInstall } = useUpdateFocus(state.phase)
  if (state.phase === 'idle' || state.phase === 'checking' || state.phase === 'upToDate') return null
  if (state.phase !== 'installing' && state.dismissed) return null
  return (
    <div className={styles.banner} role={state.phase === 'available' ? 'status' : undefined} data-testid="update-banner">
      {state.phase === 'available' && (
        <button type="button" className={styles.pill} data-testid="update-now" onClick={startInstall}>
          Update to {state.available.version}
        </button>
      )}
      {state.phase === 'installing' && (
        <button type="button" className={styles.pill} disabled data-testid="update-now">Updating…</button>
      )}
      {state.phase !== 'available' && (
        <div
          className={styles.panel}
          tabIndex={0}
          role={state.phase === 'error' ? 'alert' : 'region'}
          aria-label="Updates"
          ref={panel}
          onBlur={onBlur}
        >
          {state.phase === 'error' ? <Failure state={state} onInstall={startInstall} /> : (
            <>
              <div role="status"><Installing {...state} heading="h2" /></div>
              <Notes notes={state.available.notes} />
            </>
          )}
        </div>
      )}
    </div>
  )
}

export function UpdateHeader({ onClose, onDesigns }: { onClose: () => void; onDesigns: () => void }) {
  const current = useUpdateStore((s) => s.phase === 'upToDate')
  return (
    <header className={`studio-top ${styles.header}`}>
      <BrandRow />
      <button type="button" className={styles.designs} onClick={onDesigns}>Designs</button>
      <div className="update-slot">{current && <span className={styles.badge}>Up to date</span>}</div>
      <button type="button" className={styles.close} onClick={onClose} title="Close" aria-label="Close">
        <Icon className="side-icon" svg={gear} />
      </button>
    </header>
  )
}

function Checked({ checked, lastSuccess = false }: { checked: number; lastSuccess?: boolean }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000)
    return () => window.clearInterval(timer)
  }, [])
  const minutes = Math.floor((now - checked) / 60_000)
  const when = minutes < 1 ? 'just now' : minutes === 1 ? 'a minute ago' : `${minutes} minutes ago`
  return <time dateTime={new Date(checked).toISOString()}>{lastSuccess ? 'Last successful check' : 'Checked'} {when}.</time>
}

export function UpdateSettings() {
  const state = useUpdateStore()
  const { panel, onBlur } = useUpdateFocus(state.phase)
  const checking = state.phase === 'checking' && state.progress ? 'Downloading' : 'Checking for updates'
  const check = <button type="button" onClick={checkForUpdates}>{state.phase === 'idle' ? 'Check now' : 'Check again'}</button>
  return (
    <div
      className={styles.settings}
      ref={panel}
      onBlur={onBlur}
      role={state.phase === 'error' ? 'alert' : undefined}
      tabIndex={-1}
      onClickCapture={(event) => {
        // Keyboard actions replace their buttons. Keep Tab inside the panel.
        if (event.detail === 0 && event.target instanceof HTMLButtonElement) event.currentTarget.focus()
      }}
    >
      <div role="status" aria-live="polite">
        {state.phase === 'checking' && <span className={styles.announcement}>{checking}</span>}
        {state.phase === 'upToDate' && (
          <div className={styles.current}>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            <div>
              <h1>You’re up to date</h1>
              <p>Materialize 3D {state.currentVersion}. <Checked checked={state.checked} /></p>
            </div>
          </div>
        )}
        {state.phase === 'available' && (
          <>
            <h1 data-testid="update-version">Materialize 3D {state.available.version} is available.</h1>
            <p>You have {state.available.currentVersion}. <Checked checked={state.available.checked} /></p>
          </>
        )}
        {state.phase === 'installing' && <Installing {...state} heading="h1" />}
      </div>
      {(state.phase === 'idle' || state.phase === 'checking') && <h1>Updates</h1>}
      {state.phase === 'checking' && <Progress label={checking} progress={state.progress} />}
      {state.phase === 'available' && (
        <div className={styles.actions}>
          <button type="button" className={styles.install} onClick={installUpdate}>Update to {state.available.version}</button>
          {!state.dismissed && <button type="button" onClick={dismissUpdate} data-testid="update-later">Later</button>}
          {check}
        </div>
      )}
      {(state.phase === 'available' || state.phase === 'installing') && <Notes notes={state.available.notes} />}
      {state.phase === 'error' && <Failure state={state} settings />}
      {(state.phase === 'idle' || state.phase === 'upToDate') && (
        <div className={styles.actions}>{check}</div>
      )}
    </div>
  )
}
