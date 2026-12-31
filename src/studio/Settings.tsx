import { revealItemInDir } from '@tauri-apps/plugin-opener'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import type { Methods, ProviderId, Setup } from '../../sidecar/src/protocol'
import hookArt from '../assets/setup/hook.webp'
import { PrivacyLink, SWITCH_TEXT, useConsent } from '../analytics/UsageViews'
import { useUpdateStore } from '../update/store'
import { UpdateSettings } from '../update/UpdateBanner'
import { AGENTS, astraSignedIn, sameModel, withSaved } from './agents'
import { type PrinterChoice, projectsFolder, sidecar, studio } from './api'
import { agentRows, buildRows, forgetRefused, signedIn, slicerRow } from './checkRows'
import Phones from './Phones'
import { filamentName, printerAndNozzle } from './presetNames'
import { type Choice, fitPrinter, formatQuality, PLATE } from './printerFit'
import { AstraSwitch, KeyForm, ModelRow, useFound } from './setupRows'
import { checkReady, loadModels, readLogins, savePrinter, saveSettings, useStudio } from './store'
import { type Appearance, useTheme } from './theme'
import TopBar from './TopBar'
import { analytics } from './usage'
import './settings.css'

const ORDER = ['agents', 'printer', 'phone', 'updates'] as const
export type Section = (typeof ORDER)[number]

const SECTIONS: Record<Section, { name: string; lead?: string }> = {
  agents: { name: 'Agents and models' },
  printer: { name: 'Printer and tools' },
  phone: { name: 'Phone and tablet', lead: 'Start designs and follow them from an iPhone or iPad, over your Tailscale network.' },
  updates: { name: 'Updates and privacy' },
}

const APPEARANCE_OPTIONS: readonly { value: Appearance; label: string }[] = [
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
  { value: 'system', label: 'Match the Mac' },
]

function NavIcon({ section }: { section: Section }) {
  switch (section) {
    case 'agents':
      return (
        <svg width="19" height="19" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M8 18l-5 3 1-6a9 8 0 1 1 4 3z" />
        </svg>
      )
    case 'printer':
      return (
        <svg width="19" height="19" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M6 8V3h12v5M6 17H3V8h18v9h-3M6 14h12v7H6zM17 11h1" />
        </svg>
      )
    case 'phone':
      return (
        <svg width="19" height="19" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M8 2h8q2 0 2 2v16q0 2-2 2H8q-2 0-2-2V4q0-2 2-2M11 19h2" />
        </svg>
      )
    case 'updates':
      return (
        <svg width="19" height="19" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M20 11a8 8 0 1 0-2.3 6M20 5v6h-6" />
        </svg>
      )
  }
}

type Props = {
  section: Section
  onSection: (section: Section) => void
  /** Opens the setup step that owns a fix. Settings shows again when it ends. */
  onFix: (step: Setup['step']) => void
  onClose: () => void
  onDesigns?: () => void
  onError: (message: string) => void
  error: ReactNode
  /** A sign-in question still open. Back in a setup step can leave one, so Settings shows it too. */
  signIn: ReactNode
  /** The provider a waiting turn needs a new sign-in to. */
  refused?: string
}

