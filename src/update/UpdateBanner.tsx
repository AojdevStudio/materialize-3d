import { type FocusEventHandler, type MouseEventHandler, useEffect, useLayoutEffect, useRef, useState } from 'react'
import appMark from '../../src-tauri/icons/128x128.png'
import type { UpdateProgress } from '../studio/api'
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
      <h3>What’s new</h3>
      <ul data-testid="update-notes">
        {notes.trim().split(/\r?\n/).filter((line) => line.trim()).map((line, i) => (
          <li key={i}>{line.replace(/^[-*•]\s+/, '')}</li>
        ))}
      </ul>
    </div>
  )
}

function Installing({ available, waitingFor }: Extract<UpdateState, { phase: 'installing' }>) {
  return (
    <div className={styles.stack}>
      <div className={styles.row}>
        <img className={styles.appIcon} src={appMark} alt="" width={46} height={46} />
        <div className={styles.meta}>
          <strong className={styles.title}>Installing version {available.version}</strong>
          <p className={styles.sub}>You have {available.currentVersion}. The app closes and opens again by itself, right where you left it.</p>
        </div>
      </div>
      <Progress label="Updating" />
      <div className={styles.wait} data-testid="update-progress">
        {waitingFor > 0 && <Waiting count={waitingFor} />}
      </div>
    </div>
  )
}

function Failure({ state, settings = false, onInstall = installUpdate }: {
  state: Extract<UpdateState, { phase: 'error' }>
  settings?: boolean
  onInstall?: MouseEventHandler<HTMLButtonElement>
}) {
  const { failed, available, error, dismissed } = state
  const lastCheck = failed === 'check' ? state.lastCheck : available
  const Line = settings ? 'p' : 'span'
  return (
    <>
      <div className={settings ? styles.row : styles.text}>
        {settings && <img className={styles.appIcon} src={appMark} alt="" width={46} height={46} />}
        <div className={settings ? styles.meta : styles.text}>
          {/* Rust's own message can open with the same words. */}
          {!(failed === 'check' && error.startsWith('Could not check for updates.')) && (
            <strong className={settings ? styles.title : undefined}>
              {failed === 'install' ? `Materialize 3D ${available.version} did not install.` : 'Could not check for updates.'}
            </strong>
          )}
          <Line className={styles.error} data-testid="update-error">{error}</Line>
          {settings && lastCheck
            ? <p className={styles.sub}>You have {lastCheck.currentVersion}. <Checked checked={lastCheck.checked} lastSuccess={failed === 'check'} /></p>
            : !settings && <Line>The current version keeps running.</Line>}
        </div>
      </div>
      <div className={settings ? styles.actions : styles.buttons}>
        {available && (
          <button type="button" className={settings ? styles.install : styles.primary} onClick={onInstall}>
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

/**
 * The strip under the toolbar that offers a newer release. Nothing installs
 * until Update now is clicked. Later hides it until the next launch.
 */
export function UpdateBanner() {
  const state = useUpdateStore()
  const { panel, onBlur, startInstall } = useUpdateFocus(state.phase)
  if (state.phase === 'idle' || state.phase === 'checking' || state.phase === 'upToDate') return null
  if (state.phase !== 'installing' && state.dismissed) return null
  if (state.phase === 'error') {
    return (
      <div className={styles.banner} ref={panel} onBlur={onBlur} tabIndex={-1} role="alert" data-testid="update-banner">
        <Failure state={state} onInstall={startInstall} />
      </div>
    )
  }
  const { available } = state
  const installing = state.phase === 'installing'
  return (
    <div className={styles.banner} ref={panel} onBlur={onBlur} tabIndex={-1} role="status" data-testid="update-banner">
      <div className={styles.text}>
        <strong data-testid="update-version">Materialize 3D {available.version} is available.</strong>
        <span>You have {available.currentVersion}.</span>
        {installing && (
          <span data-testid="update-progress">
            {state.waitingFor > 0 ? <Waiting count={state.waitingFor} /> : 'The app restarts when the update is installed.'}
          </span>
        )}
        {available.notes && !installing && (
          <details className={styles.details}>
            <summary>What's new</summary>
            <div data-testid="update-notes">{available.notes}</div>
          </details>
        )}
      </div>
      <div className={styles.buttons}>
        <button type="button" className={styles.primary} disabled={installing} onClick={startInstall} data-testid="update-now">
          {installing ? 'Updating…' : 'Update now'}
        </button>
        <button type="button" disabled={installing} onClick={dismissUpdate} data-testid="update-later">
          Later
        </button>
      </div>
    </div>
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
  const check = (
    <button type="button" className={styles.actionBtn} onClick={checkForUpdates}>
      {state.phase === 'idle' || state.phase === 'upToDate' ? 'Check now' : 'Check again'}
    </button>
  )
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
      <div role="status" aria-live="polite" className={styles.statusWrap}>
        {state.phase === 'checking' && <span className={styles.announcement}>{checking}</span>}
        {state.phase === 'upToDate' && (
          <div className={styles.row}>
            <img className={styles.appIcon} src={appMark} alt="" width={46} height={46} />
            <div className={styles.meta}>
              <strong className={styles.title}>Materialize 3D {state.currentVersion}</strong>
              <p className={styles.sub}>
                <span>You’re up to date</span>
                <span className={styles.checkedNote}>
                  {' · '}
                  <Checked checked={state.checked} />
                </span>
              </p>
            </div>
            <div className={styles.trailing}>{check}</div>
          </div>
        )}
        {state.phase === 'available' && (
          <div className={styles.row}>
            <img className={styles.appIcon} src={appMark} alt="" width={46} height={46} />
            <div className={styles.meta}>
              <strong className={styles.title} data-testid="update-version">Materialize 3D {state.available.version} is available.</strong>
              <p className={styles.sub}>You have {state.available.currentVersion}. <Checked checked={state.available.checked} /></p>
            </div>
          </div>
        )}
        {state.phase === 'installing' && <Installing {...state} />}
      </div>

      {state.phase === 'idle' && (
        <div className={styles.row}>
          <img className={styles.appIcon} src={appMark} alt="" width={46} height={46} />
          <div className={styles.meta}>
            <strong className={styles.title}>Materialize 3D</strong>
            <p className={styles.sub}>Updates</p>
          </div>
          <div className={styles.trailing}>{check}</div>
        </div>
      )}

      {state.phase === 'checking' && (
        <div className={styles.stack}>
          <div className={styles.row}>
            <img className={styles.appIcon} src={appMark} alt="" width={46} height={46} />
            <div className={styles.meta}>
              <strong className={styles.title}>Materialize 3D</strong>
              <p className={styles.sub}>{checking}</p>
            </div>
          </div>
          <Progress label={checking} progress={state.progress} />
        </div>
      )}

      {state.phase === 'available' && (
        <div className={styles.actions}>
          <button type="button" className={styles.install} onClick={installUpdate}>Update to {state.available.version}</button>
          {!state.dismissed && <button type="button" className={styles.actionBtn} onClick={dismissUpdate} data-testid="update-later">Later</button>}
          {check}
        </div>
      )}
      {(state.phase === 'available' || state.phase === 'installing') && <Notes notes={state.available.notes} />}
      {state.phase === 'error' && <Failure state={state} settings />}
    </div>
  )
}
