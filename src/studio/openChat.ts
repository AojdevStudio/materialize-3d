import type { ChatView } from '../../sidecar/src/protocol'
import { merge } from './chatView'

/** What the open chat reads from, and tells what to show. */
export interface ChatLink {
  /** Reads a project's whole chat. */
  read(project: string): Promise<ChatView>
  /**
   * The open chat's view changed. `landed` is whether the newest load landed with it, rather than a change heard for it.
   * `recovered` is the message of the failed load this load replaced, so an error that still shows it can go. Null when
   * no failed load came before it, and for a change heard.
   */
  show(view: ChatView, recovered: string | null, landed: boolean): void
  /** A load of the open chat failed. Opening the chat again tries it again. */
  fail(message: string): void
}

/**
 * The chat of the open project: its loads and the changes heard for it.
 *
 * - Only the newest load of the chat on screen lands. A load for a chat left, or one a newer load replaced, is dropped,
 *   whether it answers or fails.
 * - Changes heard while a load is out join the load when it lands, by `merge`'s `seq` rule. A chat that showed no load
 *   yet shows them only then. One that did shows them at once too, also after a reload failed.
 * - A failed load is tried again only when the person opens the chat again. A chat that loaded, or that still loads,
 *   reads nothing more. The load that lands next recovers from the newest failure, whichever load took it on.
 */
export function openChat(link: ChatLink) {
  let project: string | null = null
  /** The chat as the newest load landed with it and the changes after it. Null until a load of this chat lands. */
  let view: ChatView | null = null
  /** The changes heard since the newest load went out, or since the chat opened while no load landed, for that load. */
  let early: ChatView[] = []
  /** Whether the newest load is still out. */
  let loading = false
  /** The message of the newest load, when it failed. */
  let failed: string | null = null
  /** Bumped by every load, every switch, and the close, so only the newest load's answer is taken. */
  let loads = 0

  const load = async (of: string) => {
    const at = ++loads
    loading = true
    try {
      const opened = await link.read(of)
      if (at !== loads) return
      const recovered = failed
      failed = null
      loading = false
      view = early.reduce(merge, opened)
      early = []
      link.show(view, recovered, true)
    } catch (err) {
      if (at !== loads) return
      loading = false
      failed = String(err)
      if (view !== null) early = []
      link.fail(failed)
    }
  }

  return {
    /** Shows a project's chat from a clean slate and loads it, or no chat with null. */
    open(next: string | null) {
      loads += 1
      project = next
      view = null
      early = []
      failed = null
      loading = false
      if (next !== null) void load(next)
    },
    /**
     * The open project was opened again. Answers whether its failed load is tried again. The caller takes the failure's
     * error away now, so the load it starts recovers from no failure.
     */
    reopen(): boolean {
      if (project === null || failed === null || loading) return false
      failed = null
      void load(project)
      return true
    },
    /** Reads the open chat again, as when the engine started again. The screen keeps the last view until the read lands. */
    reload() {
      if (project === null) return
      // The read starts after every change heard so far, and a change from an older run can carry a higher `seq`.
      early = []
      void load(project)
    },
    /** Takes a change heard for any chat. Only the open chat's changes count. */
    heard(change: ChatView) {
      if (change.project !== project) return
      if (loading || view === null) early.push(change)
      if (view === null) return
      view = merge(view, change)
      link.show(view, null, false)
    },
    /** Takes no answer from here on, as when the window closes. */
    close() {
      loads += 1
      project = null
    },
  }
}

export type OpenChat = ReturnType<typeof openChat>
