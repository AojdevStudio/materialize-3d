import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { ModelFile } from '../../sidecar/src/protocol'
import { fileName, formatSize, is3mf } from '../studio/files'
import type { ModelCopy } from '../studio/ModelView'
import { when } from './designs'
import { BackIcon, CloseIcon, FilesIcon, ModelIcon, NextIcon, PrintIcon, ShareIcon } from './icons'
import { remoteJson } from './remote'
import './DesignFiles.css'

export function sameFile(a: ModelFile, b: ModelFile | undefined) {
  return a.rel === b?.rel && a.modifiedMs === b.modifiedMs && a.size === b.size
}

function label(file: ModelFile, files: ModelFile[]) {
  const name = fileName(file.rel)
  return files.some((other) => other.rel !== file.rel && fileName(other.rel) === name) ? file.rel : name
}

export function FileActions({ files, browse, share }: { files: ModelFile[]; browse: () => void; share?: () => void }) {
  const prints = files.filter((file) => is3mf(file.rel)).length
  const models = files.length - prints
  const count = (n: number, noun: string) => n ? `${n} ${noun}${n === 1 ? '' : 's'}` : ''
  const detail = [count(models, 'model'), count(prints, 'print file')].filter(Boolean).join(' and ')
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
  useLayoutEffect(() => {
    dialog.current?.showModal()
  }, [])
  const back = title === 'Files'
  return (
    <dialog ref={dialog} className="design-menu file-sheet" aria-label={title} onClose={close}>
      <header>
        <button type="button" className="mobile-back" aria-label={back ? 'Back' : 'Close'} onClick={close}>
          {title === 'Share model' ? <CloseIcon /> : <BackIcon />}
        </button>
        <h2>{title}</h2>
      </header>
      <section aria-label={title}>{children}</section>
    </dialog>
  )
}

export function DesignFiles({ title, standing, banner, files, error, loading, reload, open, close }: {
  title: string
  standing: ReactNode
  banner: ReactNode
  files: ModelFile[]
  error: string | null
  loading: boolean
  reload: () => void
  open: (file: ModelFile) => void
  close: () => void
}) {
  const now = Date.now()
  const group = (print: boolean) => {
    const rows = files.filter((file) => is3mf(file.rel) === print)
    if (!rows.length) return null
    return (
      <>
        <h4>{print ? 'Print file' : 'Models'}</h4>
        {rows.map((file, i) => {
          const detail = `file-${print ? 'print' : 'model'}-${i}`
          const name = label(file, files)
          return (
            <button type="button" className="ai-row" key={file.rel} aria-label={name} aria-describedby={detail} onClick={() => open(file)}>
              {print ? <PrintIcon /> : <ModelIcon />}
              <span><strong>{name}</strong><small id={detail}>{formatSize(file.size)} · {when(file.modifiedMs, now)}</small></span>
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
      {error && <div role="alert">{error} <button type="button" className="mobile-link" onClick={reload}>Reload files</button></div>}
      {loading ? <p role="status">Loading the model files</p> : (
        <>
          {group(true)}
          {group(false)}
          {!files.length && !error && <p>No model in this chat yet.</p>}
          {!banner && files.some((file) => is3mf(file.rel)) && <p>Open the print file on your Mac to print.</p>}
        </>
      )}
    </FileSheet>
  )
}

type Recovery = { choose: () => void; reload: () => void; chat: () => void }

export function FileProblem({ large, choose, reload, chat }: Recovery & { large?: boolean }) {
  return (
    <FileSheet title="Model preview" close={chat}>
      <div className="file-warning"><ModelIcon /></div>
      <h3>{large ? 'This model is over 64 MB' : 'Can’t open the model'}</h3>
      <p>{large
        ? 'Open it in Materialize 3D on your Mac, or choose a smaller file. You can still read and reply in this chat.'
        : 'The file may have changed on your Mac. Reload the list to see the latest files.'}</p>
      <div className="file-actions">
        <button type="button" className="mobile-primary" onClick={large ? choose : reload}>{large ? 'Choose another file' : 'Reload files'}</button>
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
  const [current, setCurrent] = useState<boolean>()
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string>()
  // Check the listing before the tap. iOS needs the share call in the tap itself.
  useEffect(() => {
    let active = true
    remoteJson<ModelFile[]>(path).then(
      (list) => active && setCurrent(list.some((file) => sameFile(selected, file))),
      () => active && setCurrent(false),
    )
    return () => { active = false }
  }, [path, selected])

  if (current === false || copy === 'failed') return <FileProblem {...recovery} />

  const send = async (file: File) => {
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
      setSending(false)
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
        {current && copy !== 'loading' ? (
          <button type="button" className="mobile-primary" disabled={sending} onClick={() => send(copy.file)}>
            <ShareIcon /> Share a copy
          </button>
        ) : <div role="status">Preparing your copy…</div>}
        <button type="button" className="mobile-secondary" onClick={recovery.choose}><FilesIcon /> Choose another file</button>
      </div>
    </FileSheet>
  )
}

export function LoadForShare({ file, load, close, choose }: { file: ModelFile; load: () => void; close: () => void; choose: () => void }) {
  return (
    <FileSheet title="Share model" close={close}>
      <h3 className="file-name">{file.rel}</h3>
      <p>{formatSize(file.size)}</p>
      <div className="file-actions">
        <button type="button" className="mobile-primary" onClick={load}>Load the model</button>
        <button type="button" className="mobile-secondary" onClick={choose}>Choose another file</button>
      </div>
    </FileSheet>
  )
}
