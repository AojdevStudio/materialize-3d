import { useEffect, useMemo, useRef, useState } from 'react'
import { isPart } from '../../sidecar/src/fileKinds'
import type { AppliedSizes, Size, Sizes, StaleOutput } from '../../sidecar/src/protocol'
import { sidecar, type ProjectFile } from './api'

export const PAUSE_DEBOUNCE_MS = 350

export const ADD_SIZES_PROMPT =
  'Add adjustable sizes (sizes.json) to this design so I can change key measurements locally without AI.'

/** Why a change was dropped when a message, as one from a phone, went out before it was built. */
const OVERTAKEN = 'A message went out before this change was built, so the part kept its size. Change it again.'

export type SizesAvailability =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; sizes: Size[] }
  | { status: 'unavailable'; reason: string }

export type SizePanelMode =
  | { kind: 'closed' }
  | { kind: 'single'; id: string }
  | { kind: 'all' }

export type SizeSessionState = {
  project: string | null
  availability: SizesAvailability
  panel: SizePanelMode
  /** Values when the panel opened, used by Reset and the baseline tick mark. */
  baseline: Record<string, number>
  /** Latest values confirmed on disk by the sidecar. */
  committed: Record<string, number>
  /** Values currently shown in controls and measurement lines. */
  draft: Record<string, number>
  /** Size currently focused, hovered, or open. */
  highlightedId: string | null
  /** True while the pointer drags a slider. */
  dragging: boolean
  /** True while a pause-debounce timer waits to apply unbuilt edits. */
  pendingDebounce: boolean
  /** True while `sizes.apply` runs on the sidecar. */
  rebuilding: boolean
  /** Formatted check lines from the newest successful rebuild in this session. */
  checks: string[] | null
  /** The person changed a size since their last message, so the chat's words describe the part as it was. */
  resized: boolean
  /** Outputs marked out of date by the newest successful rebuild. */
  stale: StaleOutput[]
  /** Plain error or refusal from the newest failed rebuild. */
  failure: string | null
  /** Plain note when underlying files changed externally while the panel was open. */
  externalNotice: string | null
}

export type SizeContextInput = {
  project: string | null
  hasModel: boolean
  running: boolean
  engineDown: boolean
  engineReadyTick: number
  tab: string
  filesFingerprint: string
}

export type SizeSessionDeps = {
  getSizes: (project: string) => Promise<Sizes | null>
  applySizes: (project: string, values: Record<string, number>) => Promise<AppliedSizes | null>
  onRefreshFiles: () => void
  onBackgroundRebuilt?: () => void
  /** The part was rebuilt to a size the person chose. */
  onResized?: () => void
  debounceMs?: number
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>
  clearTimer?: (id: ReturnType<typeof setTimeout>) => void
}

export function decimalsOf(step: number): number {
  if (!Number.isFinite(step) || step <= 0) return 0
  const text = step.toString().toLowerCase()
  if (text.includes('e-')) {
    const [base, exp] = text.split('e-')
    const frac = base.split('.')[1]?.length ?? 0
    return Math.min(6, frac + Number(exp))
  }
  return Math.min(6, text.split('.')[1]?.length ?? 0)
}

export function roundToStep(value: number, step: number): number {
  const places = decimalsOf(step)
  return Number(value.toFixed(places))
}

export function formatMm(value: number): string {
  if (!Number.isFinite(value)) return '0'
  const rounded = Number(value.toFixed(3))
  return String(rounded)
}

export function fitsSize({ min, max, step }: Pick<Size, 'min' | 'max' | 'step'>, value: number): boolean {
  if (!Number.isFinite(value) || value < min || value > max || step <= 0) return false
  const steps = (value - min) / step
  return Number.isSafeInteger(Math.round(steps)) && Math.abs(steps - Math.round(steps)) <= 1e-8
}

/** Moves one valid step up or down inside `[min, max]`, even if the starting value was off-step. */
export function stepSize(size: Pick<Size, 'min' | 'max' | 'step'>, current: number, delta: -1 | 1): number {
  const { min, max, step } = size
  const rawSteps = (current - min) / step
  let nextSteps: number
  if (Math.abs(rawSteps - Math.round(rawSteps)) <= 1e-8) {
    nextSteps = Math.round(rawSteps) + delta
  } else {
    nextSteps = delta > 0 ? Math.ceil(rawSteps) : Math.floor(rawSteps)
  }
  const maxSteps = Math.round((max - min) / step)
  const clampedSteps = Math.max(0, Math.min(maxSteps, nextSteps))
  return roundToStep(min + clampedSteps * step, step)
}

