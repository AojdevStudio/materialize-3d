import type { ChatView } from '../../sidecar/src/protocol'

/**
 * Whether a chat read at `seq` is newer than the read kept at `keptSeq`. `seq` grows with each read of a chat, across
 * sidecar runs too, so each read has its own. With no read kept, any read is newer. The one ordering rule for chat
 * events and chat loads, on the desktop and on a paired device.
 */
export const newer = (keptSeq: number | undefined, seq: number) => keptSeq === undefined || seq > keptSeq

/**
 * A chat with a change applied. Entries only grow, so each one is kept. The rest comes from whichever was read last, so
 * a change read before a full read, which can arrive after it, never puts back a turn that already ended. With no chat
 * shown yet, the change is the chat.
 */
export function merge(view: ChatView | null, change: ChatView): ChatView {
  if (view === null) return change
  const byId = new Map(view.entries.map((entry) => [entry.id, entry]))
  for (const entry of change.entries) byId.set(entry.id, entry)
  const entries = [...byId.values()].sort((a, b) => a.id - b.id)
  return newer(view.seq, change.seq) ? { ...change, entries } : { ...view, entries }
}
