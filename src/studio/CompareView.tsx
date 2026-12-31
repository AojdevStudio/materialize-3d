import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { extensionOf } from '../../sidecar/src/fileKinds'
import type { Project, VersionSizeValue, VersionSummary, VersionsView } from '../../sidecar/src/protocol'
import { fileUrl, versionFileUrl, type ProjectFile } from './api'
import { madeBefore, panelFiles } from './files'
import ModelView, { type CameraPose, type CameraSync } from './ModelView'
import { compareVersions, defaultComparePair } from './versionDiff'

type Props = {
  project: Project
  versions: VersionsView
  files: ProjectFile[]
  /** The sizes of the live part, for a current version changed since it was saved. */
  liveSizes: VersionSizeValue[]
  running: boolean
  engineDown: boolean
  restoring: boolean
  error: string | null
  canRequestPrint: boolean
  canRequestNewPrint?: boolean
  composer: ReactNode
  onClose: () => void
  onRestore: (version: number) => void
  onRequestPrint: () => void
  onRequestNewPrint?: () => void
  onOpenPrint: (rel: string) => void
}

function createCameraBus() {
  const listeners = new Map<'left' | 'right', (pose: CameraPose) => void>()
  const makePeer = (side: 'left' | 'right'): CameraSync => ({
    onCamera(pose) {
      const other = side === 'left' ? 'right' : 'left'
      listeners.get(other)?.(pose)
    },
    subscribe(apply) {
      listeners.set(side, apply)
      return () => {
        if (listeners.get(side) === apply) listeners.delete(side)
      }
    },
  })
  return { left: makePeer('left'), right: makePeer('right') }
}

function FallbackThumb() {
  return (
    <svg width="28" height="24" viewBox="0 0 28 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <path d="M14 2L25 7.5V16.5L14 22L3 16.5V7.5L14 2Z" />
      <path d="M14 13L25 7.5M14 13L3 7.5M14 13V22" opacity="0.55" />
    </svg>
  )
}

function VersionThumb({ projectId, version }: { projectId: string; version: VersionSummary }) {
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    setFailed(false)
  }, [projectId, version.number, version.previewRel])

  if (!version.previewRel || failed) {
    return (
      <span className="version-card-thumb">
        <FallbackThumb />
      </span>
    )
  }
  return (
    <span className="version-card-thumb">
      <img
        src={versionFileUrl(projectId, version.number, version.previewRel)}
        alt=""
        data-views={version.previewRel === 'build/preview.png' || undefined}
        onError={() => setFailed(true)}
      />
    </span>
  )
}

