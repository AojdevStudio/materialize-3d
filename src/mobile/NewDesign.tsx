import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { CloseIcon } from './icons'
import type { Sender } from './outbox'
import type { PairedView } from './paired'
import { canStartDesign, errorText } from './remote'
import ReplyBox, { ReplyStatus } from './ReplyBox'
import { openSheet } from './sheet'

type Props = {
  view: PairedView
  start: () => Sender
  close: () => void
  open: (id: string) => void
}

function Draft({ sender, view }: { sender: Sender; view: PairedView }) {
  const composer = useRef<HTMLTextAreaElement>(null)
  const outbox = useSyncExternalStore(sender.subscribe, sender.outbox)
  useEffect(() => {
    const flush = () => sender.flush()
    document.addEventListener('visibilitychange', flush)
    return () => {
      document.removeEventListener('visibilitychange', flush)
      flush()
    }
  }, [sender])
  return (
    <>
      <ReplyStatus starting replies={sender.replies()} outbox={outbox} saved={false} remove={(index) => sender.removePicture(index)} />
      <ReplyBox composer={composer} sender={sender} outbox={outbox} link={view.link} writing={view.held}
        running={false} send={() => void sender.send(null)} />
    </>
  )
}

export default function NewDesign({ view, start, close, open }: Props) {
  const sheet = useRef<HTMLDialogElement>(null)
  const previous = useRef(view.created)
  const [support, setSupport] = useState<'available' | 'update' | { error: string }>()
  useEffect(() => openSheet(sheet.current), [])
  useEffect(() => {
    if (view.link !== 'connected') return
    let current = true
    canStartDesign().then(
      (allowed) => current && setSupport(allowed ? 'available' : 'update'),
      (error) => current && setSupport({ error: errorText(error) }),
    )
    return () => { current = false }
  }, [view.link, view.reconnects])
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
      {typeof support === 'object' && <p className="mobile-error" role="alert">{support.error}</p>}
      {support === 'available' && <Draft sender={start()} view={view} />}
      {!support && <p role="status">{view.link === 'offline' ? 'Wake your Mac and open Materialize 3D.' : 'Connecting'}</p>}
    </dialog>
  )
}
