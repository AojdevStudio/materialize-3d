import { useEffect } from 'react'
import { create } from 'zustand'
import type { ChatView } from '../../sidecar/src/protocol'
import { newer } from '../studio/chatView'
import { useStudio } from '../studio/store'
import { useTauriEvent } from './useTauriEvent'

// Reconciliation and live chat events cover background designs. Opening a design can also
// reveal a login wait that started before the window was listening.
export const useLoginWaits = create<Record<string, { seq: number; parked: boolean }>>(() => ({}))

function remember(view: ChatView) {
  if (!newer(useLoginWaits.getState()[view.project]?.seq, view.seq)) return
  useLoginWaits.setState({ [view.project]: { seq: view.seq, parked: view.waiting?.kind === 'login' } })
}

export function useBuildWaits() {
  useEffect(() => {
    const stop = useStudio.subscribe(({ view }, before) => {
      if (view && view !== before.view) remember(view)
    })
    return () => {
      stop()
      useLoginWaits.setState({}, true)
    }
  }, [])
  useTauriEvent('sidecar://event', (event) => {
    if (event.type === 'ready') useLoginWaits.setState({}, true)
    if (event.type === 'chat') remember(event)
  })
}
