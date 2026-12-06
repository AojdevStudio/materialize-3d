import type { ChatView } from '../../sidecar/src/protocol'
import { merge } from './chatView'

/** What the open chat reads from, and tells what to show. */
export interface ChatLink {
  /** Reads a project's whole chat. */
  read(project: string): Promise<ChatView>
  /**
   * The open chat's view changed. `recovered` is the message of the failed load this load replaced, so an error that
   * still shows it can go. Null when no failed load came before it.
   */
  show(view: ChatView, recovered: string | null): void
  /** A load of the open chat failed. Opening the chat again tries it again. */
  fail(message: string): void
}

/**
 * The chat of the open project: its loads and the changes heard for it.
 *
 * - Only the newest load of the chat on screen lands. A load for a chat left, or one a newer load replaced, is dropped,
 *   whether it answers or fails.
 * - Changes heard while a load is out wait, and join the load when it lands, by `merge`'s `seq` rule.
 * - A failed load is tried again only when the person opens the chat again. A chat that loaded, or that still loads,
 *   reads nothing more.
 */
export function openChat(link: ChatLink) {
  let project: string | null = null
  /** The chat as the newest load landed with it and the changes after it. Null while a load is out, so changes wait. */
  let view: ChatView | null = null
  let early: ChatView[] = []
  /** The message of the newest load, when it failed. */
  let failed: string | null = null
  /** Bumped by every load, every switch, and the close, so only the newest load's answer is taken. */
  let loads = 0

  const load = async (of: string) => {
    const at = ++loads
    const recovered = failed
    failed = null
    try {
      const opened = await link.read(of)
      if (at !== loads) return
      view = early.reduce(merge, opened)
      early = []
      link.show(view, recovered)
    } catch (err) {
      if (at !== loads) return
      failed = String(err)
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
      if (next !== null) void load(next)
    },
    /**
     * The open project was opened again. Answers whether its failed load is tried again. The caller takes the failure's
     * error away now, so the load it starts recovers from no failure.
     */
    reopen(): boolean {
      if (project === null || failed === null) return false
      failed = null
      void load(project)
      return true
    },
    /** Reads the open chat again, as when the engine started again. The screen keeps the last view until the read lands. */
    reload() {
      if (project === null) return
      view = null
      early = []
      void load(project)
    },
    /** Takes a change heard for any chat. Only the open chat's changes count. */
    heard(change: ChatView) {
      if (change.project !== project) return
      if (view === null) early.push(change)
      else {
        view = merge(view, change)
        link.show(view, null)
      }
    },
    /** Takes no answer from here on, as when the window closes. */
    close() {
      loads += 1
      project = null
    },
  }
}

export type OpenChat = ReturnType<typeof openChat>
