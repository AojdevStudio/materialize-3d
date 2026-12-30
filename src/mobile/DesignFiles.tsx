import { useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { isPrintFile } from '../../sidecar/src/fileKinds'
import type { ModelFile } from '../../sidecar/src/protocol'
import { fileName, formatSize } from '../studio/files'
import type { ModelCopy } from '../studio/ModelView'
import { DemoBanner } from './DemoGuide'
import { when } from './designs'
import { BackIcon, CloseIcon, FilesIcon, ModelIcon, NextIcon, PrintIcon, ShareIcon } from './icons'
import { useSession } from './live'
import { remoteJson } from './remote'
import { openSheet } from './sheet'
import './DesignFiles.css'

/** Said wherever a file needs the computer while the link is down, in the design menu's words. */
export const AWAY = 'Mac offline. Its files come back when your Mac does.'

export function sameFile(a: ModelFile, b: ModelFile | undefined) {
  return a.rel === b?.rel && a.modifiedMs === b.modifiedMs && a.size === b.size
}

function label(file: Pick<ModelFile, 'rel'>, files: Pick<ModelFile, 'rel'>[]) {
  const name = fileName(file.rel)
  return files.some((other) => other.rel !== file.rel && fileName(other.rel) === name) ? file.rel : name
}

/** The two groups the phone shows a design's files in. A 3MF the person attached is one of the models. */
const grouped = (files: ModelFile[]) => ({
  prints: files.filter((file) => isPrintFile(file.rel)),
  models: files.filter((file) => !isPrintFile(file.rel)),
})

export function FileActions({ files, browse, share }: { files: ModelFile[]; browse: () => void; share?: () => void }) {
  const { prints, models } = grouped(files)
  const count = (n: number, noun: string) => n ? `${n} ${noun}${n === 1 ? '' : 's'}` : ''
  const detail = [count(models.length, 'model'), count(prints.length, 'print file')].filter(Boolean).join(' and ') || 'None yet'
  return (
    <>
      <button type="button" className="ai-row" aria-label="View files" aria-describedby="menu-files" onClick={browse}>
        <FilesIcon /><span><strong>View files</strong><small id="menu-files">{detail}</small></span><NextIcon />
      </button>
      {share && (
        <button type="button" className="ai-row" aria-label="Share the model" aria-describedby="menu-share" onClick={share}>
          <ShareIcon /><span><strong>Share the model</strong><small id="menu-share">Save a copy or send it</small></span><NextIcon />
        </button>
      )}
    </>
  )
}

function FileSheet({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => openSheet(dialog.current), [])
  // The arrow or cross a person sees is the name VoiceOver reads.
  const cross = title === 'Share model'
  return (
    <dialog ref={dialog} className="design-menu file-sheet" aria-label={title} onClose={close}>
      <header>
        <button type="button" className="mobile-back" aria-label={cross ? 'Close' : 'Back'} onClick={close}>
          {cross ? <CloseIcon /> : <BackIcon />}
        </button>
        <h2>{title}</h2>
      </header>
      <section aria-label={title}>{children}</section>
    </dialog>
  )
}

export function DesignFiles({ title, standing, banner, files, error, loading, gone, reload, open, close }: {
  title: string
  standing: ReactNode
  banner: ReactNode
  files: ModelFile[]
  error: string | null
  loading: boolean
  /** The file the person picked that the computer no longer has. */
  gone?: string
  reload: () => void
  open: (file: ModelFile) => void
  close: () => void
}) {
  const away = useSession().link === 'offline'
  const now = Date.now()
  // A file that is gone still counts for names, so one left with the same name does not pass for it.
  const named = gone === undefined ? files : [...files, { rel: gone }]
  const { prints, models } = grouped(files)
  const group = (rows: ModelFile[]) => {
    if (!rows.length) return null
    const print = rows === prints
    // The sample print bundles every STL here. A Mac's file list makes no such promise.
    const parts = banner && print ? models.length : 0
    return (
      <>
        <h4>{print ? 'Print file' : 'Models'}</h4>
        {rows.map((file, i) => {
          const detail = `file-${print ? 'print' : 'model'}-${i}`
          const name = label(file, named)
          return (
            <button type="button" className="ai-row" key={file.rel} aria-label={name} aria-describedby={detail} onClick={() => open(file)}>
              {print ? <PrintIcon /> : <ModelIcon />}
              <span><strong>{name}</strong><small id={detail}>{parts > 1 && `${parts} parts · `}{formatSize(file.size)} · {when(file.modifiedMs, now)}</small></span>
              <NextIcon />
            </button>
          )
        })}
      </>
    )
  }
  return (
    <FileSheet title="Files" close={close}>
      {banner}
      <h3>{title}</h3>
      {standing}
      {gone !== undefined && <p role="status">{label({ rel: gone }, files)} is no longer on your Mac.</p>}
      {away ? <p role="status">{AWAY}</p> : error && <div role="alert">{error} <button type="button" className="mobile-link" onClick={reload}>Reload files</button></div>}
      {loading ? <p role="status">Loading the model files</p> : (
        <>
          {group(prints)}
          {group(models)}
          {!files.length && !error && <p>No model in this chat yet.</p>}
          {!banner && prints.length > 0 && <p>Open the print file on your Mac to print.</p>}
        </>
      )}
    </FileSheet>
  )
}

type Recovery = { choose: () => void; reload: () => void; chat: () => void }

export function FileProblem({ large, choose, reload, chat, gone }: Recovery & { large?: boolean; gone?: () => void }) {
  useEffect(() => gone, [])
  // A file too large to show stays so with the link up. Any other failure with the link down is the link's.
  const away = useSession().link === 'offline' && !large
  const banner = useContext(DemoBanner)
  return (
    <FileSheet title="Model preview" close={chat}>
      {banner}
      <div className="file-warning"><ModelIcon /></div>
      <h3>{large ? 'This model is over 64 MB' : away ? 'Mac offline' : 'Can’t open the model'}</h3>
      <p>{large
        ? 'Open it in Materialize 3D on your Mac, or choose a smaller file. You can still read and reply in this chat.'
        : away ? 'The files come back when your Mac does.'
        : banner ? 'This device could not draw it. You can still read the chat.'
        : 'The file may have changed on your Mac. Reload the list to see the latest files.'}</p>
      <div className="file-actions">
        {!away && <button type="button" className="mobile-primary" onClick={large ? choose : reload}>{large ? 'Choose another file' : 'Reload files'}</button>}
        <button type="button" className="mobile-secondary" onClick={chat}>Return to chat</button>
      </div>
    </FileSheet>
  )
}

export function ShareModel({ path, files, selected, copy, close, ...recovery }: Recovery & {
  path: string
  files: ModelFile[]
  selected: ModelFile
  copy: ModelCopy
  close: () => void
}) {
  const { link, reconnects } = useSession()
  // An answer counts only for the connection that gave it: the Mac may replace a file while the link is down. It also
  // counts for one file list, and until the next share sheet closes, since the Mac may replace a file without news of it.
  const [check, setCheck] = useState<{ on: number; files: ModelFile[]; tries: number; answer: 'same' | 'changed' | 'none' }>()
  const [tries, setTries] = useState(0)
  const answer = check?.on === reconnects && check.files === files && check.tries === tries ? check.answer : undefined
  // While it is asked again, the button stays where it was, off.
  const offered = check?.on === reconnects && check.answer === 'same'
  const [sending, setSending] = useState(false)
  // Set within the tap, so a second tap that lands before the screen draws again opens no second sheet.
  const inSheet = useRef(false)
  const [error, setError] = useState<string>()
  // Check the listing before the tap. iOS needs the share call in the tap itself.
  useEffect(() => {
    if (link !== 'connected') return
    let active = true
    const asked = { on: reconnects, files, tries }
    remoteJson<ModelFile[]>(path).then(
      (list) => active && setCheck({ ...asked, answer: list.some((file) => sameFile(selected, file)) ? 'same' : 'changed' }),
      () => active && setCheck({ ...asked, answer: 'none' }),
    )
    return () => { active = false }
  }, [path, selected, files, link, reconnects, tries])

  if (link === 'offline' || answer === 'changed' || copy === 'failed') return <FileProblem {...recovery} />

  const send = async (file: File) => {
    if (inSheet.current) return
    inSheet.current = true
    setError(undefined)
    setSending(true)
    try {
      const data = { files: [file] }
      if (!navigator.share || (navigator.canShare && !navigator.canShare(data))) {
        setError('This device can’t share this type of file. Choose another file or share it from your Mac.')
        return
      }
      await navigator.share(data)
    } catch (err) {
      if (!(err instanceof Error && err.name === 'AbortError')) {
        const reason = err instanceof Error && err.message ? err.message : 'The share sheet didn’t open.'
        setError(`Couldn’t share this copy. ${reason}`)
      }
    } finally {
      inSheet.current = false
      setSending(false)
      // The sheet has closed, shared or not. The next tap needs a new answer, since none can be asked for inside it.
      setTries((n) => n + 1)
    }
  }
  return (
    <FileSheet title="Share model" close={close}>
      <div className="file-picture"><ModelIcon /></div>
      <h3 className="file-name">{label(selected, files)}</h3>
      <div className="file-size-line">
        {copy !== 'loading' && copy.line && `${copy.line} · `}{formatSize(copy === 'loading' ? selected.size : copy.file.size)}
      </div>
      <p>Save a copy to Files or share it with an app you choose. Check the print settings on your Mac before printing.</p>
      <p className="file-size-line">This copy won’t include later changes on your Mac.</p>
      <div className="file-actions">
        {error && <div role="alert">{error}</div>}
        {answer === 'none' ? (
          <>
            <div role="alert">Couldn’t check this file with your Mac.</div>
            <button type="button" className="mobile-primary" onClick={() => {
              setCheck(undefined)
              setTries((n) => n + 1)
            }}>Try again</button>
          </>
        ) : offered && copy !== 'loading' ? (
          <button type="button" className="mobile-primary" disabled={sending || answer !== 'same'} onClick={() => send(copy.file)}>
            <ShareIcon /> Share a copy
          </button>
        ) : <div role="status">Preparing your copy…</div>}
        <button type="button" className="mobile-secondary" onClick={recovery.choose}><FilesIcon /> Choose another file</button>
      </div>
    </FileSheet>
  )
}

export function LoadForShare({ file, files, wait, load, close, choose }: {
  file: ModelFile
  files: ModelFile[]
  /** Why the file cannot be asked for now, said in place of the button. */
  wait?: string
  load: () => void
  close: () => void
  choose: () => void
}) {
  return (
    <FileSheet title="Share model" close={close}>
      <h3 className="file-name">{label(file, files)}</h3>
      <p>{formatSize(file.size)}</p>
      <div className="file-actions">
        {wait ? <div role="status">{wait}</div> : <button type="button" className="mobile-primary" onClick={load}>Load the model</button>}
        <button type="button" className="mobile-secondary" onClick={choose}>Choose another file</button>
      </div>
    </FileSheet>
  )
}
