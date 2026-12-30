import { useEffect, useState } from 'react'
import { useModelName } from './ModelName'
import type { ModelChoice } from '../../sidecar/src/protocol'
import Markdown from './Markdown'
import { Icon, Mark, WorkingRing } from './marks'
import type { Action, HandoffItem, ToolItem, TraceItem } from './transcript'
import circleX from '../assets/icons/circle-x.svg?raw'
import filePen from '../assets/icons/file-pen-line.svg?raw'
import fileText from '../assets/icons/file-text.svg?raw'
import layers from '../assets/icons/layers.svg?raw'
import messageSquare from '../assets/icons/message-square.svg?raw'
import terminal from '../assets/icons/terminal.svg?raw'

const ICONS: Record<Action, string> = { read: fileText, write: filePen, run: terminal, slice: layers, helper: messageSquare, other: '' }

/**
 * The mark of a trace that ended: a plain circle, as the sidebar marks a draft, since the entries cannot say it succeeded.
 * It has the size and weight of the Lucide circle that marks a stopped trace.
 */
const Ended = () => (
  <svg className="trace-icon" viewBox="0 0 24 24" aria-hidden="true">
    <circle cx={12} cy={12} r={10} fill="none" stroke="currentColor" strokeWidth={1.75} />
  </svg>
)

