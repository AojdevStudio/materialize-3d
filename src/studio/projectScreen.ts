import { extensionOf, fileKind, isAgentFile, isPrintFile } from '../../sidecar/src/fileKinds'
import type { Waiting } from '../../sidecar/src/protocol'
import type { ProjectFile } from './api'
import { fileName, formatSize, is3mf, panelFiles } from './files'
import type { ChatItem } from './transcript'

export const PROJECT_TABS = ['model', 'conversation', 'guide', 'files'] as const
export type ProjectTab = (typeof PROJECT_TABS)[number]

export type BuildActivity = { title: string; lastHelperStep?: string }

/**
 * The open project screen as one discriminated union. Every project view derives from this state so there are no
 * overlapping layouts or contradictory booleans across tabs.
 */
export type ProjectScreen =
  | { kind: 'first-response' }
  | { kind: 'building'; model?: ProjectFile; activity: BuildActivity }
  | { kind: 'result'; model: ProjectFile }
  | { kind: 'print-ready'; model?: ProjectFile; prints: ProjectFile[]; printed: boolean }
  | { kind: 'conversation'; model?: ProjectFile; prints: ProjectFile[] }
  | { kind: 'guide'; file?: ProjectFile; model?: ProjectFile }
  | { kind: 'files'; selected?: ProjectFile }

export type ScreenInput = {
  tab: ProjectTab
  running: boolean
  files: ProjectFile[]
  selected: string | null
  printed: boolean
  activity: BuildActivity | null
}

/** Whether a project folder contains any file written by the agent (excluding user-attached refs/). */
export const hasAgentFiles = (files: ProjectFile[]) => files.some((file) => isAgentFile(file.rel))

/** Whether a file is a top-level agent guide page. */
export const isGuideFile = (rel: string) =>
  isAgentFile(rel) && !rel.includes('/') && fileKind(rel) === 'html' && rel.toLowerCase().startsWith('guide')

/** Whether a file is a drawing written by the agent (e.g. drawing.html, drawing.png, drawing.svg). */
export const isDrawingFile = (rel: string) => {
  if (!isAgentFile(rel)) return false
  const name = fileName(rel).toLowerCase()
  return name.startsWith('drawing') && (fileKind(rel) === 'html' || fileKind(rel) === 'image')
}

/** Whether the Files preview pane can display a file inline. */
export const previewableFile = (file: ProjectFile) =>
  fileKind(file.rel) !== 'other' && !(fileKind(file.rel) === 'text' && file.size >= 400_000)

/** Resolves the single active project screen from the current tab, files, and build state. */
export function resolveProjectScreen({ tab, running, files, selected, printed, activity }: ScreenInput): ProjectScreen {
  const shown = panelFiles(files)
  const picked = selected !== null ? files.find((file) => file.rel === selected) : undefined
  const model = picked && fileKind(picked.rel) === 'model' ? picked : shown.model
  const guide = picked && isGuideFile(picked.rel) ? picked : shown.guide

  switch (tab) {
    case 'conversation':
      return { kind: 'conversation', model, prints: shown.prints }
    case 'guide':
      return { kind: 'guide', file: guide, model: shown.model }
    case 'files': {
      const chosen =
        picked ??
        shown.drawing ??
        files.find((file) => isDrawingFile(file.rel)) ??
        shown.model ??
        shown.guide ??
        files.find(previewableFile) ??
        files[0]
      return { kind: 'files', selected: chosen }
    }
    case 'model':
      if (running) return { kind: 'building', model, activity: activity ?? { title: 'Building' } }
      if (shown.prints.length > 0) return { kind: 'print-ready', model, prints: shown.prints, printed }
      if (model) return { kind: 'result', model }
      return { kind: 'first-response' }
  }
}

/**
 * The agent's own latest plain-text answer from the current conversation, trimmed to its first paragraph for the
 * finished-result summary. Returns undefined if the agent has not written a reply.
 */
export function shortAnswer(items: ChatItem[]): string | undefined {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]
    if (item.kind === 'user') break
    if (item.kind !== 'text') continue
    const trimmed = item.text.trim()
    if (!trimmed) continue
    const paragraph = trimmed.split(/\n\s*\n/)[0]?.trim()
    return paragraph || trimmed
  }
  return undefined
}

const CHECK_OK = /check ok:\s*(\d+)\s+parts?,\s*no unplanned overlap/i
const PART_ROW = /^(\S+)\s+WT\s+(yes|NO)\s+NM\s+(\S+)\s+genus\s+\d+\s+size\s+([0-9.]+)\s+x\s+([0-9.]+)\s+x\s+([0-9.]+)/gm

/**
 * Real verification checks recorded by `m3d.py`'s `check()` in the latest completed build run.
 * Never invents checks when no build run printed them.
 */