export function parseTypedSize(
  size: Pick<Size, 'label' | 'min' | 'max' | 'step'>,
  raw: string,
): { ok: true; value: number } | { ok: false; reason: string } {
  // A comma is the decimal mark in many places. Three digits after it could also mean thousands, so that is refused.
  const cleaned = raw.trim().replace(/\s*mm$/i, '').trim().replace(/^([+-]?\d*),(\d{1,2}|\d{4,})$/, '$1.$2')
  if (!/^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(cleaned)) {
    return {
      ok: false,
      reason: `Enter a number between ${formatMm(size.min)} and ${formatMm(size.max)} mm.`,
    }
  }
  const value = Number(cleaned)
  if (!Number.isFinite(value) || value < size.min || value > size.max) {
    return {
      ok: false,
      reason: `Choose ${size.label} between ${formatMm(size.min)} and ${formatMm(size.max)} mm.`,
    }
  }
  if (!fitsSize(size, value)) {
    return {
      ok: false,
      reason: `Use steps of ${formatMm(size.step)} mm (between ${formatMm(size.min)} and ${formatMm(size.max)} mm).`,
    }
  }
  return { ok: true, value: roundToStep(value, size.step) }
}

const CHECK_OK = /^check ok:\s*(\d+)\s+parts?,\s*no unplanned overlap/i
const PART_ROW = /^(\S+)\s+WT\s+(yes|NO)\s+NM\s+(\S+)\s+genus\s+\d+\s+size\s+([0-9.]+)\s+x\s+([0-9.]+)\s+x\s+([0-9.]+)/

/** Formats raw `m3d.py` check lines returned by `sizes.apply` into plain check bullets. Never invents checks. */
export function formatRebuildChecks(lines: string[]): string[] {
  if (lines.length === 0) return []
  const parts: { wt: boolean; nmOk: boolean; size: [number, number, number] }[] = []
  let okCount = 0
  const fits: string[] = []
  const other: string[] = []

  for (const raw of lines) {
    const line = raw.trim()
    if (!line) continue
    const partMatch = line.match(PART_ROW)
    if (partMatch) {
      parts.push({
        wt: partMatch[2] === 'yes',
        nmOk: partMatch[3] === 'ok',
        size: [Number(partMatch[4]), Number(partMatch[5]), Number(partMatch[6])],
      })
      continue
    }
    const okMatch = line.match(CHECK_OK)
    if (okMatch) {
      okCount = Number(okMatch[1])
      continue
    }
    if (/^fit\s+/i.test(line)) {
      const body = line.replace(/^fit\s+/i, '').trim()
      if (body) fits.push(body[0].toUpperCase() + body.slice(1))
      continue
    }
    other.push(line)
  }

  const out: string[] = []
  const allClosed = parts.length > 0 && parts.every((p) => p.wt && p.nmOk)
  if (allClosed) {
    out.push(parts.length === 1 ? 'One solid, closed part' : `${parts.length} solid, closed parts`)
  } else if (okCount === 1) {
    out.push('One solid, closed part')
  } else if (okCount > 1) {
    out.push(`${okCount} solid, closed parts`)
  }

  if (okCount > 1 || parts.length > 1) {
    out.push('No unplanned overlap between parts')
  } else if (parts.length === 1) {
    const fmt = (n: number) => (Math.abs(n - Math.round(n)) < 0.05 ? String(Math.round(n)) : n.toFixed(1))
    const [x, y, z] = parts[0].size.map(fmt)
    out.push(`Checked size ${x} × ${y} × ${z} mm`)
  }

  return [...out, ...fits, ...other]
}

const STALE_NAMES: Record<StaleOutput, string> = {
  print: 'print file',
  guide: 'guide',
  drawing: 'drawing',
}

