import { useEffect, useState } from 'react'
import type { Printer, ProviderId } from '../../sidecar/src/protocol'
import appMark from '../../src-tauri/icons/128x128.png'
import { AGENTS } from './agents'
import { sidecar, studio } from './api'
import { agentRows, buildRows, forgetRefused, type Found, type Row, signedIn, slicerRow } from './checkRows'
import { fitPrinter, printerHeading, printerOffer } from './printerFit'
import type { StepProps } from './Setup'
import SetupPrinter from './SetupPrinter'
import { KeyForm, useFound } from './setupRows'
import { useStudio } from './store'

const INSTALL_HINT = 'Paste the install command in Terminal, then press Check again.'

type Verdict = {
  title: string
  subtitle?: string
  hint?: string
  go: 'wait' | 'blocked' | 'ready' | 'without-slicer'
  needsLogin: boolean
}

function verdictOf({ logins, toolchain, slicer }: Found, detectedPrinter: boolean): Verdict {
  if (logins === 'failed' || toolchain === 'failed' || slicer === 'failed') {
    return { title: 'The check did not finish', subtitle: 'Press Check again.', go: 'blocked', needsLogin: false }
  }
  if (logins === undefined || toolchain === undefined || slicer === undefined) {
    return { title: 'Set up Materialize 3D', subtitle: 'Checking your Mac…', go: 'wait', needsLogin: false }
  }
  const hasLogin = AGENTS.some(({ provider }) => signedIn(logins, provider))
  if (toolchain.uv === null) {
    return {
      title: 'One thing to install',
      subtitle: 'The app needs uv to build and check your parts.',
      hint: INSTALL_HINT,
      go: 'blocked',
      needsLogin: !hasLogin,
    }
  }
  if (toolchain.python === null) {
    return {
      title: 'One thing to install',
      subtitle: 'uv needs a Python to run the build scripts.',
      hint: INSTALL_HINT,
      go: 'blocked',
      needsLogin: !hasLogin,
    }
  }
  if (!hasLogin) {
    if (slicer.found !== 'ready') {
      return {
        title: 'Set up Materialize 3D',
        subtitle: `You can still design parts and get assembly guides. You won’t get print-ready 3MF files until Bambu Studio ${slicer.found === 'none' ? 'is installed' : 'can slice'}.`,
        go: 'blocked',
        needsLogin: true,
      }
    }
    return {
      title: 'Set up Materialize 3D',
      subtitle: detectedPrinter ? 'We found your printer settings in Bambu Studio.' : 'Bambu Studio is installed on your Mac.',
      go: 'blocked',
      needsLogin: true,
    }
  }
  if (slicer.found !== 'ready') {
    return {
      title: slicer.found === 'none' ? 'No slicer found' : 'Bambu Studio cannot slice',
      subtitle: `You can still design parts and get assembly guides. You won’t get print-ready 3MF files until Bambu Studio ${slicer.found === 'none' ? 'is installed' : 'can slice'}.`,
      go: 'without-slicer',
      needsLogin: false,
    }
  }
  return {
    title: 'Set up Materialize 3D',
    subtitle: detectedPrinter ? 'We found your printer settings in Bambu Studio.' : 'Everything the app needs is here.',
    go: 'ready',
    needsLogin: false,
  }
}

function StatusGlyph({ status }: { status: Row['status'] }) {
  if (status === 'ready') {
    return (
      <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M4 12l5 5L20 6" />
      </svg>
    )
  }
  if (status === 'checking') {
    return (
      <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
        <circle cx="12" cy="12" r="8" strokeOpacity="0.3" />
        <path d="M12 4a8 8 0 0 1 8 8" />
      </svg>
    )
  }
  return (
    <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <path d="M12 8v5M12 16.5h.01" />
    </svg>
  )
}