export function buildChecks(items: ChatItem[]): string[] {
  let latestResult: string | undefined
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]
    if (item.kind !== 'trace') continue
    for (let j = item.lines.length - 1; j >= 0; j--) {
      const line = item.lines[j]
      if (line.kind === 'tool' && line.action === 'run' && line.state === 'done' && line.result && CHECK_OK.test(line.result)) {
        latestResult = line.result
        break
      }
    }
    if (latestResult !== undefined) break
  }
  if (latestResult === undefined) return []

  const checks: string[] = []
  const okMatch = latestResult.match(CHECK_OK)
  const partCount = okMatch ? Number(okMatch[1]) : 0

  const parts: { name: string; wt: boolean; nmOk: boolean; size: [number, number, number] }[] = []
  for (const match of latestResult.matchAll(PART_ROW)) {
    parts.push({
      name: match[1],
      wt: match[2] === 'yes',
      nmOk: match[3] === 'ok',
      size: [Number(match[4]), Number(match[5]), Number(match[6])],
    })
  }

  const allClosed = parts.length > 0 && parts.every((part) => part.wt && part.nmOk)
  if (allClosed) {
    checks.push(parts.length === 1 ? 'One solid, closed part' : `${parts.length} solid, closed parts`)
  } else if (partCount === 1) {
    checks.push('One solid, closed part')
  } else if (partCount > 1) {
    checks.push(`${partCount} solid, closed parts`)
  }

  if (partCount > 1 || parts.length > 1) {
    checks.push('No unplanned overlap between parts')
  } else if (parts.length === 1) {
    const fmt = (n: number) => (Math.abs(n - Math.round(n)) < 0.05 ? String(Math.round(n)) : n.toFixed(1))
    const [x, y, z] = parts[0].size.map(fmt)
    checks.push(`Checked size ${x} × ${y} × ${z} mm`)
  }

  return checks
}

export type FileGroupKey = 'model' | 'drawing' | 'made'
export type FileIconKind = 'model' | 'print' | 'image' | 'guide' | 'doc'
export type FileEntry = {
  file: ProjectFile
  label: string
  subtitle: string
  icon: FileIconKind
}
export type FileGroup = {
  key: FileGroupKey
  title: string
  entries: FileEntry[]
}

function classifyFile(file: ProjectFile): { group: FileGroupKey; subtitle: string; icon: FileIconKind } {
  const rel = file.rel
  const lower = rel.toLowerCase()
  const base = fileName(rel).toLowerCase()
  const kind = fileKind(rel)
  const ext = extensionOf(rel)

  if (isPrintFile(rel)) {
    return { group: 'model', subtitle: 'For Bambu Studio', icon: 'print' }
  }
  if (isAgentFile(rel) && kind === 'model') {
    return { group: 'model', subtitle: 'The part', icon: 'model' }
  }
  if (isGuideFile(rel)) {
    return { group: 'drawing', subtitle: 'Assembly guide', icon: 'guide' }
  }
  if (isDrawingFile(rel)) {
    return { group: 'drawing', subtitle: 'Drawing', icon: 'image' }
  }
  if (isAgentFile(rel) && !lower.startsWith('build/') && kind === 'image') {
    return { group: 'drawing', subtitle: formatSize(file.size), icon: 'image' }
  }
  if (base === 'params.json') {
    return { group: 'made', subtitle: 'The sizes', icon: 'doc' }
  }
  if (lower.startsWith('build/') && ext === 'py') {
    return { group: 'made', subtitle: 'The model, as code', icon: 'doc' }
  }
  if (lower === 'build/preview.png') {
    return { group: 'made', subtitle: 'What the agent checked', icon: 'image' }
  }
  if (!isAgentFile(rel)) {
    return { group: 'made', subtitle: 'Reference', icon: kind === 'image' ? 'image' : is3mf(rel) ? 'print' : 'doc' }
  }
  return {
    group: 'made',
    subtitle: formatSize(file.size),
    icon: kind === 'image' ? 'image' : kind === 'html' ? 'guide' : 'doc',
  }
}

const GROUP_TITLES: Record<FileGroupKey, string> = {
  model: 'Model and print',
  drawing: 'Drawing and guide',
  made: 'How it was made',
}

/** Groups a project's files into the three editorial sections from the Files screen, omitting empty groups. */
export function groupProjectFiles(files: ProjectFile[]): FileGroup[] {
  const buckets: Record<FileGroupKey, FileEntry[]> = { model: [], drawing: [], made: [] }
  for (const file of files) {
    const { group, subtitle, icon } = classifyFile(file)
    buckets[group].push({ file, label: file.rel, subtitle, icon })
  }
  const order: FileGroupKey[] = ['model', 'drawing', 'made']
  return order
    .filter((key) => buckets[key].length > 0)
    .map((key) => ({ key, title: GROUP_TITLES[key], entries: buckets[key] }))
}

/** Whether a stopped build error belongs on the active project screen. */
export const isStoppedBuild = (waiting: Waiting | null): waiting is Extract<Waiting, { kind: 'error' }> =>
  waiting?.kind === 'error'
