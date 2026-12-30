import { useEffect } from 'react'
import { create } from 'zustand'
import type { ChatView } from '../../sidecar/src/protocol'
import { newer } from '../studio/chatView'
import { useStudio } from '../studio/store'
import { useTauriEvent } from './useTauriEvent'

// Reconciliation and live chat events cover background designs. Opening a design can also
// reveal a login wait that started before the window was listening.
export const useBuildViews = create<Record<string, { seq: number; building: boolean }>>(() => ({}))

function remember(view: ChatView) {
  if (!newer(useBuildViews.getState()[view.project]?.seq, view.seq)) return
  useBuildViews.setState({ [view.project]: { seq: view.seq, building: view.running && view.waiting?.kind !== 'login' } })
}

export function useBuildWaits() {
  useEffect(() => {
    const stop = useStudio.subscribe(({ view }, before) => {
      if (view && view !== before.view) remember(view)
    })
    return () => {
      stop()
      useBuildViews.setState({}, true)
    }
  }, [])
  useTauriEvent('sidecar://event', (event) => {
    if (event.type === 'ready') useBuildViews.setState({}, true)
    if (event.type === 'chat') remember(event)
  })
}
