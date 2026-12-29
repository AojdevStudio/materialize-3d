import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { CloseIcon } from './icons'
import type { Sender } from './outbox'
import type { PairedView } from './paired'
import { canStartDesign, errorText } from './remote'
import ReplyBox, { ReplyStatus } from './ReplyBox'
import { openSheet } from './sheet'

type Props = {
  view: PairedView
  refresh: () => void
  start: () => Sender
  close: () => void
  open: (id: string) => void
}

function Draft({ sender, view, ready }: { sender: Sender; view: PairedView; ready: boolean }) {
  const composer = useRef<HTMLTextAreaElement>(null)
  const replies = useSyncExternalStore(sender.subscribe, sender.replies)
  const outbox = useSyncExternalStore(sender.subscribe, sender.outbox)
  useEffect(() => {
    const flush = () => {
      if (document.visibilityState === 'hidden') sender.flush()
    }
    document.addEventListener('visibilitychange', flush)
    return () => {
      document.removeEventListener('visibilitychange', flush)
      sender.flush()
    }
  }, [sender])
  return (
    <>
      <ReplyStatus starting replies={replies} outbox={outbox} saved={false} remove={(index) => sender.removePicture(index)} />
      <ReplyBox composer={composer} sender={sender} outbox={outbox} link={ready ? view.link : 'connecting'} writing={view.held}
        running={false} send={() => { if (ready && !view.held) void sender.send(null) }} />
    </>
  )
}

export default function NewDesign({ view, refresh, start, close, open }: Props) {
  const sheet = useRef<HTMLDialogElement>(null)
  const sender = start()
  const [attempt, retry] = useState(0)
  const previous = useRef(view.created)
  const [support, setSupport] = useState<'available' | 'update' | { error: string }>()
  useEffect(() => openSheet(sheet.current), [])
  useEffect(() => {
    setSupport(undefined)
    sender.link('connecting')
    if (view.link !== 'connected') return
    let current = true
    canStartDesign().then(
      (allowed) => {
        if (!current) return
        setSupport(allowed ? 'available' : 'update')
        if (allowed) sender.link('connected')
      },
      (error) => current && setSupport({ error: errorText(error) }),
    )
    return () => { current = false }
  }, [view.link, view.reconnects, attempt, sender])
  useEffect(() => {
    if (view.created && view.created !== previous.current) open(view.created)
  }, [view.created, open])
  return (
    <dialog ref={sheet} className="mobile-sheet new-design" aria-labelledby="new-title" onClose={close}>
      <div className="design-bar">
        <button type="button" aria-label="Close" onClick={close}><CloseIcon /></button>
        <h2 id="new-title">What do you need?</h2>
      </div>
      {support === 'update' && <p>Update Materialize 3D on your Mac to start designs here.</p>}
      {typeof support === 'object' && (
        <p className="mobile-error" role="alert">
          {support.error}{' '}
          <button type="button" className="mobile-link" onClick={() => retry(attempt + 1)}>Try again</button>
        </p>
      )}
      {support === 'available' && view.held && view.error && (
        <p className="mobile-error" role="alert">
          {view.error}{' '}
          <button type="button" className="mobile-link" onClick={refresh} disabled={view.reading}>Load again</button>
        </p>
      )}
      {support !== 'update' && <Draft sender={sender} view={view} ready={support === 'available'} />}
      {!support && <p role="status">{view.link === 'offline' ? 'Wake your Mac and open Materialize 3D.' : 'Connecting'}</p>}
    </dialog>
  )
}
