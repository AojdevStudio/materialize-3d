import { useEffect, useState } from 'react'
import { fileKind, isAgentFile, isPrintFile } from '../../sidecar/src/fileKinds'
import type { ProjectFile } from './api'
import { fileName } from './files'
import type { ChatItem, HandoffItem, ToolItem } from './transcript'

/**
 * The six real stages of a build, modeled as one discriminated union.
 * Progress moves monotonically forward across this union and never claims a time left.
 */
export type BuildStage =
  | { kind: 'getting-started' }
  | { kind: 'outline' }
  | { kind: 'shaping' }
  | { kind: 'checking' }
  | { kind: 'writing-guide' }
  | { kind: 'print-file' }

export type BuildStageKind = BuildStage['kind']

export type BuildStepState = 'done' | 'now' | 'todo'

export type BuildCheckStep = {
  id: Milestone
  label: string
  state: BuildStepState
}

export type BuildProgress = {
  stage: BuildStage
  headline: string
  /** Monotonic progress fraction in (0, 1], stepping only on real stage advances. */
  progress: number
  steps: BuildCheckStep[]
  /** Helper's last reported step, shown only while a helper handoff is actively running. */
  helperStep?: string
  /** True when the active tool/handoff is unrecognized work and uses an honest general headline. */
  unknownWork: boolean
}

type Milestone = 'sizes' | 'outline' | 'shaping' | 'checking' | 'writing-guide' | 'print-file'

const STAGE_RANK: Record<BuildStageKind, number> = {
  'getting-started': 0,
  outline: 1,
  shaping: 2,
  checking: 3,
  'writing-guide': 4,
  'print-file': 5,
}

const STAGE_PROGRESS: Record<BuildStageKind, number> = {
  'getting-started': 0.08,
  outline: 0.24,
  shaping: 0.52,
  checking: 0.74,
  'writing-guide': 0.88,
  'print-file': 0.95,
}

export const STAGE_HEADLINE: Record<BuildStageKind, string> = {
  'getting-started': 'Getting started',
  outline: 'Drawing the outline',
  shaping: 'Shaping the part',
  checking: 'Checking the sizes',
  'writing-guide': 'Writing your guide',
  'print-file': 'Making the print file',
}

export const UNKNOWN_WORK_HEADLINE = 'Working on your design'

const STEP_COPY: Record<Milestone, { pending: string; done: string }> = {
  sizes: { pending: 'Set the sizes', done: 'Set the sizes' },
  outline: { pending: 'Draw the outline', done: 'Drew the outline' },
  shaping: { pending: 'Shape the part', done: 'Shaped the part' },
  checking: { pending: 'Check it is solid and fits', done: 'Checked it is solid and fits' },
  'writing-guide': { pending: 'Write your guide', done: 'Wrote your guide' },
  'print-file': { pending: 'Make the print file', done: 'Made the print file' },
}

const CHECK_OK = /check ok:\s*\d+\s+parts?/i
const BLENDER_OUTLINE_TOOLS = new Set(['object', 'mesh_edit'])
const BLENDER_SHAPING_TOOLS = new Set(['rebuild', 'modifier', 'exec', 'batch', 'file'])
const BLENDER_CHECKING_TOOLS = new Set(['measure', 'look'])

type Classified = { stage: BuildStageKind; milestone: Milestone | null }