/** Shows what setup checked and saved, across four sections. */
export default function Settings({ section, onSection, onFix, onClose, onError, error, signIn, refused }: Props) {
  const found = useFound(onError)
  const models = useStudio((s) => s.models)
  const saved = useStudio((s) => s.settings)
  const choice = useTheme((s) => s.choice)
  const setChoice = useTheme((s) => s.setChoice)
  const consent = useConsent(analytics)
  const [folder, setFolder] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [printers, setPrinters] = useState<PrinterChoice[] | null>(null)
  /** The printer as last picked, shown until its save ends. A pick made meanwhile builds on it and is saved next. */
  const [picked, setPicked] = useState<Choice | null>(null)
  const latestPick = useRef<Choice | null>(null)
  const [keyFormFor, setKeyFormFor] = useState<ProviderId | null>(null)
  const [loggingOut, setLoggingOut] = useState<ProviderId | null>(null)

  useEffect(() => {
    let current = true
    void projectsFolder().then(
      (value) => current && setFolder(value),
      (err: unknown) => current && onError(String(err)),
    )
    return () => {
      current = false
    }
  }, [])

  useEffect(() => {
    if (found.slicer === undefined || found.slicer === 'failed' || found.slicer.found !== 'ready') {
      setPrinters(null)
      return
    }
    let current = true
    void studio.printers().then(
      (list) => current && setPrinters(list),
      () => current && setPrinters(null),
    )
    return () => {
      current = false
    }
  }, [found.slicer])

  const save = (change: Methods['settings.set']['params']) => {
    setSaving(true)
    void saveSettings(change)
      .then(() => checkReady())
      .catch((err: unknown) => onError(String(err)))
      .finally(() => setSaving(false))
  }

  const signOut = (provider: ProviderId) => {
    setLoggingOut(provider)
    void sidecar('auth.logout', { provider })
      .then(
        () => {
          readLogins()
          loadModels()
          checkReady()
        },
        (err: unknown) => onError(String(err)),
      )
      .finally(() => setLoggingOut(null))
  }

  const shown = forgetRefused(found, refused)
  const astra = Array.isArray(shown.logins) && astraSignedIn(shown.logins)
  const defaultHelper = models.find((model) => model.defaultHelper)

  const renderAgents = () => {
    const accounts = agentRows(shown.logins, refused)
    return (
      <>
        <h2>Accounts</h2>
        <div className="settings-box">
          {AGENTS.map(({ id, provider, name, icon }) => {
            const row = accounts.find((entry) => entry.id === id)
            const isSignedIn = row?.status === 'ready'
            const isChecking = row?.status === 'checking'
            const isFailed = row?.status === 'failed'
            const supportsKey = row?.action?.kind === 'signIn' && row.action.key
            const showKey = keyFormFor === provider && Array.isArray(shown.logins) && !signedIn(shown.logins, provider)
            return (
              <div key={id} className="settings-row-wrap" data-testid={`settings-${id}`}>
                <div className="settings-row settings-account-row">
                  <span className="settings-provider-icon" aria-hidden="true" dangerouslySetInnerHTML={{ __html: icon }} />
                  <div className="settings-row-copy">
                    <span>{name}</span>
                    {provider === refused && <span className="settings-row-sub">Sign in so the waiting message can go on.</span>}
                  </div>
                  <div className="settings-row-end">
                    {isChecking && <span className="settings-muted">Checking…</span>}
                    {isFailed && (
                      <>
                        <span className="settings-muted">Not checked</span>
                        <button type="button" className="settings-btn" onClick={() => onFix('check')}>
                          Fix in setup
                        </button>
                      </>
                    )}
                    {isSignedIn && (
                      <>
                        <span className="settings-muted">Signed in</span>
                        <button
                          type="button"
                          className="settings-btn"
                          disabled={loggingOut === provider}
                          onClick={() => signOut(provider)}
                        >
                          Sign out
                        </button>
                      </>
                    )}
                    {!isChecking && !isFailed && !isSignedIn && (
                      <>
                        <span className="settings-muted">{provider === refused ? 'Needs login' : 'Not signed in'}</span>
                        {supportsKey && (
                          <button
                            type="button"
                            className="settings-link"
                            aria-expanded={showKey}
                            onClick={() => setKeyFormFor(showKey ? null : provider)}
                          >
                            Use a key
                          </button>
                        )}
                        <button
                          type="button"
                          className="settings-btn"
                          onClick={() => void sidecar('auth.login', { provider }).catch((err: unknown) => onError(String(err)))}
                        >
                          Sign in
                        </button>
                      </>
                    )}
                  </div>
                </div>
                {showKey && <KeyForm provider={provider} onError={onError} onDone={() => setKeyFormFor(null)} />}
              </div>
            )
          })}
        </div>

        <h2>Default model for new designs</h2>
        <div className="settings-box">
          <fieldset aria-label="Default model for new designs" disabled={saving}>
            {models.length === 0 && (
              <div className="settings-row">
                <span className="settings-muted">Sign in to pick a model.</span>
              </div>
            )}
            {withSaved(models, saved?.model).map((model) => (
              <ModelRow
                key={`${model.provider}/${model.modelId}`}
                model={model}
                className="settings-radio-row"
                name="settings-model"
                showMark={false}
                showDescription={model.description === 'Your current default.'}
                checked={saved !== null && sameModel(model, saved.model)}
                onPick={() => save({ model: { provider: model.provider, modelId: model.modelId } })}
              />
            ))}
          </fieldset>
        </div>

        <h2>Helper model</h2>
        <div className="settings-box">
          <AstraSwitch
            id="settings-astra"
            className="settings-switch-row"
            signedIn={astra}
            on={saved?.astra ?? false}
            busy={saved === null || saving}
            onChange={(on) => save({ astra: on })}
          />
          {astra && defaultHelper !== undefined && (
            <div className="settings-row">
              <span>Helper</span>
              <span className="settings-value">{defaultHelper.name}</span>
            </div>
          )}
        </div>
      </>
    )
  }

  const renderPrinter = () => {
    const fitted = printers && saved ? fitPrinter(printers, picked ?? saved.printer) : undefined
    const applyPrinter = (change: Partial<Choice>) => {
      if (!printers || !fitted) return
      const next = fitPrinter(printers, { ...(latestPick.current ?? fitted.choice), ...change })
      if (!next) return
      const saving = latestPick.current !== null
      latestPick.current = next.choice
      setPicked(next.choice)
      if (!saving) void saveLatest()
    }
    const saveLatest = async () => {
      for (let last: Choice | null = null; latestPick.current !== last; ) {
        last = latestPick.current
        if (last) await savePrinter(last).catch((err: unknown) => onError(String(err)))
      }
      latestPick.current = null
      setPicked(null)
    }
    const pickPrinter = (name: string) => {
      if (!printers || !fitted) return
      const nozzles = printers.find((entry) => entry.printer === name)?.nozzles ?? []
      const same = nozzles.find((entry) => entry.nozzle === fitted.nozzle.nozzle) ?? nozzles.find((entry) => entry.nozzle === '0.4') ?? nozzles[0]
      if (same !== undefined) applyPrinter({ machine: same.machine })
    }

    const slicer = slicerRow(found.slicer)
    const tools = buildRows(found.toolchain)
    const savedParsed = saved ? printerAndNozzle(saved.printer.machine) : undefined

    return (
      <>
        <h2>Print settings</h2>
        <div className="settings-box" data-testid="settings-printer">
          {fitted && printers ? (
            <fieldset aria-label="Print settings">
              <label className="settings-pick-row">
                <span>Printer</span>
                <select value={fitted.printer.printer} onChange={(event) => pickPrinter(event.target.value)}>
                  {printers.map((entry) => (
                    <option key={entry.printer} value={entry.printer}>
                      {entry.printer}
                    </option>
                  ))}
                </select>
              </label>
              <label className="settings-pick-row">
                <span>Nozzle</span>
                <select value={fitted.choice.machine} onChange={(event) => applyPrinter({ machine: event.target.value })}>
                  {fitted.printer.nozzles.map((entry) => (
                    <option key={entry.machine} value={entry.machine}>
                      {entry.nozzle} mm
                    </option>
                  ))}
                </select>
              </label>
              <label className="settings-pick-row">
                <span>Filament</span>
                <select value={fitted.choice.filament} onChange={(event) => applyPrinter({ filament: event.target.value })}>
                  {fitted.nozzle.filaments.map((name) => (
                    <option key={name} value={name}>
                      {filamentName(name)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="settings-pick-row">
                <span>Plate</span>
                <select
                  value={fitted.choice.plate}
                  onChange={(event) => applyPrinter({ plate: fitted.printer.plates.find((entry) => entry === event.target.value) })}
                >
                  {fitted.printer.plates.map((plate) => (
                    <option key={plate} value={plate}>
                      {PLATE[plate]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="settings-pick-row">
                <span>Quality</span>
                <select value={fitted.choice.process} onChange={(event) => applyPrinter({ process: event.target.value })}>
                  {fitted.nozzle.processes.map((name) => (
                    <option key={name} value={name}>
                      {formatQuality(name)}
                    </option>
                  ))}
                </select>
              </label>
            </fieldset>
          ) : (
            <div className="settings-row">
              <div className="settings-row-copy">
                <span>{savedParsed?.[0] ?? saved?.printer.machine ?? 'Checking…'}</span>
                {saved !== null && (
                  <span className="settings-row-sub">
                    {[
                      savedParsed ? `${savedParsed[1]} mm` : undefined,
                      filamentName(saved.printer.filament),
                      saved.printer.plate ? PLATE[saved.printer.plate] : undefined,
                      formatQuality(saved.printer.process),
                    ]
                      .filter((part) => part !== undefined)
                      .join(', ')}
                  </span>
                )}
              </div>
              <button type="button" className="settings-btn" onClick={() => onFix('printer')}>
                Change
              </button>
            </div>
          )}
        </div>

        <h2>Slicer and tools</h2>
        <div className="settings-box">
          <div className="settings-row" data-testid="settings-bambu">
            <div className="settings-row-copy">
              <span>Bambu Studio</span>
              {slicer.status !== 'ready' && <span className="settings-row-sub">{slicer.detail}</span>}
            </div>
            <div className="settings-row-end">
              <span className="settings-muted">
                {found.slicer !== undefined && found.slicer !== 'failed' && found.slicer.found === 'ready' ? found.slicer.version : slicer.label}
              </span>
              {slicer.status !== 'ready' && slicer.status !== 'checking' && (
                <button type="button" className="settings-btn" onClick={() => onFix('check')}>
                  Fix in setup
                </button>
              )}
            </div>
          </div>
          {tools.map((row) => {
            const version =
              found.toolchain !== undefined && found.toolchain !== 'failed'
                ? row.id === 'uv'
                  ? found.toolchain.uv
                  : found.toolchain.uv === null
                    ? null
                    : found.toolchain.python
                : null
            return (
              <div key={row.id} className="settings-row" data-testid={`settings-${row.id}`}>
                <div className="settings-row-copy">
                  <span>{row.name}</span>
                  {row.status !== 'ready' && <span className="settings-row-sub">{row.detail}</span>}
                </div>
                <div className="settings-row-end">
                  <span className="settings-muted">{row.status === 'ready' && version !== null ? version : row.label}</span>
                  {row.status !== 'ready' && row.status !== 'checking' && (
                    <button type="button" className="settings-btn" onClick={() => onFix('check')}>
                      Fix in setup
                    </button>
                  )}
                </div>
              </div>
            )
          })}
        </div>

        <h2>Projects folder</h2>
        <div className="settings-box" data-testid="settings-folder">
          <div className="settings-row">
            <p className="settings-folder-path">{folder ?? 'Checking…'}</p>
            {folder !== null && (
              <button
                type="button"
                className="settings-link"
                onClick={() => void revealItemInDir(folder).catch((err: unknown) => onError(String(err)))}
              >
                Reveal in Finder
              </button>
            )}
          </div>
        </div>
      </>
    )
  }

  const renderUpdates = () => (
    <>
      <h2>Updates</h2>
      <UpdateSettings />

      <h2>Appearance</h2>
      <div className="settings-box settings-appearance" role="radiogroup" aria-label="Appearance">
        {APPEARANCE_OPTIONS.map(({ value, label }, index) => (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={choice === value}
            tabIndex={choice === value ? 0 : -1}
            className="settings-theme-card"
            onClick={() => setChoice(value)}
            onKeyDown={(event) => {
              const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key]
              if (step === undefined) return
              event.preventDefault()
              const next = (index + step + APPEARANCE_OPTIONS.length) % APPEARANCE_OPTIONS.length
              setChoice(APPEARANCE_OPTIONS[next].value)
              const cards = event.currentTarget.parentElement?.querySelectorAll<HTMLElement>('[role=radio]')
              cards?.[next].focus()
            }}
          >
            <span className="settings-theme-preview" data-mode={value} aria-hidden="true">
              <img src={hookArt} alt="" />
            </span>
            {label}
          </button>
        ))}
      </div>

      <h2>Privacy</h2>
      <div className="settings-box">
        {analytics.enabled && (
          <div className="settings-switch-row">
            <div className="setup-what">
              <label htmlFor="settings-usage">Share usage data</label>
              <span id="settings-usage-about" className="setup-detail">
                {SWITCH_TEXT}
              </span>
            </div>
            <input
              id="settings-usage"
              type="checkbox"
              role="switch"
              checked={consent === 'granted'}
              aria-describedby="settings-usage-about"
              onChange={(event) => analytics.choose(event.target.checked)}
            />
          </div>
        )}
        <div className="settings-privacy-note">Your projects stay on your Mac. Your messages go only to the AI model you sign in to.</div>
      </div>
      <div className="settings-privacy-link">
        <PrivacyLink className="settings-link" />
      </div>
    </>
  )

  const body = () => {
    switch (section) {
      case 'agents':
        return renderAgents()
      case 'printer':
        return renderPrinter()
      case 'phone':
        return <Phones onError={onError} />
      case 'updates':
        return renderUpdates()
    }
  }

  const restarting = useUpdateStore((s) => s.phase === 'installing' && s.saveReply !== null)
  return (
    <div className="settings-view" data-testid="settings" inert={restarting}>
      <TopBar mode="settings" onClose={onClose} />
      <div className="settings-body">
        <div className="settings-shell">
          <nav className="settings-nav" aria-label="Settings">
            {ORDER.map((id) => (
              <button key={id} type="button" aria-current={id === section ? 'page' : undefined} onClick={() => onSection(id)}>
                <NavIcon section={id} />
                {SECTIONS[id].name}
              </button>
            ))}
          </nav>
          <div className="settings-divider" aria-hidden="true" />
          <main className="settings-content">
            {error}
            {signIn}
            <section className="settings-panel" aria-label={SECTIONS[section].name}>
              <h1>{SECTIONS[section].name}</h1>
              {SECTIONS[section].lead && <p className="settings-lead">{SECTIONS[section].lead}</p>}
              {body()}
            </section>
          </main>
        </div>
      </div>
    </div>
  )
}
