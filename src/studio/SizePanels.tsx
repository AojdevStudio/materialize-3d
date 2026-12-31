import { useEffect, useId, useState } from 'react'
import type { Engine, Size, StaleOutput } from '../../sidecar/src/protocol'
import { fileName, formatSize } from './files'
import {
  changedEntries,
  describeStale,
  formatMm,
  parseTypedSize,
  stepSize,
  unbuiltChanges,
  type SizeSessionController,
  type SizeSessionState,
} from './sizeSession'

export type JigControl = {
  state: SizeSessionState
  actions: SizeSessionController
  engine: Engine
  engineDown: boolean
  canRequestNewPrint: boolean
  slicerFound: boolean | null
  onRequestNewPrint: () => void
  onDraftAddSizes: () => void
  onSaveVersion?: () => void
  savingVersion?: boolean
  hasUnsavedChanges?: boolean
  versionError?: string | null
}

function CheckMark() {
  return (
    <svg className="check-mark" width="17" height="17" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M4 12l5 5L20 6" />
    </svg>
  )
}

function CloseIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
      <path d="M6 6l12 12M18 6L6 18" />
    </svg>
  )
}

function MacIcon() {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 5h16v11H4zM2 20h20" />
    </svg>
  )
}

function percentOf(size: Size, value: number): number {
  const span = size.max - size.min
  if (span <= 0) return 0
  return Math.max(0, Math.min(100, ((value - size.min) / span) * 100))
}

function SizeSlider({
  size,
  value,
  baseline,
  changed,
  disabled,
  sizeKind,
  onBeginDrag,
  onPreview,
  onEndDrag,
  onNudge,
  onFocus,
}: {
  size: Size
  value: number
  baseline: number
  changed: boolean
  disabled: boolean
  sizeKind: 'large' | 'compact'
  onBeginDrag: () => void
  onPreview: (v: number) => void
  onEndDrag: () => void
  onNudge: (v: number) => void
  onFocus: () => void
}) {
  const [pointerActive, setPointerActive] = useState(false)
  const pct = percentOf(size, value)
  const basePct = percentOf(size, baseline)
  const showBaseTick = sizeKind === 'large' || Math.abs(baseline - value) > 1e-8

  useEffect(() => {
    if (!pointerActive) return
    const finish = () => {
      setPointerActive(false)
      onEndDrag()
    }
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', finish)
    window.addEventListener('mouseup', finish)
    return () => {
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', finish)
      window.removeEventListener('mouseup', finish)
    }
  }, [pointerActive, onEndDrag])

  return (
    <div
      className="size-slider-wrap"
      data-kind={sizeKind}
      data-changed={changed ? 'true' : 'false'}
      style={{ '--p': `${pct}%` } as React.CSSProperties}
    >
      <div className="size-slider-track" aria-hidden="true">
        <i className="size-slider-fill" />
        {showBaseTick && <span className="size-slider-tick" style={{ left: `${basePct}%` }} />}
        <u className="size-slider-thumb" />
      </div>
      <input
        type="range"
        className="size-slider-input"
        aria-label={size.label}
        aria-valuetext={`${formatMm(value)} mm`}
        min={size.min}
        max={size.max}
        step={size.step}
        value={value}
        disabled={disabled}
        onFocus={onFocus}
        onPointerDown={() => {
          setPointerActive(true)
          onBeginDrag()
        }}
        onChange={(event) => {
          const next = Number(event.target.value)
          if (pointerActive) onPreview(next)
          else onNudge(next)
        }}
      />
    </div>
  )
}