export function describeStale(stale: StaleOutput[]): string {
  if (stale.length === 0) return ''
  const labels = stale.map((kind) => STALE_NAMES[kind])
  if (labels.length === 1) return `The ${labels[0]} is now out of date.`
  if (labels.length === 2) return `The ${labels[0]} and ${labels[1]} are now out of date.`
  return `The ${labels.slice(0, -1).join(', ')}, and ${labels[labels.length - 1]} are now out of date.`
}

export function changedEntries(
  sizes: Size[],
  baseline: Record<string, number>,
  current: Record<string, number>,
): { id: string; label: string; from: number; to: number }[] {
  const out: { id: string; label: string; from: number; to: number }[] = []
  for (const size of sizes) {
    const from = baseline[size.id] ?? size.value
    const to = current[size.id] ?? size.value
    if (Math.abs(to - from) > 1e-8) out.push({ id: size.id, label: size.label, from, to })
  }
  return out
}

export function unbuiltChanges(
  sizes: Size[],
  committed: Record<string, number>,
  draft: Record<string, number>,
): Record<string, number> {
  const diff: Record<string, number> = {}
  for (const size of sizes) {
    const next = draft[size.id]
    const prev = committed[size.id] ?? size.value
    if (next !== undefined && Math.abs(next - prev) > 1e-8 && fitsSize(size, next)) {
      diff[size.id] = next
    }
  }
  return diff
}

/** Fingerprint of files that affect adjustable sizes or the displayed model. */
export function sizeFilesFingerprint(files: ProjectFile[]): string {
  return files
    .filter((f) => {
      const lower = f.rel.toLowerCase()
      return lower === 'params.json' || lower === 'sizes.json' || lower === 'build/model.py' || isPart(f.rel)
    })
    .map((f) => `${f.rel}:${f.modifiedMs}:${f.size}`)
    .sort()
    .join('|')
}

function valuesOf(sizes: Size[]): Record<string, number> {
  const map: Record<string, number> = {}
  for (const size of sizes) map[size.id] = size.value
  return map
}

function emptyState(project: string | null): SizeSessionState {
  return {
    project,
    availability: { status: 'idle' },
    panel: { kind: 'closed' },
    baseline: {},
    committed: {},
    draft: {},
    highlightedId: null,
    dragging: false,
    pendingDebounce: false,
    rebuilding: false,
    checks: null,
    resized: false,
    stale: [],
    failure: null,
    externalNotice: null,
  }
}

function errorText(err: unknown): string {
  if (err instanceof Error && err.message.trim()) return err.message.trim()
  const str = String(err ?? '').trim()
  return str || 'Could not rebuild this design. The original files are unchanged.'
}

function isSizesResponse(value: unknown): value is Sizes {
  return typeof value === 'object' && value !== null && Array.isArray((value as Sizes).sizes)
}

function isAppliedResponse(value: unknown): value is AppliedSizes {
  return typeof value === 'object' && value !== null && typeof (value as AppliedSizes).ok === 'boolean'
}