export default function CompareView({
  project,
  versions,
  files,
  liveSizes,
  running,
  engineDown,
  restoring,
  error,
  canRequestPrint,
  canRequestNewPrint = false,
  composer,
  onClose,
  onRestore,
  onRequestPrint,
  onRequestNewPrint,
  onOpenPrint,
}: Props) {
  const { model: liveModel, prints: livePrints } = panelFiles(files)
  // The current side shows the live part, as its print button is for that one, also when it changed since it was saved.
  const edited = versions.unsaved && liveModel !== undefined
  const list = useMemo(
    () =>
      versions.versions.map((v): VersionSummary =>
        edited && v.number === versions.current
          ? { ...v, sizes: liveSizes, params: undefined, checks: [], prompt: undefined, label: 'Changed, not saved as a version yet' }
          : v,
      ),
    [versions.versions, versions.current, edited, liveSizes],
  )
  const defaultPair = useMemo(() => defaultComparePair(list, versions.current), [list, versions.current])
  const [updating, setUpdating] = useState(false)
  const [pickedLeft, setPickedLeft] = useState<number | null>(null)
  const [pickedRight, setPickedRight] = useState<number | null>(null)
  const cardRefs = useRef<Map<number, HTMLButtonElement>>(new Map())
  useEffect(() => {
    setPickedLeft(null)
    setPickedRight(null)
  }, [project.id, versions.current])

  const right =
    (pickedRight !== null ? list.find((v) => v.number === pickedRight) : undefined) ??
    defaultPair?.right ??
    list[list.length - 1]
  const left =
    (pickedLeft !== null && pickedLeft !== right?.number ? list.find((v) => v.number === pickedLeft) : undefined) ??
    (defaultPair && defaultPair.left.number !== right?.number ? defaultPair.left : list.find((v) => v.number !== right?.number))

  const cameraBus = useMemo(() => createCameraBus(), [])

  // Keep the right/current version card visible in the strip when opening Compare with many versions.
  useEffect(() => {
    if (!right) return
    const card = cardRefs.current.get(right.number)
    if (card && typeof card.scrollIntoView === 'function') {
      card.scrollIntoView({ block: 'nearest', inline: 'end' })
    }
  }, [project.id, right?.number])

  // Close on Escape (unless typing non-empty text in the composer).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      const target = event.target as HTMLElement | null
      if (target && (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT') && (target as HTMLInputElement).value) {
        return
      }
      event.preventDefault()
      onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  if (!left || !right) return null

  const diff = compareVersions(left, right)
  const currentNum = versions.current
  const leftIsCurrent = left.number === currentNum
  const rightIsCurrent = right.number === currentNum
  const currentTag = edited ? 'edited' : 'current'
  const modelUrl = (v: VersionSummary) =>
    edited && liveModel && v.number === currentNum
      ? { url: fileUrl(project.id, liveModel.rel, liveModel.modifiedMs), ext: extensionOf(liveModel.rel) }
      : { url: versionFileUrl(project.id, v.number, v.modelRel), ext: extensionOf(v.modelRel) }
  const leftTag = leftIsCurrent
    ? `Version ${left.number}, ${currentTag}`
    : left.number < right.number
      ? `Version ${left.number}, earlier`
      : `Version ${left.number}, later`
  const rightTag = rightIsCurrent
    ? `Version ${right.number}, ${currentTag}`
    : right.number > left.number
      ? `Version ${right.number}, later`
      : `Version ${right.number}, earlier`

  const activeValidPrint = livePrints.length > 0 && !madeBefore(livePrints[0]!, liveModel) ? livePrints[0] : undefined
  const activeOutdatedPrint = livePrints.length > 0 && madeBefore(livePrints[0]!, liveModel)
  const busy = running || restoring || engineDown

  const renderCurrentAction = () => {
    if (activeValidPrint) {
      return (
        <button type="button" className="action primary" disabled={updating} onClick={() => onOpenPrint(activeValidPrint.rel)}>
          Open in Bambu Studio
        </button>
      )
    }
    if (activeOutdatedPrint && canRequestNewPrint && onRequestNewPrint) {
      return (
        <button type="button" className="action primary" onClick={onRequestNewPrint}>
          Make new print file
        </button>
      )
    }
    if (canRequestPrint) {
      return (
        <button type="button" className="action primary" onClick={onRequestPrint}>
          Make print file
        </button>
      )
    }
    return null
  }

  const headerLead = rightIsCurrent
    ? edited
      ? `Version ${right.number}, edited.`
      : `Version ${right.number} is ready.`
    : `Comparing version ${left.number} and version ${right.number}.`
  const headerDetail = right.prompt
    ? `You asked, “${right.prompt}”`
    : right.source === 'sizes' && !(edited && rightIsCurrent)
      ? `Adjusted ${right.label}`
      : right.label

  const pickVersion = (num: number, shiftKey: boolean) => {
    if (shiftKey && num !== left.number) {
      setPickedRight(num)
      return
    }
    if (num === right.number || num === left.number) return
    setPickedLeft(num)
  }

  const onStripKeyDown = (event: React.KeyboardEvent, index: number) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight' && event.key !== 'Home' && event.key !== 'End') return
    event.preventDefault()
    const nextIndex =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? list.length - 1
          : Math.max(0, Math.min(list.length - 1, index + (event.key === 'ArrowRight' ? 1 : -1)))
    const nextVer = list[nextIndex]
    if (!nextVer) return
    const el = cardRefs.current.get(nextVer.number)
    el?.focus()
    el?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }

  return (
    <main className="project-compare" aria-label="Compare versions" data-testid="compare-screen">
      <div className="compare-header">
        <p className="compare-summary" title={`${headerLead} ${headerDetail}`}>
          <strong>{headerLead}</strong>{' '}
          <span>{headerDetail}</span>
        </p>
        <button type="button" className="action" onClick={onClose}>
          Close compare
        </button>
      </div>

      {error && (
        <p className="compare-error" role="alert" data-testid="compare-error">
          {error}
        </p>
      )}

      <div className="compare-split">
        <section className="compare-pane compare-pane-left" aria-label={`Version ${left.number}`} data-testid="compare-left">
          <span className="compare-pane-tag" data-current={leftIsCurrent ? 'true' : 'false'}>
            {leftTag}
          </span>
          <div className="compare-model">
            <ModelView
              {...modelUrl(left)}
              studio
              controls={false}
              retry
              sync={cameraBus.left}
              onUpdating={leftIsCurrent ? setUpdating : undefined}
            />
          </div>
          <div className="compare-caption">
            <h2>{diff.leftHeadline}</h2>
            <p title={diff.leftDetail}>{diff.leftDetail}</p>
            <div className="compare-pane-action">
              {!leftIsCurrent ? (
                <button
                  type="button"
                  className="action"
                  disabled={busy}
                  onClick={() => onRestore(left.number)}
                  data-testid={`restore-version-${left.number}`}
                >
                  {restoring ? 'Going back…' : `Go back to version ${left.number}`}
                </button>
              ) : (
                renderCurrentAction()
              )}
            </div>
          </div>
        </section>

        <section className="compare-pane compare-pane-right" aria-label={`Version ${right.number}`} data-testid="compare-right">
          <span className="compare-pane-tag" data-current={rightIsCurrent ? 'true' : 'false'}>
            {rightTag}
          </span>
          <div className="compare-model">
            <ModelView
              {...modelUrl(right)}
              studio
              controls={false}
              retry
              sync={cameraBus.right}
              onUpdating={rightIsCurrent ? setUpdating : undefined}
            />
          </div>
          <div className="compare-caption">
            <h2>
              <span>{diff.rightHeadline}</span>
              {diff.delta && <span className="compare-delta">{diff.delta}</span>}
            </h2>
            <p title={diff.rightDetail}>{diff.rightDetail}</p>
            <div className="compare-pane-action">
              {rightIsCurrent ? (
                renderCurrentAction()
              ) : (
                <button
                  type="button"
                  className="action"
                  disabled={busy}
                  onClick={() => onRestore(right.number)}
                  data-testid={`restore-version-${right.number}`}
                >
                  {restoring ? 'Going back…' : `Go back to version ${right.number}`}
                </button>
              )}
            </div>
          </div>
        </section>
      </div>

      <footer className="compare-footer">
        <div className="version-strip" role="group" aria-label="Saved versions" data-testid="version-strip">
          {list.map((v, idx) => {
            const isNow = v.number === right.number
            const isCompared = v.number === left.number
            const state = isNow ? 'now' : isCompared ? 'compared' : 'past'
            return (
              <button
                key={v.number}
                ref={(el) => {
                  if (el) cardRefs.current.set(v.number, el)
                  else cardRefs.current.delete(v.number)
                }}
                type="button"
                className="version-card"
                data-state={state}
                aria-pressed={isNow || isCompared}
                aria-label={`Version ${v.number}: ${v.label}${v.number === currentNum ? ' (current)' : ''}`}
                title={`Version ${v.number} — ${v.label}`}
                onClick={(event) => pickVersion(v.number, event.shiftKey)}
                onKeyDown={(event) => onStripKeyDown(event, idx)}
                data-testid={`version-card-${v.number}`}
              >
                <VersionThumb projectId={project.id} version={v} />
                <span className="version-card-text">
                  <strong>Version {v.number}</strong>
                  <span>{v.label}</span>
                </span>
              </button>
            )
          })}
        </div>
        <div className="compare-composer">
          <div className="project-prompt" data-layout="compare">
            {composer}
          </div>
        </div>
      </footer>

      <span className="sr-only" role="status" aria-live="polite">
        {restoring
          ? 'Restoring selected version.'
          : `Comparing Version ${left.number} with Version ${right.number}.`}
      </span>
    </main>
  )
}