function SizeFeedback({
  rebuilding,
  checks,
  failure,
  externalNotice,
  stale,
  canRequestNewPrint,
  slicerFound,
  onRequestNewPrint,
}: {
  rebuilding: boolean
  checks: string[] | null
  failure: string | null
  externalNotice: string | null
  stale: StaleOutput[]
  canRequestNewPrint: boolean
  slicerFound: boolean | null
  onRequestNewPrint: () => void
}) {
  const staleText = describeStale(stale)
  const needsNewPrint = stale.includes('print')

  return (
    <>
      {rebuilding && (
        <p className="size-working-row" role="status" aria-live="polite">
          <span className="size-spinner" aria-hidden="true" />
          <span>Rebuilding on your Mac… No AI needed.</span>
        </p>
      )}
      {failure && (
        <div className="size-feedback size-feedback-error" role="alert" data-testid="size-error">
          <strong>Could not update the part</strong>
          <p>{failure}</p>
          <span>The previous part is still shown.</span>
        </div>
      )}
      {externalNotice && (
        <p className="size-feedback size-feedback-note" role="status">
          {externalNotice}
        </p>
      )}
      {!rebuilding && stale.length > 0 && (
        <div className="size-feedback size-feedback-stale" role="status" data-testid="size-stale">
          <p>{staleText}</p>
          {needsNewPrint && canRequestNewPrint && (
            <button type="button" className="link-action" onClick={onRequestNewPrint}>
              Make new print file
            </button>
          )}
          {needsNewPrint && !canRequestNewPrint && slicerFound === false && (
            <span className="size-stale-hint">Install Bambu Studio to make a new print file.</span>
          )}
        </div>
      )}
      {!rebuilding && checks && checks.length > 0 && (
        <div className="size-checks" data-testid="size-checks">
          <strong>Checked again after your change</strong>
          <ul>
            {checks.map((line) => (
              <li key={line}>
                <CheckMark />
                <span>{line}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  )
}

/** Frame 10: small panel for one touched measurement on the part. */
export function SingleSizePanel({ jig }: { jig: JigControl }) {
  const { state, actions, engineDown, canRequestNewPrint, slicerFound, onRequestNewPrint } = jig
  const sizes = state.availability.status === 'ready' ? state.availability.sizes : []
  const singleId = state.panel.kind === 'single' ? state.panel.id : null
  const size = singleId !== null ? sizes.find((s) => s.id === singleId) : undefined
  const [typed, setTyped] = useState<string | null>(null)
  const [inputError, setInputError] = useState<string | null>(null)

  const currentVal = size ? (state.draft[size.id] ?? size.value) : 0
  const baselineVal = size ? (state.baseline[size.id] ?? size.value) : 0
  const committedVal = size ? (state.committed[size.id] ?? size.value) : 0

  useEffect(() => {
    setTyped(null)
    setInputError(null)
  }, [size?.id, currentVal])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (typed !== null || inputError !== null) {
        event.preventDefault()
        setTyped(null)
        setInputError(null)
        return
      }
      event.preventDefault()
      actions.close()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [actions, typed, inputError])

  if (!size) return null

  const disabled = engineDown
  const isUnbuilt = Math.abs(currentVal - committedVal) > 1e-8
  const isChanged = Math.abs(currentVal - baselineVal) > 1e-8
  const atMin = currentVal <= size.min + 1e-8
  const atMax = currentVal >= size.max - 1e-8

  const commitTyped = () => {
    if (typed === null) return
    const parsed = parseTypedSize(size, typed)
    if (!parsed.ok) {
      setInputError(parsed.reason)
      return
    }
    setInputError(null)
    setTyped(null)
    actions.commitValueNow(size.id, parsed.value)
  }

  return (
    <section className="size-card size-card-single" aria-label={size.label} data-testid="single-size-panel">
      <div className="size-card-head">
        <h1>{size.label}</h1>
        <button type="button" className="size-close" aria-label="Close" onClick={() => actions.close()}>
          <CloseIcon />
        </button>
      </div>

      <div className="size-single-controls">
        <label className="size-big-box" data-invalid={inputError ? 'true' : 'false'}>
          <input
            type="text"
            inputMode="decimal"
            aria-label={`${size.label} in mm`}
            aria-invalid={inputError ? 'true' : undefined}
            value={typed ?? formatMm(currentVal)}
            disabled={disabled}
            onChange={(event) => {
              setTyped(event.target.value)
              setInputError(null)
            }}
            onBlur={commitTyped}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                commitTyped()
              } else if (event.key === 'Escape') {
                event.stopPropagation()
                setTyped(null)
                setInputError(null)
              }
            }}
          />
          <span className="size-unit">mm</span>
        </label>

        <div className="size-big-stepper">
          <button
            type="button"
            aria-label={`Smaller ${size.label}`}
            disabled={disabled || atMin}
            onClick={() => {
              setTyped(null)
              setInputError(null)
              actions.nudgeValue(size.id, stepSize(size, currentVal, -1))
            }}
          >
            −
          </button>
          <span className="size-stepper-sep" aria-hidden="true" />
          <button
            type="button"
            aria-label={`Larger ${size.label}`}
            disabled={disabled || atMax}
            onClick={() => {
              setTyped(null)
              setInputError(null)
              actions.nudgeValue(size.id, stepSize(size, currentVal, 1))
            }}
          >
            +
          </button>
        </div>
      </div>

      {inputError && (
        <p className="size-input-error" role="alert">
          {inputError}
        </p>
      )}

      <div className="size-single-slider">
        <SizeSlider
          size={size}
          value={currentVal}
          baseline={baselineVal}
          changed={true}
          disabled={disabled}
          sizeKind="large"
          onBeginDrag={() => actions.beginDrag(size.id)}
          onPreview={(v) => actions.previewValue(size.id, v)}
          onEndDrag={() => actions.endDrag()}
          onNudge={(v) => actions.nudgeValue(size.id, v)}
          onFocus={() => actions.highlight(size.id)}
        />
        <div className="size-range-labels">
          <span>{formatMm(size.min)} mm</span>
          <span>
            {isUnbuilt ? `Not built yet · was ${formatMm(baselineVal)} mm` : `Was ${formatMm(baselineVal)} mm`}
          </span>
          <span>{formatMm(size.max)} mm</span>
        </div>
      </div>

      <p className="size-no-ai">
        <MacIcon />
        <span>
          <strong>No AI needed.</strong>{' '}
          {state.rebuilding
            ? 'Rebuilding on your Mac…'
            : isUnbuilt
              ? 'Release or pause to rebuild on your Mac.'
              : 'The part rebuilds on your Mac in a few seconds.'}
        </span>
      </p>

      <SizeFeedback
        rebuilding={state.rebuilding}
        checks={!isUnbuilt ? state.checks : null}
        failure={state.failure}
        externalNotice={state.externalNotice}
        stale={state.stale}
        canRequestNewPrint={canRequestNewPrint}
        slicerFound={slicerFound}
        onRequestNewPrint={onRequestNewPrint}
      />

      <div className="size-single-actions">
        {isUnbuilt ? (
          <button
            type="button"
            className="action primary"
            disabled={disabled || state.rebuilding}
            onClick={() => actions.applyNow()}
          >
            Update the part
          </button>
        ) : (
          <button type="button" className="action primary" onClick={() => actions.close()}>
            Done
          </button>
        )}
        <button type="button" className="action" onClick={() => actions.openAll()}>
          All sizes
        </button>
        {isChanged && (
          <button
            type="button"
            className="link-action"
            disabled={disabled || state.rebuilding}
            onClick={() => actions.reset()}
          >
            Reset
          </button>
        )}
      </div>
    </section>
  )
}

function SizeRow({
  size,
  value,
  baseline,
  committed,
  disabled,
  actions,
}: {
  size: Size
  value: number
  baseline: number
  committed: number
  disabled: boolean
  actions: SizeSessionController
}) {
  const inputId = useId()
  const [typed, setTyped] = useState<string | null>(null)
  const [inputError, setInputError] = useState<string | null>(null)

  useEffect(() => {
    setTyped(null)
    setInputError(null)
  }, [value])

  const isChanged = Math.abs(value - baseline) > 1e-8
  const isUnbuilt = Math.abs(value - committed) > 1e-8
  const atMin = value <= size.min + 1e-8
  const atMax = value >= size.max - 1e-8

  const commitTyped = () => {
    if (typed === null) return
    const parsed = parseTypedSize(size, typed)
    if (!parsed.ok) {
      setInputError(parsed.reason)
      return
    }
    setInputError(null)
    setTyped(null)
    actions.commitValueNow(size.id, parsed.value)
  }

  return (
    <div
      className="size-row"
      data-state={isChanged ? 'changed' : 'same'}
      data-unbuilt={isUnbuilt ? 'true' : 'false'}
      onMouseEnter={() => actions.highlight(size.id)}
      onMouseLeave={() => actions.highlight(null)}
    >
      <div className="size-row-head">
        <label htmlFor={inputId} className="size-row-label">
          <span>{size.label}</span>
          {isUnbuilt && <em className="size-row-unbuilt">Not built yet</em>}
        </label>
        <div className="size-row-stepper" data-invalid={inputError ? 'true' : 'false'}>
          <button
            type="button"
            aria-label={`Smaller ${size.label}`}
            disabled={disabled || atMin}
            onClick={() => {
              setTyped(null)
              setInputError(null)
              actions.nudgeValue(size.id, stepSize(size, value, -1))
            }}
          >
            −
          </button>
          <span className="size-row-input-wrap">
            <input
              id={inputId}
              type="text"
              inputMode="decimal"
              aria-label={`${size.label} in mm`}
              aria-invalid={inputError ? 'true' : undefined}
              value={typed ?? formatMm(value)}
              disabled={disabled}
              onFocus={() => actions.highlight(size.id)}
              onChange={(event) => {
                setTyped(event.target.value)
                setInputError(null)
              }}
              onBlur={commitTyped}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  commitTyped()
                } else if (event.key === 'Escape') {
                  event.stopPropagation()
                  setTyped(null)
                  setInputError(null)
                }
              }}
            />
            <span className="size-row-unit">mm</span>
          </span>
          <button
            type="button"
            aria-label={`Larger ${size.label}`}
            disabled={disabled || atMax}
            onClick={() => {
              setTyped(null)
              setInputError(null)
              actions.nudgeValue(size.id, stepSize(size, value, 1))
            }}
          >
            +
          </button>
        </div>
      </div>

      {inputError && (
        <p className="size-input-error" role="alert">
          {inputError}
        </p>
      )}

      <SizeSlider
        size={size}
        value={value}
        baseline={baseline}
        changed={isChanged}
        disabled={disabled}
        sizeKind="compact"
        onBeginDrag={() => actions.beginDrag(size.id)}
        onPreview={(v) => actions.previewValue(size.id, v)}
        onEndDrag={() => actions.endDrag()}
        onNudge={(v) => actions.nudgeValue(size.id, v)}
        onFocus={() => actions.highlight(size.id)}
      />
    </div>
  )
}

