import { useLayoutEffect, useState } from 'react'

/** A side inset at least this wide holds the clock and the camera, as on an iPhone Duo, not only a cutout. */
const STRIP = 72
/** The keyboard takes more of the page than this. A smaller difference is the page settling. */
const KEYBOARD = 120
/** With less height than this over the keyboard, a chat shows only its messages and the message box. */
const SHORT = 260

/**
 * Returns whether there is room for the iPad sidebar. A clock strip takes the destinations instead.
 * Tells `mobile.css` what no media query can see, on the root element, whenever the screen folds, turns, or resizes:
 *
 * - `data-strip`: `left` or `right` when the system keeps a strip on that side for the clock and the camera, so the app's
 *   own controls go under them.
 * - `data-keyboard`, `--app-top`, and `--app-height`: the part of the page over the keyboard. iOS slides the keyboard
 *   over the page and shrinks nothing, so without them it covers the message box. `data-short` says that part is low.
 */
export function useScreen() {
  const [sidebar, setSidebar] = useState(false)
  useLayoutEffect(() => {
    const root = document.documentElement
    // Its width is the left inset and its height the right one, so its box changes whenever either does. A phone turned
    // from one side to the other keeps the window's size and the sum of the two.
    const probe = document.createElement('div')
    probe.style.cssText = 'position:fixed;visibility:hidden;pointer-events:none;padding:env(safe-area-inset-right) 0 0 env(safe-area-inset-left)'
    document.body.append(probe)
    const inset = () => {
      const { paddingLeft, paddingTop } = getComputedStyle(probe)
      const left = parseFloat(paddingLeft) >= STRIP
      const right = parseFloat(paddingTop) >= STRIP
      setSidebar(!left && !right && root.clientWidth >= 744 && root.clientHeight >= 600)
      if (left === right) root.removeAttribute('data-strip')
      else root.setAttribute('data-strip', left ? 'left' : 'right')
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
      for (const name of ['data-strip', 'data-keyboard', 'data-short']) root.removeAttribute(name)
      root.style.removeProperty('--app-top')
      root.style.removeProperty('--app-height')
    }
  }, [])
  return sidebar
}