/** Time as a clock shows it: 0:39, 14:05, or 1:02:05. */
export function clock(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor(seconds / 60) % 60
  const ss = String(seconds % 60).padStart(2, '0')
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${ss}` : `${minutes}:${ss}`
}

function took(ms: number): string {
  if (ms < 1000) return '<1s'
  return ms < 60_000 ? `${Math.floor(ms / 1000)}s` : clock(ms)
}

/**
 * The time since `startedMs` after `before`, read again each second. It keeps the clock to itself, so a tick redraws
 * this text and not the lines around it. Nothing without a start.
 */
function Since({ startedMs, before }: { startedMs: number | undefined; before: string }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (startedMs === undefined) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [startedMs])
  return startedMs === undefined ? null : `${before}${clock(now - startedMs)}`
}

/** The ring and how long the turn has worked, as a running turn's head says it. */
const Busy = ({ startedMs }: { startedMs: number | undefined }) => (
  <>
    <WorkingRing className="trace-icon trace-ring" />
    <span>
      Working<Since startedMs={startedMs} before=" for " />
    </span>
  </>
)

/** The line a running turn shows before its first step. */
export function Working({ startedMs }: { startedMs: number | undefined }) {
  return (
    <p className="trace-head" data-testid="working">
      <Busy startedMs={startedMs} />
    </p>
  )
}

/** A step's action in the past tense once it ended, and in the present while it runs or when it stopped part way. */
const actionOf = (step: ToolItem) => (step.state === 'done' || step.state === 'failed' ? step.label : step.doing)

/** Says a step that ended badly failed or stopped. Nothing for one that runs or is done. */
function Flag({ step }: { step: Pick<ToolItem, 'state'> }) {
  return step.state === 'failed' || step.state === 'stopped' ? <span className={`step-flag flag-${step.state}`}>{step.state}</span> : null
}

function StepLine({ step }: { step: ToolItem }) {
  return (
    <li className={`trace-step step-${step.state}`}>
      <details>
        <summary>
          <Icon className="trace-icon" svg={ICONS[step.action]} />
          <span className="step-action">{actionOf(step)}</span>
          {step.summary !== '' && <span className="step-target">{step.summary}</span>}
          {step.durationMs !== undefined && <span className="step-time">{took(step.durationMs)}</span>}
          <Flag step={step} />
        </summary>
        <pre>{step.detail}</pre>
        {step.result !== undefined && <pre className="step-result">{step.result.slice(0, 4000)}</pre>}
      </details>
    </li>
  )
}

/**
 * A turn's steps, open at first. Its head folds them to one summary line and opens them again. While the turn runs the
 * head shows how long it has worked, counted from `startedMs`. Once it ended, the head says only what the steps hold:
 * it worked, or it stopped part way through a step. The entries cannot tell a finished turn from one that failed or
 * waits, so the head never says done.
 */
export default function Trace({ trace, startedMs, onError }: { trace: TraceItem; startedMs: number | undefined; onError: (message: string) => void }) {
  const [open, setOpen] = useState(true)
  const { running } = trace
  const steps = trace.lines.filter((line) => line.kind === 'tool')
  const count = `${steps.length} ${steps.length === 1 ? 'step' : 'steps'}`
  const stopped = steps.some((step) => step.state === 'stopped')
  // Folded while it runs, a step that still runs stands for the rest, or else the latest. A trace starts with its first
  // step, so it always has one.
  const shown = [...steps].reverse().find((step) => step.state === 'running') ?? steps[steps.length - 1]

  const head = !running ? (
    <>
      {stopped ? <Icon className="trace-icon" svg={circleX} /> : <Ended />}
      <span>{stopped ? 'Stopped' : 'Worked'}</span>
      <span className="trace-count">{count}</span>
    </>
  ) : open ? (
    <>
      <Busy startedMs={startedMs} />
      <span className="trace-count">{count}</span>
    </>
  ) : (
    <>
      <Icon className="trace-icon" svg={ICONS[shown.action]} />
      <span>{actionOf(shown)}</span>
      <Flag step={shown} />
      <span className="trace-count">
        {count}
        <Since startedMs={startedMs} before=", " />
      </span>
    </>
  )

  return (
    <div className={`trace${running ? ' trace-running' : ''}`} data-testid="trace">
      <button
        type="button"
        className="trace-head"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        data-testid={running ? 'working' : undefined}
      >
        {head}
        <svg className="trace-chevron" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && (
        <ul className="trace-lines">
          {trace.lines.map((line, i) =>
            line.kind === 'tool' ? (
              <StepLine key={line.id} step={line} />
            ) : (
              <li key={i} className="trace-note">
                <Markdown text={line.text} onError={onError} />
              </li>
            ),
          )}
        </ul>
      )}
    </div>
  )
}

/** A role's word, then its model's mark and name, so the same model in both roles still reads apart. */
const Role = ({ word, model }: { word: string; model: ModelChoice }) => {
  const modelName = useModelName()
  return (
    <>
      <span className="handoff-role">{word}</span>
      <Mark modelId={model.modelId} />
      <b>{modelName(model)}</b>
    </>
  )
}

/**
 * A task the lead handed its helper: one line like a trace head, which names both models and how long the helper has
 * worked or took, then under a left rule the task, the helper's newest step while it runs, and its result or why it
 * failed. It stays open, so it shows with the traces around it folded.
 */
export function Handoff({ handoff }: { handoff: HandoffItem }) {
  const { lead, helper, task, state, startedMs, durationMs, result, progress } = handoff
  const icon =
    state === 'running' ? <WorkingRing className="trace-icon trace-ring" /> : state === 'done' ? <Ended /> : <Icon className="trace-icon" svg={circleX} />
  const steps = progress === undefined ? '' : `${progress.steps} ${progress.steps === 1 ? 'step' : 'steps'}`
  return (
    <div className={`handoff${state === 'running' ? ' trace-running' : ''}`} data-testid="handoff" data-state={state}>
      <p className="trace-head">
        {icon}
        <span className="handoff-who">
          <Role word="Lead" model={lead} />
          <span className="handoff-role">asked</span>
          <Role word="helper" model={helper} />
        </span>
        <span className="trace-count">{state === 'running' ? <Since startedMs={startedMs} before="" /> : durationMs !== undefined && clock(durationMs)}</span>
      </p>
      <div className="handoff-body">
        <p>
          <span className="handoff-label">Task</span>
          {task}
        </p>
        {state === 'running' && progress !== undefined && (
          <p className="handoff-status">
            <WorkingRing className="trace-icon trace-ring" />
            <span className="step-target">{progress.doing === '' ? 'Starting' : progress.doing}</span>
            <span className="trace-count">{steps}</span>
          </p>
        )}
        {state !== 'running' && result !== undefined && (
          <p className="handoff-result">
            {state === 'done' ? <span className="handoff-label">Result</span> : <Flag step={handoff} />}
            {result}
          </p>
        )}
      </div>
    </div>
  )
}