function classifyTool(step: ToolItem): Classified | null {
  const summary = step.summary.trim().toLowerCase()
  const base = fileName(summary)

  if (step.action === 'slice') {
    return { stage: 'print-file', milestone: 'print-file' }
  }

  if (step.action === 'write') {
    if (base === 'params.json' || base === 'sizes.json') {
      return { stage: 'outline', milestone: 'sizes' }
    }
    if (base.startsWith('guide') || base.startsWith('drawing') || base === 'guide.py' || base === 'drawing.py') {
      return { stage: 'writing-guide', milestone: 'writing-guide' }
    }
    if (base.endsWith('.3mf')) {
      return { stage: 'print-file', milestone: 'print-file' }
    }
    if (base.endsWith('.stl') || base.endsWith('.glb') || base.endsWith('.gltf')) {
      return { stage: 'shaping', milestone: 'shaping' }
    }
    if (summary.startsWith('build/') || base.endsWith('.py') || base.endsWith('.scad')) {
      return { stage: 'outline', milestone: 'outline' }
    }
    return null
  }

  if (step.action === 'run') {
    if (summary.includes('guide.py') || summary.includes('drawing.py')) {
      return { stage: 'writing-guide', milestone: 'writing-guide' }
    }
    if (
      (summary.includes('check') || summary.includes('verify') || summary.includes('inspect')) &&
      !summary.includes('model.py') &&
      !summary.includes('scene.py')
    ) {
      return { stage: 'checking', milestone: 'checking' }
    }
    if (
      summary.includes('python') ||
      summary.includes('.py') ||
      summary.includes('build/') ||
      summary.includes('manifold') ||
      summary.includes('model') ||
      summary.includes('scene')
    ) {
      return { stage: 'shaping', milestone: 'shaping' }
    }
    return null
  }

  if (step.action === 'read') {
    if (base.includes('preview') || summary.includes('build/preview')) {
      return { stage: 'checking', milestone: 'checking' }
    }
    if (summary.startsWith('refs/') || base === 'params.json' || base === 'sizes.json' || base.endsWith('.md')) {
      return { stage: 'getting-started', milestone: null }
    }
    return null
  }

  if (step.action === 'other') {
    const name = step.label.trim().toLowerCase()
    if (BLENDER_CHECKING_TOOLS.has(name)) return { stage: 'checking', milestone: 'checking' }
    if (BLENDER_OUTLINE_TOOLS.has(name)) return { stage: 'outline', milestone: 'outline' }
    if (BLENDER_SHAPING_TOOLS.has(name)) return { stage: 'shaping', milestone: 'shaping' }
    return null
  }

  return null
}

function classifyHandoff(handoff: HandoffItem): Classified | null {
  const doing = (handoff.progress?.doing ?? '').trim().toLowerCase()
  const task = handoff.task.trim().toLowerCase()

  if (doing) {
    if (doing.includes('guide') || doing.includes('drawing')) return { stage: 'writing-guide', milestone: 'writing-guide' }
    if (doing.includes('slic') || doing.includes('.3mf')) return { stage: 'print-file', milestone: 'print-file' }
    if (doing.includes('preview') || doing.includes('measure') || doing.includes('check') || doing.includes('look')) {
      return { stage: 'checking', milestone: 'checking' }
    }
    if (doing.startsWith('running') && (doing.includes('.py') || doing.includes('uv '))) {
      return { stage: 'shaping', milestone: 'shaping' }
    }
    if ((doing.startsWith('writing') || doing.startsWith('editing')) && (doing.includes('params.json') || doing.includes('sizes.json'))) {
      return { stage: 'outline', milestone: 'sizes' }
    }
    if ((doing.startsWith('writing') || doing.startsWith('editing')) && doing.includes('.py')) {
      return { stage: 'outline', milestone: 'outline' }
    }
  }

  if (task.includes('guide') || task.includes('drawing')) return { stage: 'writing-guide', milestone: 'writing-guide' }
  if (task.includes('slice') || task.includes('3mf') || task.includes('print file')) return { stage: 'print-file', milestone: 'print-file' }
  if (
    task.includes('check') ||
    task.includes('fit') ||
    task.includes('hole') ||
    task.includes('verify') ||
    task.includes('measure') ||
    task.includes('review') ||
    task.includes('inspect')
  ) {
    return { stage: 'checking', milestone: 'checking' }
  }
  return null
}

function maxStage(a: BuildStageKind, b: BuildStageKind): BuildStageKind {
  return STAGE_RANK[b] > STAGE_RANK[a] ? b : a
}

/** Slices the chat items to the active (latest) turn after the most recent user message. */
function currentTurnItems(items: ChatItem[]): ChatItem[] {
  let start = 0
  for (let i = items.length - 1; i >= 0; i--) {
    if (items[i].kind === 'user') {
      start = i + 1
      break
    }
  }
  return items.slice(start)
}

