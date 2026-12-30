import { useRef, useState, type ReactNode } from 'react'
import { pickFile } from '../lib/fileDialog'
import { fileName } from './files'

/**
 * A file waiting to go with the next message: a file on disk, so a draft can keep it. A pasted picture is first kept
 * in a file of the sidecar's, and shows its preview while the window has it.
 */
export type Attachment = { name: string; path: string; previewUrl?: string }

export const savedAttachment = (path: string): Attachment => ({ name: fileName(path), path })

/** A picture pasted into the composer, before it is kept in a file. */
export type PastedPicture = { name: string; file: File }

/** Frees a pasted picture's preview once the person removes it. */
export function releaseAttachment(attachment: Attachment): void {
  if (attachment.previewUrl !== undefined) URL.revokeObjectURL(attachment.previewUrl)
}

/** What the composer says on the start screen and in a chat. */
const PLACES = {
  start: { placeholder: 'Describe the part, paste a link, or attach a file', hint: 'Photo, PDF, 3MF, STL', sendLabel: 'Start' },
  designs: { placeholder: 'What should we make?', hint: 'Photo, PDF, 3MF, STL', sendLabel: 'Start' },
  chat: { placeholder: 'Reply, paste a link, or attach a file', hint: undefined, sendLabel: 'Send' },
  print: { placeholder: 'Change something first?', hint: undefined, sendLabel: 'Send' },
  change: { placeholder: 'What should change?', hint: undefined, sendLabel: 'Send' },
}

interface ComposerProps {
  place: keyof typeof PLACES
  focusPrompt?: boolean
  text: string
  onText: (text: string) => void
  attachments: Attachment[]
  onAttach: (selection: Promise<string | null>) => void
  /** Pictures pasted into the composer, with their previews, for the screen they were pasted on to keep. */
  onPaste: (pictures: PastedPicture[]) => void
  onRemove: (index: number) => void
  /** Sends the text and files. The owner clears them only once the send succeeds. */
  onSend: () => void
  onError: (message: string) => void
  onStop?: () => void
  /** A turn runs or a send is still being set up, so Send waits. */
  busy: boolean
  running: boolean
  /** Why Send stays off until setup fixes something. The composer says it in place of the placeholder. */
  locked?: string
  /** The model picker, beside the send button. */
  picker: ReactNode
}

export function Composer({ place, focusPrompt, text, onText, attachments, onAttach, onPaste, onRemove, onSend, onError, onStop, busy, running, locked, picker }: ComposerProps) {
  const { hint, sendLabel } = PLACES[place]
  const placeholder = place === 'change' && running ? 'Add something while it builds' : PLACES[place].placeholder
  const compact = place === 'designs' || place === 'change' || place === 'print'
  const [expanded, setExpanded] = useState(false)
  const options = useRef<HTMLButtonElement>(null)
  const empty = !text.trim() && attachments.length === 0
  const off = empty || busy || locked !== undefined

  const paste = (event: React.ClipboardEvent) => {
    const pictures = [...event.clipboardData.files].filter((f) => f.type.startsWith('image/'))
    if (pictures.length === 0) return
    event.preventDefault()
    // Handed over at once, before any wait, so the pictures stay with the screen they were pasted on.
    onPaste(
      pictures.map((file, i) => ({
        name: file.name && file.name !== 'image.png' ? file.name : `pasted-${Date.now()}-${i}.${file.type.split('/')[1] ?? 'png'}`,
        file,
      })),
    )
  }

  // Any file: a photo, a PDF, a 3MF, an STL, or anything else the agent can read.
  const pick = () => {
    onAttach(pickFile().catch((err: unknown) => {
      onError(String(err))
      return null
    }))
  }

  return (
    <div className={locked === undefined ? 'composer' : 'composer locked'}>
      {attachments.length > 0 && (
        <ul className="attachments" data-testid="attachments">
          {attachments.map((a, i) => (
            <li key={`${a.name}-${i}`}>
              {a.previewUrl !== undefined ? <img src={a.previewUrl} alt={a.name} /> : <span>{a.name}</span>}
              <button type="button" aria-label={`Remove ${a.name}`} onClick={() => onRemove(i)}>×</button>
            </li>
          ))}
        </ul>
      )}
      <textarea
        value={text}
        rows={2}
        aria-label={placeholder}
        placeholder={locked ?? placeholder}
        autoFocus={focusPrompt ?? place === 'start'}
        data-testid="prompt"
        onChange={(e) => onText(e.target.value)}
        onPaste={paste}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault()
            if (!off) onSend()
          }
        }}
      />
      <div className="composer-bar">
        <button type="button" className="attach" aria-label="Attach" onClick={pick} data-testid="attach">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="3" y="5" width="18" height="14" rx="3" />
            <circle cx="9" cy="10" r="1.6" />
            <path d="M4 17l5-4 4 3 3-2 4 3" />
          </svg>
          {!compact && 'Attach'}
        </button>
        {hint !== undefined && <span className="composer-hint">{hint}</span>}
        {place !== 'chat' && (
          <button type="button" className="build-options" ref={options} aria-expanded={expanded} aria-controls="build-options" onClick={() => setExpanded(!expanded)}>
            <svg viewBox="0 0 24 24" width="18" height="18" stroke="currentColor" fill="none" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <path d="M3 7h3m6 0h9M3 17h9m6 0h3" />
              <circle cx="9" cy="7" r="3" /><circle cx="15" cy="17" r="3" />
            </svg>
            Build options
          </button>
        )}
        <span className="spacer" />
        {place === 'chat' && picker}
        {running && onStop ? (
          <button type="button" className="primary stop" onClick={onStop} data-testid="stop">
            <svg viewBox="0 0 10 10" width={10} height={10} aria-hidden="true">
              <rect width={10} height={10} rx={2} fill="currentColor" />
            </svg>
            <span>Stop</span>
          </button>
        ) : (
          <button type="button" className="primary" onClick={onSend} aria-label={sendLabel} data-testid="send" disabled={off}>
            {!compact && sendLabel}
            {place !== 'chat' && (
              <svg viewBox="0 0 24 24" width="20" height="20" stroke="currentColor" fill="none" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M12 20V4m-7 7 7-7 7 7" />
              </svg>
            )}
          </button>
        )}
      </div>
      {place !== 'chat' && (
        <div id="build-options" hidden={!expanded} onKeyDown={(event) => {
          if (event.key !== 'Escape' || event.currentTarget.querySelector('[role="menu"]')) return
          setExpanded(false)
          options.current?.focus()
        }}>
          {picker}
        </div>
      )}
    </div>
  )
}