export function createSizeSession(deps: SizeSessionDeps) {
  const debounceMs = deps.debounceMs ?? PAUSE_DEBOUNCE_MS
  const scheduleTimer = deps.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms))
  const cancelTimer = deps.clearTimer ?? ((id: ReturnType<typeof setTimeout>) => clearTimeout(id))

  let state: SizeSessionState = emptyState(null)
  let context: SizeContextInput = {
    project: null,
    hasModel: false,
    running: false,
    engineDown: false,
    engineReadyTick: 0,
    tab: 'model',
    filesFingerprint: '',
  }
  let generation = 0
  let readToken = 0
  let timer: ReturnType<typeof setTimeout> | null = null
  /** The values the rebuild under way was asked for. */
  let sent: Record<string, number> = {}
  /** A newer change the person made during a rebuild, then left the project. It is built once that rebuild ends. */
  let left: { project: string; values: Record<string, number> } | null = null
  /** Every rebuild the sidecar was asked for and has not answered, for a project the person left too. */
  const jobs = new Set<Promise<unknown>>()
  const rebuild = (project: string, values: Record<string, number>) => {
    const job = deps.applySizes(project, values).finally(() => jobs.delete(job))
    jobs.add(job)
    void job.then((res) => isAppliedResponse(res) && res.ok && deps.onResized?.(), () => {})
    return job
  }
  const listeners = new Set<() => void>()

  const notify = () => {
    for (const listener of listeners) listener()
  }

  const update = (patch: Partial<SizeSessionState>) => {
    state = { ...state, ...patch }
    notify()
  }

  const clearDebounce = () => {
    if (timer !== null) {
      cancelTimer(timer)
      timer = null
    }
    if (state.pendingDebounce) state = { ...state, pendingDebounce: false }
  }

  const loadSizes = (project: string, gen: number, reason: 'open' | 'external' | 'post-refusal' | 'restart') => {
    const token = ++readToken
    if (state.availability.status === 'idle') {
      update({ availability: { status: 'loading' } })
    }
    void deps
      .getSizes(project)
      .then(
        (res) => {
          if (gen !== generation || token !== readToken || state.project !== project) return
          if (!isSizesResponse(res)) {
            update({ availability: { status: 'idle' } })
            return
          }
          if (state.resized !== (res.resized === true)) update({ resized: res.resized === true })
          if (res.sizes.length === 0) {
            clearDebounce()
            update({
              availability: { status: 'unavailable', reason: res.reason ?? 'This design has no adjustable sizes.' },
              panel: { kind: 'closed' },
              highlightedId: null,
              dragging: false,
              pendingDebounce: false,
              committed: {},
              draft: {},
              baseline: {},
              externalNotice: reason === 'external' ? (res.reason ?? 'This design no longer has adjustable sizes.') : null,
            })
            return
          }
          const nextCommitted = valuesOf(res.sizes)
          const wasOpen = state.panel.kind !== 'closed'
          const hadDifferentCommitted =
            state.availability.status === 'ready' &&
            (res.sizes.length !== state.availability.sizes.length ||
              res.sizes.some((s) => state.committed[s.id] !== s.value))

          let nextPanel = state.panel
          if (nextPanel.kind === 'single') {
            const openId = nextPanel.id
            if (!res.sizes.some((s) => s.id === openId)) nextPanel = { kind: 'all' }
          }
          // A change the person is still making stays. Every other size follows the disk.
          const editing = state.dragging || state.pendingDebounce || state.rebuilding
          const edits = editing && state.availability.status === 'ready'
            ? unbuiltChanges(state.availability.sizes, state.committed, state.draft)
            : {}
          const nextDraft = { ...nextCommitted, ...edits }
          const nextBaseline =
            wasOpen && !hadDifferentCommitted
              ? Object.fromEntries(res.sizes.map((s) => [s.id, state.baseline[s.id] ?? s.value]))
              : { ...nextCommitted }

          update({
            availability: { status: 'ready', sizes: res.sizes },
            panel: nextPanel,
            committed: nextCommitted,
            draft: nextDraft,
            baseline: nextBaseline,
            highlightedId:
              state.highlightedId && res.sizes.some((s) => s.id === state.highlightedId) ? state.highlightedId : null,
            externalNotice:
              reason === 'external' && wasOpen && hadDifferentCommitted
                ? 'The design files changed. Showing the latest sizes from disk.'
                : state.externalNotice,
          })
        },
        () => {
          if (gen !== generation || token !== readToken || state.project !== project) return
          if (state.availability.status === 'loading') {
            update({ availability: { status: 'idle' } })
          }
        },
      )
  }

  /** A rebuild ended for a project the person left. They may be back in it, so its files are read again. */
  const rebuiltAway = (project: string) => {
    deps.onBackgroundRebuilt?.()
    if (state.project === project) deps.onRefreshFiles()
  }
  const applyAway = (project: string, values: Record<string, number>) => {
    void rebuild(project, values).then(
      (res) => {
        if (isAppliedResponse(res) && res.ok) rebuiltAway(project)
      },
      () => {},
    )
  }

  /** Closes the panel and builds what the person changed last. A drag still under way was not let go, so it is dropped. */
  const finish = () => {
    update({
      panel: { kind: 'closed' },
      highlightedId: null,
      dragging: false,
      externalNotice: null,
      ...(state.dragging ? { draft: { ...(state.rebuilding ? sent : state.committed) } } : {}),
    })
    flushApply()
    // Nothing is being built, so the part shows what is on disk.
    if (!state.rebuilding) update({ draft: { ...state.committed } })
  }

  const flushApply = () => {
    clearDebounce()
    const project = state.project
    if (!project || state.availability.status !== 'ready') return
    if (context.running || context.engineDown) return
    if (state.rebuilding) return
    const sizes = state.availability.sizes
    const diff = unbuiltChanges(sizes, state.committed, state.draft)
    if (Object.keys(diff).length === 0) return

    const token = generation
    const sentTarget = { ...state.draft }
    sent = sentTarget
    update({ rebuilding: true, pendingDebounce: false, failure: null, externalNotice: null })

    void rebuild(project, diff)
      .then(
        (res) => {
          if (token !== generation || state.project !== project) {
            if (isAppliedResponse(res) && res.ok) rebuiltAway(project)
            if (left?.project === project) {
              const { values } = left
              left = null
              applyAway(project, values)
            }
            return
          }
          if (!isAppliedResponse(res)) {
            update({ rebuilding: false, draft: { ...state.committed }, failure: 'Could not rebuild this design.' })
            return
          }
          if (res.ok) {
            // A read that began before this rebuild ended holds the old sizes.
            readToken += 1
            const nextCommitted = valuesOf(res.sizes)
            const nextDraft: Record<string, number> = {}
            for (const size of res.sizes) {
              const currentDraft = state.draft[size.id]
              const targetVal = sentTarget[size.id]
              // Keep any newer value the person moved to while this rebuild was running.
              if (
                currentDraft !== undefined &&
                targetVal !== undefined &&
                Math.abs(currentDraft - targetVal) > 1e-8 &&
                fitsSize(size, currentDraft)
              ) {
                nextDraft[size.id] = currentDraft
              } else {
                nextDraft[size.id] = size.value
              }
            }
            const openId = state.panel.kind === 'single' ? state.panel.id : null
            const nextPanel: SizePanelMode =
              openId !== null && !res.sizes.some((s) => s.id === openId) ? { kind: 'all' } : state.panel
            update({
              rebuilding: false,
              availability: { status: 'ready', sizes: res.sizes },
              panel: nextPanel,
              committed: nextCommitted,
              draft: nextDraft,
              checks: formatRebuildChecks(res.checks),
              resized: true,
              stale: res.stale,
              failure: null,
            })
            deps.onRefreshFiles()
            // Build any newer change made while this rebuild ran, also after Done, so the part never shows a size it lacks.
            if (
              !state.dragging &&
              Object.keys(unbuiltChanges(res.sizes, nextCommitted, nextDraft)).length > 0
            ) {
              flushApply()
            }
            return
          }

          // Refusal: keep the old part and show the engine's exact plain reason, then re-sync with disk.
          const hasNewerQueued =
            !state.dragging &&
            Object.keys(state.draft).some((id) => state.draft[id] !== sentTarget[id])
          if (hasNewerQueued) {
            update({ rebuilding: false, failure: res.reason.replace(/^FAIL\s+/, '') })
            flushApply()
            return
          }
          update({
            rebuilding: false,
            draft: { ...state.committed },
            failure: res.reason.replace(/^FAIL\s+/, ''),
          })
          deps.onRefreshFiles()
          loadSizes(project, token, 'post-refusal')
        },
        (err) => {
          if (token !== generation || state.project !== project) return
          update({
            rebuilding: false,
            draft: { ...state.committed },
            failure: errorText(err),
          })
          if (!context.engineDown) {
            deps.onRefreshFiles()
            loadSizes(project, token, 'post-refusal')
          }
        },
      )
  }

  const settleNow = async (): Promise<boolean> => {
    if (state.dragging) finish()
    else if (state.pendingDebounce) flushApply()
    if (jobs.size === 0) return true
    // A rebuild that ends can start the next one, for a change made while it ran.
    while (jobs.size > 0) {
      await Promise.allSettled([...jobs])
      await Promise.resolve()
    }
    return state.failure === null
  }

  /** Whether the person changed a size, or drags one, and nothing was asked to build it yet. */
  const waitsToBuild = () =>
    (state.dragging || state.pendingDebounce) &&
    state.availability.status === 'ready' &&
    Object.keys(unbuiltChanges(state.availability.sizes, state.committed, state.draft)).length > 0

  const armDebounce = () => {
    clearDebounce()
    if (debounceMs <= 0) {
      flushApply()
      return
    }
    update({ pendingDebounce: true })
    timer = scheduleTimer(() => {
      timer = null
      flushApply()
    }, debounceMs)
  }

  return {
    getState: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },

    setContext(next: SizeContextInput) {
      const prev = context
      if (next.project !== prev.project && prev.project && state.availability.status === 'ready' && !state.dragging) {
        // Leaving the project counts as Done: a change still waiting for its pause is built, not lost.
        if (state.rebuilding) {
          const values = unbuiltChanges(state.availability.sizes, sent, state.draft)
          if (Object.keys(values).length > 0) left = { project: prev.project, values }
        } else if (state.pendingDebounce) flushApply()
      }
      context = next

      // 1. Project switched or closed
      if (next.project !== prev.project) {
        clearDebounce()
        generation += 1
        state = emptyState(next.project)
        notify()
        if (next.project && next.hasModel && !next.running && !next.engineDown) {
          loadSizes(next.project, generation, 'open')
        }
        return
      }

      if (!next.project) return

      // 2. Engine restarted and came back ready
      if (next.engineReadyTick !== prev.engineReadyTick) {
        clearDebounce()
        generation += 1
        const wasRebuilding = state.rebuilding
        update({
          rebuilding: false,
          dragging: false,
          pendingDebounce: false,
          draft: { ...state.committed },
          failure: wasRebuilding ? 'The engine restarted before the rebuild finished. Showing the saved design.' : state.failure,
        })
        deps.onRefreshFiles()
        if (next.hasModel && !next.running && !next.engineDown) {
          loadSizes(next.project, generation, 'restart')
        }
        return
      }

      // 3. Engine went down
      if (next.engineDown && !prev.engineDown) {
        const unbuilt = waitsToBuild()
        clearDebounce()
        update({
          dragging: false,
          pendingDebounce: false,
          ...(unbuilt ? { draft: { ...state.committed }, failure: 'The engine stopped before this change was built, so the part kept its size. Change it again.' } : {}),
        })
        return
      }

      // 4. Chat turn started
      if (next.running && !prev.running) {
        // A phone's message can start while a change waits for its pause here. The part is the agent's now, so say so.
        const unbuilt = waitsToBuild()
        clearDebounce()
        generation += 1
        update({
          panel: { kind: 'closed' },
          highlightedId: null,
          dragging: false,
          pendingDebounce: false,
          rebuilding: false,
          draft: { ...state.committed },
          failure: unbuilt ? OVERTAKEN : null,
          externalNotice: null,
        })
        return
      }

      // 5. Chat turn finished -> re-read sizes from disk
      if (!next.running && prev.running) {
        update({ checks: null, stale: [], failure: state.failure === OVERTAKEN ? OVERTAKEN : null, externalNotice: null })
        if (next.hasModel && !next.engineDown) {
          loadSizes(next.project, generation, 'open')
        }
        return
      }

      // 6. Switched away from Model tab -> the same as Done
      if (next.tab !== 'model' && prev.tab === 'model') finish()

      // 7. Model appeared for the first time
      if (next.hasModel && !prev.hasModel && !next.running && !next.engineDown) {
        loadSizes(next.project, generation, 'open')
        return
      }

      // 8. Underlying files changed
      if (next.filesFingerprint !== prev.filesFingerprint && next.hasModel && !next.running && !next.engineDown) {
        if (!state.rebuilding) {
          loadSizes(next.project, generation, 'external')
        }
      }
    },

    /** Re-reads sizes and files when the window regains focus while idle. */
    refreshFromDisk() {
      if (!state.project || !context.hasModel || context.running || context.engineDown || state.rebuilding || state.dragging) {
        return
      }
      deps.onRefreshFiles()
      loadSizes(state.project, generation, 'external')
    },

    openAll() {
      if (state.availability.status !== 'ready' || context.running || context.engineDown) return
      const wasClosed = state.panel.kind === 'closed'
      update({
        panel: { kind: 'all' },
        ...(wasClosed ? { baseline: { ...state.committed }, failure: null, externalNotice: null } : {}),
      })
    },

    openSingle(id: string) {
      if (state.availability.status !== 'ready' || context.running || context.engineDown) return
      if (!state.availability.sizes.some((s) => s.id === id)) return
      const wasClosed = state.panel.kind === 'closed'
      update({
        panel: { kind: 'single', id },
        highlightedId: id,
        ...(wasClosed ? { baseline: { ...state.committed }, failure: null, externalNotice: null } : {}),
      })
    },

    close: finish,

    highlight(id: string | null) {
      if (state.highlightedId === id) return
      update({ highlightedId: id })
    },

    beginDrag(id: string) {
      if (state.availability.status !== 'ready' || context.running || context.engineDown) return
      clearDebounce()
      update({ dragging: true, pendingDebounce: false, highlightedId: id, failure: null })
    },

    previewValue(id: string, value: number) {
      if (state.availability.status !== 'ready') return
      const size = state.availability.sizes.find((s) => s.id === id)
      if (!size || !fitsSize(size, value)) return
      const rounded = roundToStep(value, size.step)
      if (state.draft[id] === rounded) return
      update({ draft: { ...state.draft, [id]: rounded }, highlightedId: id, failure: null })
    },

    endDrag() {
      if (!state.dragging) return
      update({ dragging: false })
      flushApply()
    },

    nudgeValue(id: string, value: number) {
      if (state.availability.status !== 'ready' || context.running || context.engineDown) return
      const size = state.availability.sizes.find((s) => s.id === id)
      if (!size || !fitsSize(size, value)) return
      const rounded = roundToStep(value, size.step)
      update({ draft: { ...state.draft, [id]: rounded }, highlightedId: id, failure: null })
      armDebounce()
    },

    commitValueNow(id: string, value: number) {
      if (state.availability.status !== 'ready' || context.running || context.engineDown) return
      const size = state.availability.sizes.find((s) => s.id === id)
      if (!size || !fitsSize(size, value)) return
      const rounded = roundToStep(value, size.step)
      update({ draft: { ...state.draft, [id]: rounded }, highlightedId: id, failure: null })
      flushApply()
    },

    /**
     * Builds a change that still waits, and ends once nothing is being built, so a quit, an update, or going back never
     * loses one or meets one halfway. Undefined when none waits, and false when the last change was refused.
     */
    settle(): Promise<boolean> | undefined {
      if (!state.dragging && !state.pendingDebounce && jobs.size === 0) return undefined
      return settleNow()
    },

    applyNow() {
      flushApply()
    },

    reset() {
      if (state.availability.status !== 'ready' || context.running || context.engineDown) return
      clearDebounce()
      const target = { ...state.baseline }
      update({ draft: target, dragging: false, pendingDebounce: false, failure: null })
      flushApply()
    },

    /** Called after "Save as a new version" succeeds. A change made while it saved is still built. */
    markSaved() {
      update({ baseline: { ...state.committed }, failure: null })
      finish()
    },

    dispose() {
      clearDebounce()
      generation += 1
      listeners.clear()
      // React can mount the window again with this same session, which then opens the project anew.
      context = { ...context, project: null }
      state = emptyState(null)
    },
  }
}

