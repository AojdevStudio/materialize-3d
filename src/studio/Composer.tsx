import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { pickFile } from '../lib/fileDialog'
import { Ideas } from './Start'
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

type Sheet = {
  close: () => void
  printer?: string
  hint: ReactNode
}

type ComposerProps = (
  | { place: 'start'; sheet: Sheet }
  | { place: 'chat' | 'change'; sheet?: never }
) & {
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
  /** Optional placeholder override for a specific project screen tab. */
  placeholder?: string
  /** The model picker, beside the send button. */
  picker: ReactNode
}

export function Composer({ place, sheet, text, onText, attachments, onAttach, onPaste, onRemove, onSend, onError, onStop, busy, running, locked, placeholder: customPlaceholder, picker }: ComposerProps) {
  const compact = place === 'change'
  const placeholder = customPlaceholder ?? (sheet ? 'Describe what you want to make'
    : !compact ? 'Reply, paste a link, or attach a file'
    : running ? 'Add something while it builds' : 'Ask for a change…')
  const prompt = useRef<HTMLTextAreaElement>(null)
  const [expanded, setExpanded] = useState(false)
  const options = useRef<HTMLButtonElement>(null)
  // In the sheet, Build options opens as another button in another place, so the keyboard's focus goes along with it.
  const moveFocus = useRef(false)
  useLayoutEffect(() => {
    if (moveFocus.current) options.current?.focus()
    moveFocus.current = false
  }, [expanded])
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

  const files = attachments.length > 0 && (
    <ul className="attachments" data-testid="attachments">
      {attachments.map((a, i) => (
        <li key={`${a.name}-${i}`}>
          {a.previewUrl && <img src={a.previewUrl} alt={a.name} />}
          {sheet ? <span><b>{a.name}</b>{a.previewUrl && 'Photo attached'}</span> : !a.previewUrl && <span>{a.name}</span>}
          <button type="button" aria-label={`Remove ${a.name}`} onClick={() => onRemove(i)}>×</button>
        </li>
      ))}
    </ul>
  )
  const field = (
    <textarea
      value={text}
      rows={sheet && empty ? 1 : 2}
      aria-label={placeholder}
      placeholder={locked ?? placeholder}
      ref={prompt}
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
  )
  if (sheet) {
    const suggest = (idea: string) => {
      onText(idea)
      prompt.current?.focus()
    }
    const pasteLink = async () => {
      try {
        const link = await navigator.clipboard.readText()
        const input = prompt.current
        if (!input) return
        const { value, selectionStart, selectionEnd } = input
        onText(value.slice(0, selectionStart) + link + value.slice(selectionEnd))
        input.focus()
      } catch (err) {
        if (prompt.current) onError(String(err))
      }
    }
    const optionsButton = (
      <button type="button" className="sheet-action options" ref={options} aria-expanded={expanded} aria-controls="build-options" onClick={() => {
        moveFocus.current = true
        setExpanded(!expanded)
      }}>
        Build options
        <svg width="15" height="15" viewBox="0 0 24 24" aria-hidden="true"><path d={expanded ? 'M6 15l6-6 6 6' : 'M6 9l6 6 6-6'} /></svg>
      </button>
    )
    const start = <button type="button" className="action primary" data-testid="send" disabled={off} onClick={onSend}>Start building</button>
    return (
      <div className="sheet-composer">
        <div className="sheet-input">
          {field}
          {empty && !locked && <p>Add sizes if you have them, or drop a photo, PDF, 3MF or STL anywhere here.</p>}
          <div className="sheet-tools">
            {files}
            <button type="button" className="sheet-action" onClick={pick} data-testid="attach">
              <svg width="17" height="17" viewBox="0 0 24 24" aria-hidden="true">
                <path d={attachments.length ? 'M12 4v16M4 12h16' : 'M20 12 11 21a6 6 0 0 1-8-8L14 2a4 4 0 0 1 6 6L9 19a2 2 0 0 1-3-3L16 6'} />
              </svg>
              {attachments.length ? 'Add file' : 'Attach file'}
            </button>
            <button type="button" className="sheet-action" onClick={pasteLink}>
              <svg width="17" height="17" viewBox="0 0 24 24" aria-hidden="true"><path d="M10 14a4 4 0 0 0 6 0l4-4a4 4 0 0 0-6-6l-1 1M14 10a4 4 0 0 0-6 0l-4 4a4 4 0 0 0 6 6l1-1" /></svg>
              Paste link
            </button>
            {!expanded && <>{optionsButton}{start}</>}
          </div>
        </div>
        <div id="build-options" hidden={!expanded}>
          <div className="options-title">{expanded && optionsButton}{sheet.printer && <span>For your {sheet.printer}</span>}</div>
          {picker}
          <p>The helper checks the lead’s work. Choose No helper to use one model.</p>
        </div>
        {sheet.hint}
        {expanded ? (
          <footer>
            <span>Return to start</span>
            <button type="button" className="action" onClick={sheet.close}>Cancel</button>
            {start}
          </footer>
        ) : empty && <Ideas onSuggest={suggest} />}
      </div>
    )
  }

  return (
    <div className={locked === undefined ? 'composer' : 'composer locked'}>
      {files}
      {field}
      <div className="composer-bar">
        <button type="button" className="attach" aria-label="Attach" onClick={pick} data-testid="attach">
          {compact ? (
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M8 12l7-7a4 4 0 0 1 6 6L11 21A6 6 0 0 1 3 12l10-10M17 9l-8 8a2 2 0 0 1-3-3l8-8" />
            </svg>
          ) : (
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="3" y="5" width="18" height="14" rx="3" />
              <circle cx="9" cy="10" r="1.6" />
              <path d="M4 17l5-4 4 3 3-2 4 3" />
            </svg>
          )}
          {!compact && 'Attach'}
        </button>
        {place !== 'chat' && (
          <button type="button" className="build-options" ref={options} aria-expanded={expanded} aria-controls="build-options" onClick={() => setExpanded(!expanded)}>
            <svg viewBox="0 0 24 24" width="18" height="18" stroke="currentColor" fill="none" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <path d="M3 7h3m6 0h9M3 17h9m6 0h3" />
              <circle cx="9" cy="7" r="3" /><circle cx="15" cy="17" r="3" />
            </svg>
            <span>Build options</span>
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
          <button type="button" className="primary" onClick={onSend} aria-label="Send" data-testid="send" disabled={off}>
            {!compact && 'Send'}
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

export function NewDesignSheet({ children, close, inert }: { children: ReactNode; close: () => void; inert: boolean }) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    dialog.querySelector('textarea')?.focus()
    return () => dialog.close()
  }, [])
  return (
    <dialog ref={ref} inert={inert} className="new-sheet" aria-labelledby="new-design-title" onCancel={close}
      onKeyDown={event => {
        const dialog = event.currentTarget
        if (event.key === 'Escape' && dialog.querySelector('[role="menu"]')) event.preventDefault()
        if (event.key !== 'Tab') return
        const controls = [...dialog.querySelectorAll<HTMLElement>('button, textarea, input, select, a[href]')]
          .filter(el => !el.matches(':disabled') && el.getClientRects().length > 0)
        const first = controls[0]
        const last = controls[controls.length - 1]
        if (event.target === (event.shiftKey ? first : last)) {
          event.preventDefault()
          ;(event.shiftKey ? last : first).focus()
        }
      }}>
      <header>
        <h2 id="new-design-title">New design</h2>
        <button type="button" onClick={close}>Esc to close</button>
      </header>
      {children}
    </dialog>
  )
}