export type DeriveOptions = {
  /** Whether the build turn is still running. */
  running?: boolean
  /** Whether a model file already existed before this build turn started. */
  hadModelBeforeTurn?: boolean
  /** Model modified timestamp before this build turn started, to detect newly written meshes. */
  initialModelModifiedMs?: number
}

/**
 * Derives the current build stage, monotonic progress fraction, plain headline, and real checklist steps
 * from the agent's real transcript items and project files.
 */
export function deriveBuildProgress(
  items: ChatItem[],
  files: ProjectFile[] = [],
  options: DeriveOptions = {},
): BuildProgress {
  const running = options.running ?? true
  const turn = currentTurnItems(items)

  let highest: BuildStageKind = 'getting-started'
  // The headline says what happens now: the step that runs, or else the last one. The bar keeps the furthest stage.
  let latest: BuildStageKind = 'getting-started'
  let runningStage: BuildStageKind | undefined
  const follow = (stage: BuildStageKind, isRunning: boolean) => {
    highest = maxStage(highest, stage)
    // Reading a file again, as the sizes, is part of the work around it.
    if (stage === 'getting-started') return
    latest = stage
    if (isRunning) runningStage = stage
  }
  const seen = new Set<Milestone>()
  const done = new Set<Milestone>()
  const active = new Set<Milestone>()

  let activeUnknown = false
  let activeKnownRunning = false
  let helperStep: string | undefined
  let checkPassedInRun = false

  // Deduplicate repeated deliveries of the exact same call, while preserving reused provider IDs for distinct calls.
  const latestSteps: (ToolItem | HandoffItem)[] = []
  const byKey = new Map<string, number>()
  for (const item of turn) {
    if (item.kind === 'trace') {
      for (const line of item.lines) {
        if (line.kind !== 'tool') continue
        const key = `t:${line.id}:${line.action}:${line.label}:${line.summary}`
        const existing = byKey.get(key)
        if (existing !== undefined) latestSteps[existing] = line
        else {
          byKey.set(key, latestSteps.length)
          latestSteps.push(line)
        }
      }
    } else if (item.kind === 'handoff') {
      const key = `h:${item.id}:${item.task}`
      const existing = byKey.get(key)
      if (existing !== undefined) latestSteps[existing] = item
      else {
        byKey.set(key, latestSteps.length)
        latestSteps.push(item)
      }
    }
  }

  for (const entry of latestSteps) {
    if (entry.kind === 'handoff') {
      if (entry.state === 'running' && entry.progress?.doing) {
        helperStep = entry.progress.doing
      }
      const classified = classifyHandoff(entry)
      if (classified) {
        follow(classified.stage, entry.state === 'running')
        if (classified.milestone) {
          seen.add(classified.milestone)
          if (entry.state === 'done') done.add(classified.milestone)
          else if (entry.state === 'running') active.add(classified.milestone)
        }
        if (entry.state === 'running') activeKnownRunning = true
      } else if (entry.state === 'running') {
        activeUnknown = true
      }
      continue
    }

    const classified = classifyTool(entry)
    if (classified) {
      follow(classified.stage, entry.state === 'running')
      if (classified.milestone) {
        seen.add(classified.milestone)
        if (entry.state === 'done') {
          done.add(classified.milestone)
        } else if (entry.state === 'running') {
          active.add(classified.milestone)
        }
      }
      // `m3d.py` runs `check()` inside `build/model.py`; a completed run printing `check ok:` is real check proof.
      if (entry.action === 'run' && entry.state === 'done' && entry.result && CHECK_OK.test(entry.result)) {
        checkPassedInRun = true
        follow('checking', false)
        seen.add('checking')
      }
      if (entry.state === 'running') activeKnownRunning = true
    } else if (entry.state === 'running') {
      activeUnknown = true
    }
  }

  // If `check ok:` printed and no preview/check step is still running (or we moved past checking), mark checking done.
  if (checkPassedInRun && !active.has('checking') && (STAGE_RANK[highest] > STAGE_RANK.checking || !running)) {
    done.add('checking')
  }

  // A freshly written model file during this build is real evidence of shaping once outline authoring is not actively running.
  const newestModel = files
    .filter((f) => isAgentFile(f.rel) && fileKind(f.rel) === 'model' && !isPrintFile(f.rel))
    .sort((a, b) => b.modifiedMs - a.modifiedMs)[0]
  const modelWrittenThisTurn =
    newestModel !== undefined &&
    (!options.hadModelBeforeTurn ||
      (options.initialModelModifiedMs !== undefined && newestModel.modifiedMs > options.initialModelModifiedMs))
  if (modelWrittenThisTurn && !active.has('outline') && !active.has('sizes')) {
    highest = maxStage(highest, 'shaping')
    latest = maxStage(latest, 'shaping')
    seen.add('shaping')
  }

  const unknownWork = activeUnknown && !activeKnownRunning
  const stage: BuildStage = { kind: highest }
  const headline = unknownWork ? UNKNOWN_WORK_HEADLINE : STAGE_HEADLINE[runningStage ?? latest]
  const lastState = latestSteps[latestSteps.length - 1]?.state
  const progress = !running && lastState !== 'stopped' && lastState !== 'failed' ? 1 : STAGE_PROGRESS[highest]

  // Build the visible checklist honestly from what this turn is doing.
  const hasCoreWork =
    seen.has('sizes') ||
    seen.has('outline') ||
    seen.has('shaping') ||
    seen.has('checking') ||
    (!seen.has('writing-guide') && !seen.has('print-file'))

  const visible: Milestone[] = []
  if (hasCoreWork) {
    visible.push('sizes', 'outline', 'shaping', 'checking')
  }
  if (seen.has('writing-guide')) visible.push('writing-guide')
  if (seen.has('print-file')) visible.push('print-file')

  const stageToMilestone: Partial<Record<BuildStageKind, Milestone>> = {
    outline: done.has('sizes') ? 'outline' : 'sizes',
    shaping: 'shaping',
    checking: 'checking',
    'writing-guide': 'writing-guide',
    'print-file': 'print-file',
  }
  const activeFallback = running && !unknownWork ? stageToMilestone[highest] : undefined

  const steps: BuildCheckStep[] = visible.map((id) => {
    let state: BuildStepState = 'todo'
    if (done.has(id)) state = 'done'
    else if (active.has(id) || (active.size === 0 && id === activeFallback)) state = 'now'
    return {
      id,
      label: state === 'done' ? STEP_COPY[id].done : STEP_COPY[id].pending,
      state,
    }
  })

  return {
    stage,
    headline,
    progress,
    steps,
    helperStep,
    unknownWork,
  }
}

