import { extensionOf, fileKind, isAgentFile, isPrintFile } from '../../sidecar/src/fileKinds'
import type { ProjectFile } from './native-types'

export const is3mf = (rel: string) => extensionOf(rel) === '3mf'

/** The last part of a path. */
export const fileName = (path: string) => path.slice(path.lastIndexOf('/') + 1)

/** The right panel's views, in the order its tabs show them. */
export const VIEWS = ['guide', 'model', 'drawing', 'files'] as const
export type PanelView = (typeof VIEWS)[number]

/**
 * The views that show a page the agent writes at the top of the project folder, named after the view. The agent prompt
 * (`sidecar/src/workflow.md`) tells the agent these names, and a test holds it to them.
 */
export const PAGE_VIEWS = ['guide', 'drawing'] as const

/** The view a file opens in. A file that is not a model or one of the agent's pages opens from Files. */
export function viewOf(rel: string): PanelView {
  const name = rel.toLowerCase()
  const page = !name.includes('/') && fileKind(rel) === 'html' ? PAGE_VIEWS.find((view) => name.startsWith(view)) : undefined
  return page ?? (fileKind(rel) === 'model' ? 'model' : 'files')
}

/**
 * What the panel shows by default: the newest guide, model, and drawing the agent wrote, and its print files, newest
 * first. A model is the newest STL, GLB, or glTF, and the newest 3MF only when there is none, as a 3MF is a print file.
 * `latest` is the newest guide, drawing, or model that is not a print file: a newer one than the panel has seen takes
 * the panel over.
 */
export function panelFiles(files: ProjectFile[]) {
  const agents = files.filter((f) => isAgentFile(f.rel)).sort((a, b) => b.modifiedMs - a.modifiedMs)
  const shows = agents.filter((f) => viewOf(f.rel) !== 'files' && !is3mf(f.rel))
  const newest = (view: PanelView) => shows.find((f) => viewOf(f.rel) === view)
  const prints = agents.filter((f) => isPrintFile(f.rel))
  return { guide: newest('guide'), model: newest('model') ?? prints[0], drawing: newest('drawing'), prints, latest: shows[0] }
}
export type PanelFiles = ReturnType<typeof panelFiles>

/** A selection from Files overrides only the tab that can display it. */
export function panelSelection(files: ProjectFile[], selected: string | null) {
  const shown = panelFiles(files)
  const picked = files.find((file) => file.rel === selected)
  const fileOf = (view: PanelView) => (picked && viewOf(picked.rel) === view ? picked : view === 'files' ? undefined : shown[view])
  return { fileOf, prints: shown.prints }
}

/** The project screen's tabs, in title bar order. */
export const TABS = ['model', 'conversation', 'guide', 'files'] as const
export type ProjectTab = (typeof TABS)[number]

/** The project tab a file opens in. A drawing or other file opens in Files. */
export function tabOf(rel: string): ProjectTab {
  const name = rel.toLowerCase()
  if (!name.includes('/') && fileKind(rel) === 'html' && name.startsWith('guide')) return 'guide'
  return fileKind(rel) === 'model' ? 'model' : 'files'
}

/** The tab a project opens on: Model when it has a model or print file (or nothing built yet), Guide when it only has a guide, Files when it has other agent files. */
export function firstTab(shown: PanelFiles, files: ProjectFile[] = []): ProjectTab {
  if (shown.model || shown.prints.length > 0) return 'model'
  if (shown.guide) return 'guide'
  if (shown.drawing || files.some((f) => isAgentFile(f.rel))) return 'files'
  return 'model'
}

/** The view a project opens on: Guide when it has a guide, or else the first view with something to show. */
export function firstView(shown: PanelFiles): PanelView {
  return (['guide', 'model', 'drawing'] as const).find((view) => shown[view] !== undefined) ?? 'files'
}

/** Whether a file was made before the part last changed, so it no longer matches it. One build's files land together. */
export const madeBefore = (file: { modifiedMs: number }, part: { modifiedMs: number } | undefined) =>
  part !== undefined && file.modifiedMs + 2_000 < part.modifiedMs

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}
