import { useEffect, useRef } from 'react'
import { useKeepPlace } from './keepPlace'
import type { ChatItem } from './transcript'

type Options = {
  hidden: boolean
  keepPlace: boolean
  scrollWithinList?: boolean
  /** Changes the reader sees in Steps need no jump in the chat behind it. */
  readingSteps?: boolean
  notice?: string
}

/**
 * The chat, kept at its newest line. Whenever what it shows changes while it is in sight, the newest line comes into
 * view. While hidden it cannot, so what it showed when last in sight is kept. When it shows again, the newest line
 * comes into view only if that changed, so a reader who missed nothing keeps their place, and a reply that came in the
 * very render that hid the chat still counts as missed.
 */
export function useChatScroll(items: ChatItem[], running: boolean, { hidden, keepPlace, scrollWithinList, readingSteps, notice = '' }: Options) {
  const end = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const wentToEnd = useKeepPlace(list, keepPlace)
  // What the chat shows, in the measure it follows its newest line by. A new step joins its trace, and a helper's step
  // its handoff, so the steps count as lines too. A handoff that ends keeps its line count but changes its state and
  // shows its result, so those count too. A reread that shows the same is no change.
  const lines = items.reduce(
    (count, item) => count + (item.kind === 'trace' ? item.lines.length : item.kind === 'handoff' ? 1 + (item.progress?.steps ?? 0) : 1),
    0,
  )
  const handoffs = items.map((item) => (item.kind === 'handoff' ? `${item.state}:${item.result?.length ?? 0}` : '')).join(',')
  const shown = `${notice}:${items.length}:${lines}:${running}:${handoffs}`
  const followed = useRef<string | null>(null)
  useEffect(() => {
    if (hidden || followed.current === shown) return
    followed.current = shown
    if (readingSteps) return
    wentToEnd()
    if (scrollWithinList && list.current) list.current.scrollTop = list.current.scrollHeight
    else end.current?.scrollIntoView({ block: 'end' })
  }, [shown, hidden, readingSteps, wentToEnd, scrollWithinList])
  return { list, end }
}
