import { useContext, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react'
import { START } from '../../sidecar/src/protocol'
import { extensionOf } from '../../sidecar/src/fileKinds'
import { DemoBanner } from './DemoGuide'
import { CheckIcon, standingIcons } from './icons'
import { deviceName } from './live'
import { canSend, type Link, type LocalReply, type Outbox, type Sender } from './outbox'
import type { Picture } from './remote'
import './ReplyBox.css'

/** A picture the person picked, as the computer's draft route takes it. A name the computer would refuse is replaced. */
async function readPicture(file: File, taken: Picture[]): Promise<Picture> {
  const url = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error ?? new Error('This device could not read the picture.'))
    reader.readAsDataURL(file)
  })
  const ext = /\.[A-Za-z0-9]{1,5}$/.exec(file.name)?.[0] ?? '.jpg'
  const usable = /^[^./][^/]*$/.test(file.name) && !taken.some((p) => p.name === file.name)
  return { name: usable ? file.name : `photo-${taken.length + 1}${ext}`, data: url.slice(url.indexOf(',') + 1) }
}

export function ReplyStatus({ starting, replies, outbox, saved, remove, print }: {
  starting?: boolean
  replies: LocalReply[]
  outbox: Outbox
  saved: boolean
  remove: (index: number) => void
  print?: () => void
}) {
  const demo = useContext(DemoBanner)
  const uncertain = outbox.kind === 'checking' || outbox.kind === 'unconfirmed' ? outbox.rev : undefined
  const photos = outbox.kind === 'draft' ? outbox.message.pictures : []
  return (
    <>
      {replies.map(({ text, photos, rev }) => (
        <div className="msg-user" key={rev ?? 'sending'}>
          {photos.length > 0 && <ul className="msg-files">{photos.map((file, i) => <li key={i}>{file}</li>)}</ul>}
          {text && <div className="bubble">{text}</div>}
          {!demo && rev !== uncertain && (
            <span className="reply-sending" role="status">{standingIcons.progress}Sending to your Mac</span>
          )}
        </div>
      ))}
      {print && (
        <div className="print-request">
          <strong>Happy with it?</strong>
          <button type="button" className="mobile-secondary" onClick={print}>
            <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
              <path d="M2 6l8-4 8 4-8 4zM2 10l8 4 8-4M2 14l8 4 8-4" />
            </svg>
            Make the print file
          </button>
        </div>
      )}
      {!starting && photos.length > 0 && (
        <div className="mobile-pictures">
          <ul>
            {photos.map((photo, index) => (
              <li key={index}>
                <img src={`data:image/${extensionOf(photo.name) === 'png' ? 'png' : 'jpeg'};base64,${photo.data}`} alt={photo.name} id={`photo-${index}`} />
                <button type="button" className="mobile-link" aria-describedby={`photo-${index}`} onClick={() => remove(index)}>Remove photo</button>
              </li>
            ))}
          </ul>
          <p>{photos.length} {photos.length === 1 ? 'photo' : 'photos'} attached</p>
          {!demo && <p>Your photo goes to your Mac when you send the reply.</p>}
        </div>
      )}
      {saved && (
        <div className="reply-saved" role="status">
          <span><CheckIcon />Reply saved on this {deviceName()}</span>
          Send it when your Mac is back.
        </div>
      )}
      {outbox.kind === 'draft' && outbox.mayHaveArrived && (
        <p className="mobile-error">This may have reached your Mac before you paired again. Check the chat before you send it.</p>
      )}
      {outbox.kind === 'draft' && outbox.refused && <p className="mobile-error" role="alert">{outbox.refused}</p>}
    </>
  )
}

export default function ReplyBox({ composer, sender, outbox, link, writing, running, send, stop }: {
  stop?: ReactNode
  composer: RefObject<HTMLTextAreaElement | null>
  sender: Sender
  outbox: Outbox
  link: Link
  writing: boolean
  running: boolean
  send: () => void
}) {
  const file = useRef<HTMLInputElement>(null)
  const starting = sender.project === START
  const strip = useRef<HTMLDivElement>(null)
  const count = starting && outbox.kind === 'draft' ? outbox.message.pictures.length : 0
  useLayoutEffect(() => {
    if (strip.current) strip.current.scrollLeft = strip.current.scrollWidth
  }, [count])
  const prompt = starting ? 'What are we making?' : stop ? 'Add something while it builds' : 'Ask for a change'
  if (outbox.kind === 'loading' || (starting && outbox.kind === 'sending')) return null
  if (outbox.kind === 'broken') return (
    <p className="mobile-error">
      {outbox.detail} <button type="button" className="mobile-link" onClick={sender.reload}>Try again</button>
    </p>
  )
  if (outbox.kind === 'unconfirmed' || outbox.kind === 'checking') return (
    <div className="reply-delivery" role="status">
      {starting ? (
        <strong>{outbox.kind === 'checking' ? 'Checking delivery' : 'Your Mac did not answer.'}</strong>
      ) : (
        <>
          <strong>Did your reply arrive?</strong>
          <p>Your Mac didn't confirm the reply. The app checks when it reconnects, and won't send it twice.</p>
        </>
      )}
      {outbox.refused && <details><summary>Details</summary>{outbox.refused}</details>}
      {link === 'connected' && (
        <button type="button" className="mobile-primary" onClick={sender.settle} disabled={outbox.kind === 'checking'}>
          {outbox.kind === 'checking' ? 'Checking delivery' : 'Check delivery'}
        </button>
      )}
    </div>
  )
  const editable = outbox.kind === 'draft'
  return (
    <form className="composer" onSubmit={(event) => {
      event.preventDefault()
      send()
    }}>
      <textarea ref={composer} value={editable ? outbox.message.text : ''} rows={starting ? 3 : 1} placeholder={prompt}
        aria-label={prompt} disabled={!editable} onChange={(event) => sender.write(event.target.value)} />
      {starting && editable && outbox.message.pictures.length > 0 && (
        <div className="start-photos" ref={strip}>
          {outbox.message.pictures.map((picture, index) => (
            <button key={index} type="button" aria-label="Remove photo" aria-describedby={`start-photo-${index}`}
              onClick={() => sender.removePicture(index)}>
              <img id={`start-photo-${index}`} alt={picture.name}
                src={`data:image/${extensionOf(picture.name) === 'png' ? 'png' : 'jpeg'};base64,${picture.data}`} />
              <span aria-hidden="true">×</span>
            </button>
          ))}
        </div>
      )}
      <div className="composer-bar">
        <button type="button" className="mobile-link attach" disabled={!editable} onClick={() => file.current?.click()}>
          <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
            <path d="M11 3H3v14h14v-7M3 15l5-5 3 3 2-2 4 4M16 1v7M13 4h6" /><circle cx="7" cy="7" r="1" />
          </svg>
          {starting ? (count > 1 ? `Photo (${count})` : 'Photo') : editable && outbox.message.pictures.length ? 'Add another' : 'Add photo'}
        </button>
        <input ref={file} type="file" accept="image/*" className="mobile-picker" tabIndex={-1} aria-hidden="true"
          aria-label="Choose photo" disabled={!editable} onChange={(event) => {
            const picked = event.target.files?.[0]
            event.target.value = ''
            if (picked) void sender.addPicture(readPicture(picked, outbox.message.pictures))
          }} />
        {stop || <button type="submit" className="mobile-primary" disabled={!canSend(link, outbox, running) || writing}>
          {starting ? <>Start<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 19V5M6 11l6-6 6 6" /></svg></> : 'Send reply'}
        </button>}
      </div>
    </form>
  )
}