/** Frame 11: full list of adjustable sizes on the left of the stage. */
export function AllSizesPanel({ jig }: { jig: JigControl }) {
  const { state, actions, engineDown, canRequestNewPrint, slicerFound, onRequestNewPrint, versionError } = jig
  const sizes = state.availability.status === 'ready' ? state.availability.sizes : []

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        actions.close()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [actions])

  if (sizes.length === 0) return null

  return (
    <section className="size-card size-card-all" aria-label="Sizes" data-testid="all-sizes-panel">
      <div className="size-card-head">
        <h1>Adjust the sizes</h1>
        <button type="button" className="size-close" aria-label="Close" onClick={() => actions.close()}>
          <CloseIcon />
        </button>
      </div>
      <p className="size-card-sub">
        Every part comes with its own set. Changing one rebuilds the part on your Mac, with no AI.
      </p>

      <div className="size-rows-list">
        {sizes.map((size) => (
          <SizeRow
            key={size.id}
            size={size}
            value={state.draft[size.id] ?? size.value}
            baseline={state.baseline[size.id] ?? size.value}
            committed={state.committed[size.id] ?? size.value}
            disabled={engineDown}
            actions={actions}
          />
        ))}
      </div>

      <SizeFeedback
        rebuilding={state.rebuilding}
        checks={state.checks}
        failure={state.failure ?? versionError ?? null}
        externalNotice={state.externalNotice}
        stale={state.stale}
        canRequestNewPrint={canRequestNewPrint}
        slicerFound={slicerFound}
        onRequestNewPrint={onRequestNewPrint}
      />
    </section>
  )
}

