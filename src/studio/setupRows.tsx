import { type ReactNode, useEffect, useLayoutEffect, useState } from 'react'
import type { ModelOption, ProviderId, Toolchain } from '../../sidecar/src/protocol'
import { sidecar } from './api'
import type { Found, Row } from './checkRows'
import { Mark } from './marks'
import { findSlicer, readLogins, useStudio } from './store'

/**
 * Asks the sign-ins, the slicer, and the build tools, and fills each part as it answers. A new `round` asks all three
 * again from blank. The store keeps the sign-ins and the slicer, so the chat's banner shows what this look found.
 */
export function useFound(onError: (message: string) => void, round = 0): Found {
  const [toolchain, setToolchain] = useState<Toolchain | 'failed'>()
  const logins = useStudio((s) => s.logins)
  const slicer = useStudio((s) => s.slicer)

  useEffect(() => {
    let current = true
    setToolchain(undefined)
    void sidecar('setup.tools', {}).then(
      (value) => current && setToolchain(value),
      (err: unknown) => {
        if (!current) return
        setToolchain('failed')
        onError(String(err))
      },
    )
    return () => {
      current = false
    }
  }, [round])

  // Before the screen paints, so it never shows what an earlier read or look found.
  useLayoutEffect(() => {
    readLogins(true)
    findSlicer(true)
  }, [round])

  return { toolchain, logins, slicer }
}

export function CheckGroup({ title, rows, testId, act, children }: { title: string; rows: Row[]; testId: 'check' | 'settings'; act: (row: Row) => ReactNode; children?: ReactNode }) {
  return (
    <section className="setup-group" aria-label={title}>
      <h2>{title}</h2>
      <ul>
        {rows.map((row) => (
          <li key={row.id} className="setup-row" data-status={row.status} data-testid={`${testId}-${row.id}`}>
            <span className="setup-icon" aria-hidden="true" dangerouslySetInnerHTML={{ __html: row.icon }} />
            <span className="setup-what">
              <span className="setup-name">{row.name}</span>
              <span className="setup-detail">{row.detail}</span>
            </span>
            <span className="setup-act">{act(row)}</span>
            <span className="setup-status">{row.label}</span>
          </li>
        ))}
      </ul>
      {children}
    </section>
  )
}

export function ModelRow({
  model,
  className,
  name,
  checked,
  onPick,
  showMark = true,
  showDescription = true,
}: {
  model: ModelOption
  className: string
  name: string
  checked: boolean
  onPick: () => void
  showMark?: boolean
  showDescription?: boolean
}) {
  return (
    <label className={className}>
      <input type="radio" name={name} checked={checked} onChange={onPick} />
      {showMark && <Mark modelId={model.modelId} />}
      <span className="setup-what">
        <span className="setup-name">{model.name}</span>
        {showDescription && model.description && <span className="setup-detail">{model.description}</span>}
      </span>
    </label>
  )
}

export function AstraSwitch({
  id,
  signedIn,
  on,
  busy,
  onChange,
  label = 'Start new designs with a helper',
  description = 'The lead model can ask the helper to check its work.',
  className = 'setup-switch-row',
}: {
  id: string
  signedIn: boolean
  on: boolean
  busy: boolean
  onChange: (on: boolean) => void
  label?: string
  description?: string
  className?: string
}) {
  const note = signedIn ? description : 'Needs a ChatGPT sign-in.'
  return (
    <div className={className}>
      <div className="setup-what">
        <label htmlFor={id}>{label}</label>
        <span id={`${id}-about`} className="setup-detail">
          {note}
        </span>
      </div>
      <input
        id={id}
        type="checkbox"
        role="switch"
        checked={signedIn && on}
        disabled={!signedIn || busy}
        aria-describedby={`${id}-about`}
        onChange={(event) => onChange(event.target.checked)}
      />
    </div>
  )
}

export function KeyForm({
  provider,
  onError,
  onDone,
}: {
  provider: ProviderId
  onError: (message: string) => void
  onDone?: () => void
}) {
  const [key, setKey] = useState('')
  const [baseUrl, setBaseUrl] = useState('')
  const [saving, setSaving] = useState(false)
  return (
    <form
      className="setup-key-form"
      onSubmit={(event) => {
        event.preventDefault()
        if (key === '' || saving) return
        setSaving(true)
        void sidecar('auth.setKey', { provider, key, ...(baseUrl.trim() === '' ? {} : { baseUrl: baseUrl.trim() }) })
          .then(
            () => {
              setKey('')
              setBaseUrl('')
              onDone?.()
            },
            (err: unknown) => onError(String(err)),
          )
          .finally(() => setSaving(false))
      }}
    >
      <input
        type="password"
        placeholder="API key or token"
        value={key}
        onChange={(e) => setKey(e.target.value)}
        aria-label="API key or token"
        disabled={saving}
      />
      {provider === 'anthropic' && (
        <input
          placeholder="Proxy URL (optional)"
          value={baseUrl}
          onChange={(e) => setBaseUrl(e.target.value)}
          aria-label="Proxy URL"
          disabled={saving}
        />
      )}
      <div className="setup-key-form-actions">
        {onDone && (
          <button type="button" className="setup-inline-btn" disabled={saving} onClick={onDone}>
            Cancel
          </button>
        )}
        <button type="submit" className="setup-inline-btn" disabled={key === '' || saving}>
          Save
        </button>
      </div>
    </form>
  )
}