export default function SetupCheck({ next, reopened, onError, signIn, refused }: StepProps) {
  const [round, setRound] = useState(0)
  const [keyFormFor, setKeyFormFor] = useState<ProviderId | null>(null)
  const [copied, setCopied] = useState<string | null>(null)
  const [changingPrinter, setChangingPrinter] = useState(false)
  const [detected, setDetected] = useState<{ printer: Printer; fromBambu: boolean } | null>(null)
  const [printerEdited, setPrinterEdited] = useState(false)
  const savedSettings = useStudio((s) => s.settings)
  const found = useFound(onError, round)

  useEffect(() => {
    if (found.slicer === undefined || found.slicer === 'failed' || found.slicer.found !== 'ready') {
      setDetected(null)
      return
    }
    let current = true
    void Promise.all([studio.printers().catch(() => null), studio.bambuLastUsed().catch(() => null)]).then(([printers, last]) => {
      if (!current) return
      if (printers && printers.length > 0 && savedSettings !== null) {
        const first = fitPrinter(printers, { machine: printers[0]?.nozzles[0]?.machine })
        if (first) {
          const offered = printerOffer(printers, first, last, savedSettings.printer)
          if (offered.confirmable) {
            setDetected({ printer: offered.confirmable.choice, fromBambu: true })
            return
          }
          setDetected({ printer: offered.start.choice, fromBambu: false })
          return
        }
      }
      if (savedSettings !== null) setDetected({ printer: savedSettings.printer, fromBambu: false })
    })
    return () => {
      current = false
    }
  }, [found.slicer, savedSettings?.printer, round])

  if (changingPrinter) {
    return (
      <SetupPrinter
        next={async () => {
          setPrinterEdited(true)
          setChangingPrinter(false)
        }}
        back={async () => setChangingPrinter(false)}
        reopened
        startPicking
        onError={onError}
        signIn={signIn}
      />
    )
  }

  const withoutRefused = forgetRefused(found, refused)
  const shownPrinter = printerEdited && savedSettings ? savedSettings.printer : detected?.printer ?? savedSettings?.printer ?? null
  const fromBambu = !printerEdited && detected?.fromBambu === true
  const verdict = verdictOf(withoutRefused, fromBambu)
  const slicer = slicerRow(found.slicer)
  const tools = buildRows(found.toolchain)
  const agents = agentRows(withoutRefused.logins, refused)
  const toolsMissingOrUnanswered =
    found.toolchain === undefined || found.toolchain === 'failed' || found.toolchain.uv === null || found.toolchain.python === null
  const slicerReady = found.slicer !== undefined && found.slicer !== 'failed' && found.slicer.found === 'ready'
  const pureSignInScreen = !reopened && verdict.go === 'blocked' && verdict.needsLogin && slicerReady && !toolsMissingOrUnanswered

  const copy = (command: string) =>
    void navigator.clipboard.writeText(command).then(
      () => setCopied(command),
      () => onError(`The command could not be copied. Run this in Terminal: ${command}`),
    )

  const printerSummary = shownPrinter ? printerHeading(shownPrinter) : null
  const bambuDetail =
    found.slicer !== undefined && found.slicer !== 'failed' && found.slicer.found === 'ready'
      ? `Version ${found.slicer.version} found`
      : slicer.detail

  const canUseKey =
    Array.isArray(withoutRefused.logins) &&
    withoutRefused.logins.some((login) => login.provider === 'anthropic' && login.login === null && login.kinds.includes('api_key'))

  return (
    <div data-compact={toolsMissingOrUnanswered || !slicerReady}>
      <img className="setup-app-icon" src={appMark} alt="" width={73} height={73} />
      <h1>{verdict.title}</h1>
      {verdict.subtitle !== undefined && <p className="setup-lead">{verdict.subtitle}</p>}

      <ul className="setup-checklist">
        <li className="setup-check-item" data-status={slicer.status} data-testid="check-bambu">
          <span className="setup-check-mark">
            <StatusGlyph status={slicer.status} />
          </span>
          <div className="setup-check-copy">
            <b>Bambu Studio</b>
            <span>{bambuDetail}</span>
            {slicer.status !== 'ready' && <span className="setup-check-status">{slicer.label}</span>}
          </div>
        </li>

        {slicerReady && printerSummary !== null && (
          <li className="setup-check-item" data-status="ready" data-testid="check-printer">
            <span className="setup-check-mark">
              <StatusGlyph status="ready" />
            </span>
            <div className="setup-check-copy">
              <b>{printerSummary.name}</b>
              <span>{printerSummary.detail}</span>
            </div>
            <button type="button" className="setup-inline-link" onClick={() => setChangingPrinter(true)}>
              Change
            </button>
          </li>
        )}

        {toolsMissingOrUnanswered &&
          tools.map((row) => (
            <li key={row.id} className="setup-check-item" data-status={row.status} data-testid={`check-${row.id}`}>
              <span className="setup-check-mark">
                <StatusGlyph status={row.status} />
              </span>
              <div className="setup-check-copy">
                <b>{row.name}</b>
                <span>{row.detail}</span>
                {row.status !== 'ready' && <span className="setup-check-status">{row.label}</span>}
              </div>
              {row.action?.kind === 'copy' && (
                <button type="button" className="setup-inline-btn" onClick={() => copy(row.action!.kind === 'copy' ? row.action!.command : '')}>
                  {copied === row.action.command ? 'Copied' : 'Copy install command'}
                </button>
              )}
            </li>
          ))}
      </ul>

      <section className="setup-signin-block" aria-label="Sign in">
        <h2>Sign in to start designing</h2>
        <p className="setup-signin-sub">Use an account you already have.</p>
        <div className="setup-signin-row">
          {AGENTS.map(({ id, provider, name, icon }) => {
            const row = agents.find((entry) => entry.id === id)
            const isSignedIn = row?.status === 'ready'
            const isLoading = row?.status === 'checking'
            return (
              <button
                key={id}
                type="button"
                className="setup-signin-btn"
                data-signed-in={isSignedIn}
                data-testid={`check-${id}`}
                disabled={isLoading}
                onClick={() => {
                  if (!isSignedIn) {
                    void sidecar('auth.login', { provider }).catch((err: unknown) => onError(String(err)))
                  }
                }}
              >
                <span className="setup-provider-icon" aria-hidden="true" dangerouslySetInnerHTML={{ __html: icon }} />
                <span>{isSignedIn ? name : `Sign in with ${name}`}</span>
                {isSignedIn && <span className="setup-signed-tag">Signed in</span>}
              </button>
            )
          })}
        </div>

        {canUseKey && (
          <div className="setup-key-toggle">
            <button
              type="button"
              aria-expanded={keyFormFor === 'anthropic'}
              onClick={() => setKeyFormFor(keyFormFor === 'anthropic' ? null : 'anthropic')}
            >
              Use an API key or proxy
            </button>
          </div>
        )}

        {keyFormFor !== null && Array.isArray(withoutRefused.logins) && !signedIn(withoutRefused.logins, keyFormFor) && (
          <KeyForm provider={keyFormFor} onError={onError} onDone={() => setKeyFormFor(null)} />
        )}

        {signIn}
      </section>

      {verdict.hint !== undefined && <p className="setup-hint-box">{verdict.hint}</p>}

      {!pureSignInScreen && (
        <div className="setup-actions">
          {verdict.go !== 'wait' && (
            <button
              type="button"
              onClick={() => {
                setCopied(null)
                setRound(round + 1)
              }}
            >
              Check again
            </button>
          )}
          <button
            type="button"
            className="primary"
            disabled={verdict.go === 'wait' || verdict.go === 'blocked'}
            onClick={() => void next()}
          >
            {verdict.go === 'without-slicer' ? 'Continue without a slicer' : 'Continue'}
          </button>
        </div>
      )}

      <p className="setup-privacy-line">
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M6 10h12v11H6zM8 10V7a4 4 0 0 1 8 0v3M12 14v3" />
        </svg>
        <span>Your projects stay on your Mac. Your messages go only to the AI model you sign in to.</span>
      </p>
    </div>
  )
}