/** Entry control on the finished screen: "Adjust the sizes", or the plain no-sizes path / Blender reason. */
export function SizeEntryAction({ jig, showUnavailable = true }: { jig: JigControl; showUnavailable?: boolean }) {
  const { state, actions, engine, engineDown, onDraftAddSizes } = jig
  if (state.availability.status === 'ready') {
    return (
      <div className="stage-sizes-entry">
        <button
          type="button"
          className="link-action"
          disabled={engineDown}
          onClick={() => actions.openAll()}
        >
          Adjust the sizes
        </button>
        {state.failure && (
          <div className="size-feedback size-feedback-error" role="alert" data-testid="size-error">
            <strong>Could not update the part</strong>
            <p>{state.failure}</p>
          </div>
        )}
      </div>
    )
  }

  if (!showUnavailable || state.availability.status !== 'unavailable') return null

  if (engine === 'blender') {
    return (
      <p className="stage-sizes-unavailable" data-testid="sizes-unavailable">
        {state.availability.reason}
      </p>
    )
  }

  return (
    <div className="stage-sizes-unavailable" data-testid="sizes-unavailable">
      <button type="button" className="link-action" onClick={onDraftAddSizes}>
        Ask for adjustable sizes
      </button>
      <span>This uses AI. It writes a message below for you to send.</span>
    </div>
  )
}

