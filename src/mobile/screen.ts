import { useEffect, useLayoutEffect, type RefObject } from 'react'

/** A side inset at least this wide holds the clock and the camera, as on a closed iPhone Duo, not only a cutout. */
const STRIP = 72
/** The keyboard takes more of the page than this. A smaller difference is the page settling. */
const KEYBOARD = 120
/** With less height than this over the keyboard, a chat shows only its messages and the message box. */
const SHORT = 260

/**
 * Tells `mobile.css` what no media query can see, on the root element, whenever the screen folds, turns, or resizes:
 *
 * - `data-strip`: the system keeps a strip on the right for the clock, so the app's own controls go under it.
 * - `data-keyboard`, `--app-top`, and `--app-height`: the part of the page over the keyboard. iOS slides the keyboard
 *   over the page and shrinks nothing, so without them it covers the message box. `data-short` says that part is low.
 */
export function useScreen() {
  useLayoutEffect(() => {
    const root = document.documentElement
    // Its padding is the safe area, so its box changes size whenever an inset does, even in a window that keeps its size.
    const probe = document.createElement('div')
    probe.style.cssText = 'position:fixed;visibility:hidden;pointer-events:none;padding:0 env(safe-area-inset-right) 0 env(safe-area-inset-left)'
    document.body.append(probe)
    const inset = () => {
      const { paddingLeft, paddingRight } = getComputedStyle(probe)
      root.toggleAttribute('data-strip', parseFloat(paddingRight) >= STRIP && parseFloat(paddingLeft) < STRIP)
    }
    // Absent in a page with no layout, as in the unit tests.
    const view = window.visualViewport as VisualViewport | null | undefined
    const keyboard = () => {
      // A page zoomed in by hand also has a small visual viewport, with no keyboard over it.
      const up = !!view && view.scale <= 1.01 && root.clientHeight - view.height > KEYBOARD
      root.toggleAttribute('data-keyboard', up)
      root.toggleAttribute('data-short', up && view.height < SHORT)
      if (up) {
        root.style.setProperty('--app-top', `${view.offsetTop}px`)
        root.style.setProperty('--app-height', `${view.height}px`)
      } else {
        root.style.removeProperty('--app-top')
        root.style.removeProperty('--app-height')
      }
    }
    const measure = () => {
      inset()
      keyboard()
    }
    measure()
    const watcher = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(inset)
    watcher?.observe(probe, { box: 'border-box' })
    window.addEventListener('resize', measure)
    view?.addEventListener('resize', keyboard)
    view?.addEventListener('scroll', keyboard)
    return () => {
      watcher?.disconnect()
      window.removeEventListener('resize', measure)
      view?.removeEventListener('resize', keyboard)
      view?.removeEventListener('scroll', keyboard)
      probe.remove()
    }
  }, [])
}

/** Within this many pixels of the end, a reader is at the newest line. */
const AT_END = 24

/**
 * Keeps a reader's place in the chat's messages when a fold, a turn, or the keyboard changes their size. At the newest
 * line, that line stays in view. Further up, the message at the top of the view stays there, since its text wraps anew.
 */
export function useKeepPlace(pane: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const list = pane.current?.querySelector<HTMLElement>('.messages')
    if (!list || typeof ResizeObserver === 'undefined') return
    let place: { row: HTMLElement; into: number } | 'end' = 'end'
    // A fold changes the size in steps, with scroll events between them. Until the watcher has put the reader back for
    // the size now on screen, a scroll says where the resize left the list, not where the reader went.
    const size = () => `${list.clientWidth}x${list.clientHeight}`
    let settled = size()
    const topOf = (row: HTMLElement) => row.getBoundingClientRect().top - list.getBoundingClientRect().top
    const note = () => {
      if (list.clientHeight === 0 || size() !== settled) return
      if (list.scrollHeight - list.scrollTop - list.clientHeight <= AT_END) {
        place = 'end'
        return
      }
      const rows = Array.from(list.children) as HTMLElement[]
      const row = rows.find((r) => topOf(r) + r.offsetHeight > 0)
      // How far into the message the view starts, as a share of it, which holds when its text wraps to more lines.
      if (row) place = { row, into: -topOf(row) / Math.max(row.offsetHeight, 1) }
    }
    const watcher = new ResizeObserver(() => {
      if (list.clientHeight === 0) return
      settled = size()
      if (place === 'end' || !place.row.isConnected) list.scrollTop = list.scrollHeight
      else list.scrollTop += topOf(place.row) + place.into * place.row.offsetHeight
    })
    watcher.observe(list)
    list.addEventListener('scroll', note, { passive: true })
    return () => {
      watcher.disconnect()
      list.removeEventListener('scroll', note)
    }
  }, [pane])
}
