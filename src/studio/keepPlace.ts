import { useCallback, useEffect, useRef, type RefObject } from 'react'

/** Within this many pixels of the end, a reader is at the newest line. */
const AT_END = 24

/**
 * Keeps a reader's place in a list that scrolls when a fold, a turn, or the keyboard changes its size. At the end, the
 * end stays in view. Further up, the row at the top of the view stays there, though its text wraps anew. Returns what
 * the list's owner calls when it scrolls to the end itself, since a scroll event during a resize says nothing sure.
 */
export function useKeepPlace(listRef: RefObject<HTMLElement | null>, enabled: boolean): () => void {
  const place = useRef<{ row: HTMLElement; into: number } | 'end'>('end')
  useEffect(() => {
    const list = listRef.current
    if (!enabled || !list || typeof ResizeObserver === 'undefined') return
    // A fold changes the size in steps, with scroll events between them. Until the watcher has put the reader back for
    // the size now on screen, a scroll says where the resize left the list, not where the reader went.
    const size = () => `${list.clientWidth}x${list.clientHeight}`
    let settled = size()
    const topOf = (row: HTMLElement) => row.getBoundingClientRect().top - list.getBoundingClientRect().top
    const note = () => {
      if (list.clientHeight === 0 || size() !== settled) return
      if (list.scrollHeight - list.scrollTop - list.clientHeight <= AT_END) {
        place.current = 'end'
        return
      }
      const row = (Array.from(list.children) as HTMLElement[]).find((r) => topOf(r) + r.offsetHeight > 0)
      // How far into the row the view starts, as a share of it, which holds when its text wraps to more lines.
      if (row) place.current = { row, into: -topOf(row) / Math.max(row.offsetHeight, 1) }
    }
    const watcher = new ResizeObserver(() => {
      if (list.clientHeight === 0) return
      settled = size()
      const kept = place.current
      if (kept === 'end' || !kept.row.isConnected) list.scrollTop = list.scrollHeight
      else list.scrollTop += topOf(kept.row) + kept.into * kept.row.offsetHeight
    })
    watcher.observe(list)
    list.addEventListener('scroll', note, { passive: true })
    return () => {
      watcher.disconnect()
      list.removeEventListener('scroll', note)
    }
  }, [listRef, enabled])
  return useCallback(() => {
    place.current = 'end'
  }, [])
}