/** Left side of the bottom bar while a size panel is open (or shows stale summary on finished screen). */
export function SizePromptMeta({
  jig,
  modelRel,
  modelSize,
}: {
  jig: JigControl
  modelRel: string
  modelSize: number
}) {
  const { state } = jig
  const sizes = state.availability.status === 'ready' ? state.availability.sizes : []
  const changed = changedEntries(sizes, state.baseline, state.draft)
  const hasUnbuilt = Object.keys(unbuiltChanges(sizes, state.committed, state.draft)).length > 0

  if (state.panel.kind === 'single') {
    const singleId = state.panel.id
    const size = sizes.find((s) => s.id === singleId)
    if (size) {
      const currentVal = state.draft[size.id] ?? size.value
      const baseVal = state.baseline[size.id] ?? size.value
      const suffix = state.rebuilding ? ', rebuilding…' : hasUnbuilt ? ', not built yet' : ''
      return (
        <div className="prompt-meta">
          <strong>{Math.abs(currentVal - baseVal) > 1e-8 ? `${size.label}, changed` : size.label}</strong>
          <span>
            {formatMm(currentVal)} mm{Math.abs(currentVal - baseVal) > 1e-8 ? ` (was ${formatMm(baseVal)} mm)` : ''}
            {suffix}
          </span>
        </div>
      )
    }
  }

  if (changed.length > 0) {
    const detail =
      changed.length === 1
        ? `${changed[0].label}, ${formatMm(changed[0].from)} to ${formatMm(changed[0].to)} mm`
        : changed.map((item) => item.label).join(', ')
    const suffix = state.rebuilding ? ' · rebuilding…' : hasUnbuilt ? ' · not built yet' : ''
    return (
      <div className="prompt-meta">
        <strong>{changed.length === 1 ? '1 size changed' : `${changed.length} sizes changed`}</strong>
        <span>
          {detail}
          {suffix}
        </span>
      </div>
    )
  }

  return (
    <div className="prompt-meta">
      <strong>{fileName(modelRel)}</strong>
      <span>{state.rebuilding ? 'Rebuilding…' : formatSize(modelSize)}</span>
    </div>
  )
}

/** Right side of the bottom bar while Frame 11 is open: Reset and Save as a new version. */
export function SizePromptActions({ jig }: { jig: JigControl }) {
  const { state, actions, engineDown, onSaveVersion, savingVersion = false, hasUnsavedChanges = false } = jig
  const sizes = state.availability.status === 'ready' ? state.availability.sizes : []
  const changed = changedEntries(sizes, state.baseline, state.draft)
  const hasUnbuilt = Object.keys(unbuiltChanges(sizes, state.committed, state.draft)).length > 0
  const canSave = (changed.length > 0 || hasUnsavedChanges) && !hasUnbuilt && !state.rebuilding && !savingVersion && !engineDown

  if (state.panel.kind !== 'all') return null

  return (
    <div className="prompt-cta size-prompt-actions">
      <button
        type="button"
        className="action"
        disabled={changed.length === 0 || state.rebuilding || savingVersion || engineDown}
        onClick={() => actions.reset()}
      >
        Reset
      </button>
      {onSaveVersion ? (
        <button
          type="button"
          className="action primary"
          disabled={!canSave}
          onClick={onSaveVersion}
          data-testid="save-new-version"
        >
          {savingVersion ? 'Saving…' : 'Save as a new version'}
        </button>
      ) : (
        <button type="button" className="action primary" onClick={() => actions.close()}>
          Done
        </button>
      )}
    </div>
  )
}