/** Formats elapsed build duration without claiming time left: "12 s", "1 min 13 s", or "1 h 2 min". */
export function formatBuildElapsed(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000))
  if (totalSeconds < 60) return `${totalSeconds} s`
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  if (hours > 0) return `${hours} h ${minutes} min`
  return `${minutes} min ${seconds} s`
}

/** Reactive matchMedia hook for prefers-reduced-motion: reduce. */
export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
      : false,
  )
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const query = window.matchMedia('(prefers-reduced-motion: reduce)')
    const onChange = () => setReduced(query.matches)
    onChange()
    query.addEventListener('change', onChange)
    return () => query.removeEventListener('change', onChange)
  }, [])
  return reduced
}

/**
 * Elapsed milliseconds since `startedMs`, updating once per second only while the document is visible.
 * Clears its timer immediately when hidden so hidden windows do zero work.
 */
export function useVisibleElapsed(startedMs: number | undefined): number | undefined {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (startedMs === undefined) return
    let timer: number | undefined
    const stop = () => {
      if (timer !== undefined) {
        window.clearInterval(timer)
        timer = undefined
      }
    }
    const start = () => {
      stop()
      setNow(Date.now())
      if (!document.hidden) {
        timer = window.setInterval(() => setNow(Date.now()), 1000)
      }
    }
    start()
    const onVisibility = () => {
      if (document.hidden) stop()
      else start()
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      stop()
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [startedMs])
  return startedMs === undefined ? undefined : Math.max(0, now - startedMs)
}