export type SizeSessionController = ReturnType<typeof createSizeSession>

export function useSizeSession(
  input: SizeContextInput,
  callbacks: { onRefreshFiles: () => void; onBackgroundRebuilt: () => void; onResized: () => void },
) {
  const callbacksRef = useRef(callbacks)
  callbacksRef.current = callbacks

  const controller = useMemo(
    () =>
      createSizeSession({
        getSizes: (project) => sidecar('sizes.get', { project }),
        applySizes: (project, values) => sidecar('sizes.apply', { project, values }),
        onRefreshFiles: () => callbacksRef.current.onRefreshFiles(),
        onBackgroundRebuilt: () => callbacksRef.current.onBackgroundRebuilt(),
        onResized: () => callbacksRef.current.onResized(),
      }),
    [],
  )

  const [state, setState] = useState<SizeSessionState>(() => controller.getState())

  useEffect(() => {
    const unsubscribe = controller.subscribe(() => setState(controller.getState()))
    return () => {
      unsubscribe()
      controller.dispose()
    }
  }, [controller])

  useEffect(() => {
    controller.setContext(input)
  }, [
    controller,
    input.project,
    input.hasModel,
    input.running,
    input.engineDown,
    input.engineReadyTick,
    input.tab,
    input.filesFingerprint,
  ])

  useEffect(() => {
    const onFocus = () => controller.refreshFromDisk()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [controller])

  return { state, actions: controller }
}
