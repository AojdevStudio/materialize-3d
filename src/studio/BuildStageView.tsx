import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Turn } from '../../sidecar/src/protocol'
import type { ProjectFile } from './api'
import type { BuildAnimationMode, BuildAnimationState } from './buildAnimation'
import {
  deriveBuildProgress,
  formatBuildElapsed,
  hasStoppedOrFailedTurn,
  useReducedMotion,
  useVisibleElapsed,
  type BuildCheckStep,
  type BuildProgress,
} from './buildStage'
import type { ChatItem } from './transcript'

function CheckIcon() {
  return (
    <svg className="build-step-check" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M4 12l5 5L20 6" />
    </svg>
  )
}

function StepRow({ step }: { step: BuildCheckStep }) {
  return (
    <li className="build-step" data-state={step.state}>
      <span className="build-step-mark" aria-hidden="true">
        {step.state === 'done' ? <CheckIcon /> : <i />}
      </span>
      <span className="build-step-label">{step.label}</span>
    </li>
  )
}

type BuildStatusProps = {
  progress: BuildProgress
  turn: Turn | null
  onStop?: () => void
  onShowWorkLog: () => void
}

/**
 * Left status column of Frame 06: live elapsed time + Stop, plain headline derived from real steps,
 * monotonic progress bar (never claims time left or runs backwards), real ticked steps, and Show work log.
 */
export function BuildStatusColumn({ progress, turn, onStop, onShowWorkLog }: BuildStatusProps) {
  const elapsed = useVisibleElapsed(turn?.startedMs)
  const [hidden, setHidden] = useState(() => (typeof document !== 'undefined' ? document.hidden : false))

  useEffect(() => {
    const onVisibility = () => setHidden(document.hidden)
    document.addEventListener('visibilitychange', onVisibility)
    return () => document.removeEventListener('visibilitychange', onVisibility)
  }, [])

  const pct = Math.round(progress.progress * 100)
  const statusText = elapsed !== undefined ? `Building, ${formatBuildElapsed(elapsed)}` : 'Building'

  return (
    <div className="build-status-col" data-stage={progress.stage.kind} data-paused={hidden ? 'true' : 'false'}>
      <div className="build-status-top">
        <span className="build-status-state" data-testid="working">
          <svg className="build-ring" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden="true">
            <path d="M12 3a9 9 0 1 1-9 9" />
          </svg>
          <span className="build-elapsed">{statusText}</span>
        </span>
        {onStop && (
          <button type="button" className="build-stop-btn" onClick={onStop} data-testid="stop">
            Stop
          </button>
        )}
      </div>

      <h1 className="build-headline" key={progress.headline}>
        {progress.headline}
      </h1>

      {progress.helperStep && (
        <p className="build-helper-note" title={progress.helperStep}>
          <span>Helper:</span> {progress.helperStep}
        </p>
      )}

      <div
        className="build-progress-track"
        role="progressbar"
        aria-label="Build progress"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
      >
        <div className="build-progress-fill" style={{ width: `${pct}%` }} />
      </div>

      <ul className="build-steps" aria-label="Build steps">
        {progress.steps.map((step) => (
          <StepRow key={step.id} step={step} />
        ))}
      </ul>

      <div className="build-log-action">
        <button type="button" className="link-action" onClick={onShowWorkLog}>
          Show work log
        </button>
      </div>
    </div>
  )
}

export function BuildBackgroundNote() {
  return (
    <p className="build-background-note">
      You can open another design.
      <br />
      This one keeps building.
    </p>
  )
}

type ControllerInput = {
  projectId: string
  running: boolean
  stopped: boolean
  items: ChatItem[]
  files: ProjectFile[]
  model?: ProjectFile
}

type Tracker = {
  projectId: string
  wasRunning: boolean
  mode: BuildAnimationMode
  rebuild: boolean
  initialModelModifiedMs?: number
  lastModelKey: string | null
  revision: number
}

const modelKeyOf = (model?: ProjectFile) => (model ? `${model.rel}:${model.modifiedMs}` : null)

/**
 * Tracks a project's live build lifecycle across building -> settling -> idle (or frozen on stop/failure),
 * detects rebuilds vs first-time builds, and detects mid-build model file updates so the animation restarts smoothly.
 */
export function useBuildStageController({ projectId, running, stopped, items, files, model }: ControllerInput) {
  const reducedMotion = useReducedMotion()
  const key = modelKeyOf(model)
  const endedAbruptly = stopped || hasStoppedOrFailedTurn(items)

  const trackerRef = useRef<Tracker>({
    projectId,
    wasRunning: running,
    mode: running ? 'building' : 'idle',
    rebuild: running && key !== null,
    initialModelModifiedMs: running ? model?.modifiedMs : undefined,
    lastModelKey: key,
    revision: 0,
  })

  const [, bump] = useState(0)
  const tr = trackerRef.current

  if (tr.projectId !== projectId) {
    tr.projectId = projectId
    tr.wasRunning = running
    tr.mode = running ? 'building' : 'idle'
    tr.rebuild = running && key !== null
    tr.initialModelModifiedMs = running ? model?.modifiedMs : undefined
    tr.lastModelKey = key
    tr.revision = 0
  } else if (running && !tr.wasRunning) {
    // New build started on this project: rebuild if a model already existed on screen.
    tr.wasRunning = true
    tr.mode = 'building'
    tr.rebuild = key !== null
    tr.initialModelModifiedMs = model?.modifiedMs
    tr.lastModelKey = key
    tr.revision = 0
  } else if (!running && tr.wasRunning) {
    // Build just ended: freeze in place if stopped/failed, otherwise settle smoothly into finished screen.
    tr.wasRunning = false
    tr.mode = endedAbruptly ? 'frozen' : 'settling'
    tr.lastModelKey = key
  } else if (running) {
    // Mid-build model update: restart construction reveal smoothly when the model file changes.
    if (key !== tr.lastModelKey) {
      if (tr.lastModelKey !== null && key !== null) {
        tr.revision += 1
        tr.rebuild = false
      }
      tr.lastModelKey = key
    }
  } else {
    tr.lastModelKey = key
  }

  const progress = useMemo(
    () =>
      deriveBuildProgress(items, files, {
        running,
        hadModelBeforeTurn: tr.rebuild,
        initialModelModifiedMs: tr.initialModelModifiedMs,
      }),
    [items, files, running, tr.rebuild, tr.initialModelModifiedMs],
  )

  const onSettled = useCallback(() => {
    if (trackerRef.current.mode === 'settling') {
      trackerRef.current.mode = 'idle'
      bump((n) => n + 1)
    }
  }, [])

  const animation: BuildAnimationState = useMemo(
    () => ({
      mode: tr.mode,
      stage: progress.stage.kind,
      rebuild: tr.rebuild,
      revision: tr.revision,
      reducedMotion,
      onSettled,
    }),
    [tr.mode, progress.stage.kind, tr.rebuild, tr.revision, reducedMotion, onSettled],
  )

  return { progress, animation }
}
