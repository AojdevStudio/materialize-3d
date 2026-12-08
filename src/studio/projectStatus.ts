import type { ChatView, ProjectStatus } from '../../sidecar/src/protocol'
import { newer } from './chatView'

type Statuses = Record<string, ProjectStatus>

/** What the project status reads from, and tells what to show. */
export interface StatusLink {
  /** Reads every project's status. */
  read(): Promise<Statuses>
  /** Each project's status changed. */
  show(status: Statuses): void
  /** A read failed. The next read tries again. */
  fail(message: string): void
}

/**
 * Each project's status, as the sidebar and the start screen show it: the sidecar's last read, with whether its turn
 * runs as this engine run's chat events said.
 *
 * - One read at a time. A read asked for meanwhile runs once, after that one ends.
 * - The newest chat event of this engine run, by `seq`, says whether a project's turn runs, over any read. A read that
 *   comes back late cannot move a project out of Working or into it. A project shows once a read lists it.
 * - A chat event older than the newest one heard for its project changes nothing. A turn that starts or ends moves its
 *   row at once and reads again, for the files it wrote and its last activity. A change that leaves `running` as it was
 *   reads nothing.
 * - An engine that started again holds its own turns, so its chat states replace the old run's.
 * - After `close`, no answer is taken.
 */
export function projectStatus(link: StatusLink) {
  let read: Statuses = {}
  /** Each project's newest chat state from this engine run's events. */
  let runs: Record<string, Pick<ChatView, 'running' | 'seq'>> = {}
  let busy = false
  let again = false
  let closed = false

  const show = () =>
    link.show(Object.fromEntries(Object.entries(read).map(([id, s]) => [id, { ...s, running: runs[id]?.running ?? s.running }])))

  const refresh = () => {
    again = true
    if (busy) return
    busy = true
    void (async () => {
      while (again) {
        again = false
        try {
          const answer = await link.read()
          if (closed) return
          read = answer
          show()
        } catch (err) {
          if (!closed) link.fail(String(err))
        }
      }
      busy = false
    })()
  }

  return {
    /** Reads every project's status again, as for a new project list or a project marked printed. */
    refresh,
    /** Takes a chat event for any project. */
    heard({ project, running, seq }: Pick<ChatView, 'project' | 'running' | 'seq'>) {
      const before = runs[project]
      if (!newer(before?.seq, seq)) return
      runs = { ...runs, [project]: { running, seq } }
      if (before?.running === running) return
      show()
      refresh()
    },
    /** The engine started again. Its chat states start from none, and every status is read anew. */
    engineStarted() {
      runs = {}
      show()
      refresh()
    },
    /** Takes no answer from here on, as when the window closes. */
    close() {
      closed = true
    },
  }
}

export type ProjectStatuses = ReturnType<typeof projectStatus>
