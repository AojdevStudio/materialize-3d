import type { ProjectFile } from './api'
import { firstTab, panelFiles, tabOf, type ProjectTab } from './files'

/** How a file list moves the project tab: it opens on a tab, a newer file takes it over, or it keeps its tab. */
export type PanelMove = { opensOn: ProjectTab } | { takesOver: ProjectTab; rel?: string } | null

/** What the open project's files read from, and tell what to show. */
export interface FilesLink {
  /** Lists a project's files. */
  list(project: string): Promise<ProjectFile[]>
  /**
   * The open project's files changed. With `opensOn`, this is the first list, and the panel opens on that view unless
   * the person picked one first. With `takesOver`, a newer guide, model, or drawing came, and the panel shows its view.
   */
  show(files: ProjectFile[], move: PanelMove, after?: number): void
  /** A list of the open project's files failed. The next list tries again. */
  fail(message: string): void
}

/**
 * The open project's files, and the panel view they move.
 *
 * - The first list picks the view the panel opens on. After it, only a guide, model, or drawing newer than any the
 *   panel has seen takes the panel over. A new print file does not.
 * - Lists can overlap, as one runs every few seconds while the agent works. A list that answers or fails after a newer
 *   one showed its files is dropped, so an older list never puts back files a newer one showed. A failure shows no
 *   files, so an older list that answers after it still shows. A list for a project left is dropped too.
 */
export function projectFiles(link: FilesLink) {
  let project: string | null = null
  /** The newest guide, model, or drawing time the panel has seen. Null until the open project's files are first listed. */
  let lastSeen: number | null = null
  /** Bumped by every list, every switch, and the close. */
  let lists = 0
  /** The newest list that showed its files, or the switch or close after it. An older list's answer is dropped. */
  let landed = 0

  return {
    /** Shows a project's files from a clean slate, or none with null. The next `refresh` lists them. */
    open(next: string | null) {
      landed = ++lists
      project = next
      lastSeen = null
    },
    /** Lists the open project's files. */
    async refresh(after?: number) {
      if (project === null) return
      const at = ++lists
      try {
        const files = await link.list(project)
        if (at <= landed) return
        landed = at
        const shown = panelFiles(files)
        const latest = shown.latest?.modifiedMs ?? 0
        if (lastSeen === null) {
          lastSeen = latest
          link.show(files, { opensOn: firstTab(shown, files) }, after)
        } else if (shown.latest !== undefined && latest > lastSeen) {
          lastSeen = latest
          const takesOver = tabOf(shown.latest.rel)
          link.show(files, takesOver === 'files' ? { takesOver, rel: shown.latest.rel } : { takesOver }, after)
        } else link.show(files, null, after)
      } catch (err) {
        if (at > landed) link.fail(String(err))
      }
    },
    /** Takes no answer from here on, as when the window closes. */
    close() {
      landed = ++lists
      project = null
    },
  }
}

export type ProjectFiles = ReturnType<typeof projectFiles>
