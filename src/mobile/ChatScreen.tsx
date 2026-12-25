import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { flushSync } from 'react-dom'
import { extensionOf, isAgentFile } from '../../sidecar/src/fileKinds'
import type { ChatView as SavedChat, MobileChat, MobileChatView, ModelChoice, ModelFile, ModelOption, NamedModel } from '../../sidecar/src/protocol'
import { ComputerModelNames } from '../studio/ModelName'
import DesignMenu, { type MenuPage } from './DesignMenu'
import ModelView from '../studio/ModelView'
import { openChat, type OpenChat } from '../studio/openChat'
import { buildChat } from '../studio/transcript'
import Messages from './Messages'
import { conversation, stepWords } from './conversation'
import ViewerTools from './ViewerTools'
import { standingLine, standingOf } from './designs'
import { BackIcon, CloseIcon, ModelIcon, standingIcons } from './icons'
import { linkLine, useSession } from './live'
import { canSend, type Outbox } from './outbox'
import { modelReadsStopper, PREVIEW_LIMIT, remoteJson, remoteUrl, type Picture } from './remote'

/** The models a chat's next message runs with: its lead, and its helper or null for none. */
export type Roles = { lead: ModelChoice; helper: ModelChoice | null }

const MB = 1024 * 1024
const AUTO_LOAD_LIMIT = 10 * MB

const chatPath = (project: string) => `/api/v1/chats/${encodeURIComponent(project)}`
/** Whether this device can show the file: the bridge refuses an answer larger than this, so a larger one is not fetched. */
const fits = (file: ModelFile) => file.size <= PREVIEW_LIMIT

/**
 * The model file a chat shows, from its files newest first: the one the person chose while it is listed, or else the
 * agent's newest that this device can show, as the desktop's Model view shows the agent's (`isAgentFile`). The
 * person's own files in `refs/` stay listed, and are shown only while the agent has made none.
 */
function shownModel(files: ModelFile[], chosen: string | null): ModelFile | undefined {
  const picked = files.find((f) => f.rel === chosen)
  if (picked !== undefined) return picked
  const agents = files.filter((f) => isAgentFile(f.rel))
  const from = agents.length > 0 ? agents : files
  return from.find(fits) ?? from[0]
}

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err))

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

/**
 * The shared viewer, with its download tied to it: when the viewer goes away (another chat, Designs, or a file too large
 * to show), Rust stops the download it started. A newer model read replaces the last one in Rust on its own.
 */
function RemoteModelView({ url, ext, full, title, ask }: { url: string; ext: string; full: boolean; title: string; ask: () => void }) {
  useEffect(() => modelReadsStopper(), [])
  // A new file gets a new viewer, which starts from its first angle, while the download stays tied to this one.
  return <ModelView key={url} url={url} ext={ext} retry mobile={{ full, tools: (view) => <ViewerTools view={view} title={title} ask={ask} /> }} />
}

const OUTBOX_NOTE: Partial<Record<Outbox['kind'], string>> = {
  sending: 'Sending',
  unconfirmed: 'Sent, not confirmed yet. The app asks the computer when it is back.',
  checking: 'Asking the computer whether it got this message',
}

/**
 * A design keeps its viewer through a fold, a turn and a full screen visit. Only its layout changes.
 * The chat and its steps follow the same stream from the computer. The composer is the chat's outbox for
 * this pairing, so a draft and a send outlive the screen, and the design menu edits the roles. The
 * chat's roles are its newest requested pair, and `onPick` asks for a new one. `writing` holds Send while a write to
 * the computer is out or the roles it kept are not read yet. `confirmed` says the same at the moment of a tap, from
 * `PairedComputer`'s own record rather than the last drawn screen, so a tap that lands before the screen redraws
 * sends nothing either.
 */
export default function ChatScreen({
  chat,
  from = 'Designs',
  side = 'chat',
  writing,
  confirmed,
  onPick,
  onBack,
}: {
  chat: MobileChat
  /** The tab the design was opened from, where Back returns. */
  from?: 'Designs' | 'Library'
  /** What the person asked for: a tile of the Library opens the model full screen. */
  side?: 'chat' | 'model'
  writing: boolean
  confirmed: () => boolean
  onPick: (change: Partial<Roles>) => void
  onBack: () => void
}) {
  const { link, sends, reconnects, listen, sender: senderOf } = useSession()
  const sender = senderOf(chat.id)
  const outbox = useSyncExternalStore(sender.subscribe, sender.outbox)
  const kept = useSyncExternalStore(sender.subscribe, sender.saved)
  const [view, setView] = useState<SavedChat | null>(null)
  const [error, setError] = useState<string | null>(null)
  /** Null until the computer says which files the chat has. */
  const [files, setFiles] = useState<ModelFile[] | null>(null)
  const [filesError, setFilesError] = useState<string | null>(null)
  const [names, setNames] = useState<NamedModel[]>()
  const [models, setModels] = useState<ModelOption[]>()
  const [modelsError, setModelsError] = useState<string | null>(null)
  const [presentation, setPresentation] = useState<'preview' | 'full'>(side === 'model' ? 'full' : 'preview')
  const [menu, setMenu] = useState<MenuPage | null>(null)
  const opener = useRef<HTMLButtonElement | null>(null)
  const openMenu = (page: MenuPage, button: HTMLButtonElement) => {
    opener.current = button
    setMenu(page)
  }
  useEffect(() => {
    if (menu === null) opener.current?.focus({ preventScroll: true })
  }, [menu])
  const full = presentation === 'full'
  const viewButton = useRef<HTMLButtonElement>(null)
  const back = useRef<HTMLButtonElement>(null)
  const close = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!full) return
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setPresentation('preview')
    }
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('keydown', escape)
      // A Library tile can open before the Mac answers with a file.
      const target = viewButton.current ?? back.current
      target?.focus()
    }
  }, [full])

  // Permission to load a large file belongs to that version, even if the Mac replaces it under the same name.
  const [requested, setRequested] = useState<string>()
  /** The model file the person chose. Until then, `shownModel` picks the agent's newest, so a sliced file takes over from its draft part. */
  const [chosenFile, setChosenFile] = useState<string | null>(null)
  const composer = useRef<HTMLTextAreaElement>(null)
  const ask = () => {
    // Remove inert and restore View model before focusing the draft, still inside the tap for iOS.
    flushSync(() => setPresentation('preview'))
    composer.current?.focus()
  }

  // A text save still waiting is written when the app leaves the screen, as before iOS suspends it.
  useEffect(() => {
    const hidden = () => document.visibilityState === 'hidden' && sender.flush()
    document.addEventListener('visibilitychange', hidden)
    return () => {
      document.removeEventListener('visibilitychange', hidden)
      sender.flush()
    }
  }, [sender])

  // The sender holds whether the turn runs, from the chat's events and whole reads, so Send and the send agree.
  const running = useSyncExternalStore(sender.subscribe, sender.running)
  // A turn that ends may have made a model, so the files are read again for each idle view whose last entry is new.
  // That holds however the end arrives, and the first idle view after opening reads them once more.
  const idleAt = view?.running === false ? (view.entries[view.entries.length - 1]?.id ?? null) : null
  const [ended, setEnded] = useState<number | null>(null)
  if (idleAt !== null && idleAt !== ended) setEnded(idleAt)
  const [tries, setTries] = useState(0)

  // The chat is read whole each time the link comes up, since its changes while the link was down were not heard. News
  // heard meanwhile waits for that read, as on the desktop (`openChat`), so a turn never shows without the ones before
  // it. The last read stays on screen until then.
  const live = useRef<OpenChat | null>(null)
  useEffect(() => {
    if (link !== 'connected') return
    let landed = false
    let read: MobileChatView | undefined
    const opened = openChat({
      read: async (project) => {
        read = await remoteJson<MobileChatView>(chatPath(project)).catch((err: unknown) => {
          // `openChat` turns a failure into a string, and the words alone read better than an Error's own.
          throw errorText(err)
        })
        return read
      },
      show: (next) => {
        if (!landed) setError(null)
        landed = true
        setNames(read?.modelNames)
        setView(next)
        sender.setRunning(next.running, next.seq)
      },
      fail: setError,
    })
    const unheard = listen(opened.heard)
    opened.open(chat.id)
    live.current = opened
    return () => {
      live.current = null
      unheard()
      opened.close()
    }
  }, [chat.id, link, reconnects, listen, sender])

  // The link stays up through a send, so no news is missed and none waits. One more read brings the message sooner, and
  // in the demo, which has no news, it is the only word of it. If it fails, the news still tells.
  const readFor = useRef(sends)
  useEffect(() => {
    if (readFor.current === sends) return
    readFor.current = sends
    const opened = live.current
    if (opened !== null) remoteJson<MobileChatView>(chatPath(chat.id)).then(opened.heard, () => {})
  }, [chat.id, sends])

  // The models both roles offer load apart from the chat and its files, so one failing leaves the others on screen.
  useEffect(() => {
    if (link !== 'connected') return
    let current = true
    remoteJson<ModelOption[]>('/api/v1/models').then(
      (offered) => {
        if (!current) return
        setModels(offered)
        setModelsError(null)
      },
      (err) => current && setModelsError(`The models to pick from did not load. ${errorText(err)}`),
    )
    return () => {
      current = false
    }
  }, [chat.id, link, sends, reconnects, tries])

  useEffect(() => {
    if (link !== 'connected') return
    let current = true
    remoteJson<ModelFile[]>(`${chatPath(chat.id)}/files`).then(
      (found) => {
        if (!current) return
        setFiles(found)
        setFilesError(null)
      },
      (err) => current && setFilesError(`The model files did not load. ${errorText(err)}`),
    )
    return () => {
      current = false
    }
  }, [chat.id, link, sends, reconnects, tries, ended])

  // The screen says a turn runs or ended only as the chat it shows does. `running` can know of news that still waits.
  const working = view === null || view.running
  const items = useMemo(() => buildChat(view?.entries ?? [], working, view?.handoffs ?? []), [view, working])
  const turns = useMemo(() => conversation(items), [items])
  const online = link === 'connected'
  const status = view ? { ...chat.status, running: view.running } : chat.status
  const standing = standingLine(status, online)
  // A turn that waits for a sign-in still runs, but nothing goes on until the person acts on the Mac.
  const paused = online && view !== null && view.running && view.waiting !== null
  const current = online && view?.running && !paused ? turns[turns.length - 1]?.steps.slice().reverse().find((step) => step.state === 'running') : undefined
  const label = standingOf(status) === 'made' ? standing.text : standing.label
  const line = (
    <div className="design-standing" data-tone={paused ? 'muted' : standing.tone}>
      {standingIcons[paused ? 'unknown' : standing.icon]}
      {paused ? 'Paused · your Mac needs you' : current ? `Working · ${stepWords[current.action].running.toLowerCase()}` : label}
    </div>
  )
  const file = shownModel(files ?? [], chosenFile)
  const url = file && fits(file)
    ? remoteUrl(`${chatPath(chat.id)}/files/${file.rel.split('/').map(encodeURIComponent).join('/')}?v=${file.modifiedMs}`)
    : undefined
  const load = file !== undefined && url !== undefined && (file.size <= AUTO_LOAD_LIMIT || requested === url)
  // The status can miss a model, such as one a person attached, so only the file list says there is none.
  const awaited = link === 'offline' ? 'Model files show when your computer is back.' : 'Loading the model files'
  const noModel = files === null ? awaited : 'No model in this chat yet.'
  const editable = outbox.kind === 'draft'
  const message = outbox.kind === 'loading' || outbox.kind === 'broken' ? null : outbox.message
  const shownLink = linkLine(link, kept)

  const screen = (
    <section className="mobile-chat" data-view={presentation}>
      <header className="mobile-chat-bar" inert={full}>
        <button ref={back} type="button" className="mobile-back mobile-nav mobile-nav-top" aria-label={from} onClick={onBack}>
          <BackIcon />
          <span>{from}</span>
        </button>
        <h1>{chat.title}</h1>
        <button type="button" className="design-more mobile-nav-top" aria-label="Design menu" aria-haspopup="dialog"
          onClick={(event) => openMenu('menu', event.currentTarget)}>
          <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <circle cx="5" cy="12" r="2" /><circle cx="12" cy="12" r="2" /><circle cx="19" cy="12" r="2" />
          </svg>
        </button>
      </header>
      <div className="mobile-standing" inert={full}>
        {line}
        {link !== 'connected' && <p className={`mobile-linkline mobile-linkline-${shownLink.tone}`}>{shownLink.text}</p>}
      </div>
      <div className="mobile-model-pane" role={full ? 'dialog' : undefined} aria-modal={full || undefined} aria-label={full ? chat.title : undefined}>
        {full && (
          <button ref={close} type="button" className="mobile-close" aria-label="Close" autoFocus onClick={() => setPresentation('preview')}>
            <CloseIcon />
          </button>
        )}
        {/* A reread that fails leaves the model already shown in place. */}
        {filesError !== null && (
          <p className="mobile-error">
            {filesError}{' '}
            <button type="button" className="mobile-link" onClick={() => setTries((n) => n + 1)}>
              Try again
            </button>
          </p>
        )}
        {file === undefined ? (
          filesError === null && <p className="preview-note"><ModelIcon /> {noModel}</p>
        ) : (
          <div className="mobile-viewer">
            {url === undefined ? (
              <div className="mobile-model-note">
                <p className="mobile-error">{file.rel} is too large to show on this device (over {PREVIEW_LIMIT / MB} MB).</p>
                <button type="button" className="mobile-link" onClick={() => setTries((n) => n + 1)}>Try again</button>
              </div>
            ) : load ? (
              <RemoteModelView url={url} ext={extensionOf(file.rel)} full={full} title={chat.title} ask={ask} />
            ) : (
              <div className="mobile-model-note">
                <p>{file.rel} · {Math.ceil((file.size / MB) * 10) / 10} MB</p>
                <button type="button" className="mobile-link" onClick={() => {
                  setRequested(url)
                  // This button goes away, so the focus moves to one that stays.
                  const target = close.current ?? viewButton.current
                  target?.focus()
                }}>Load the model</button>
              </div>
            )}
            {full && files && files.length > 1 && (
              <div className="mobile-file">
                {files.map((f) => (
                  <button type="button" key={f.rel} aria-pressed={f.rel === file.rel} onClick={() => setChosenFile(f.rel)}>
                    {f.rel}
                  </button>
                ))}
              </div>
            )}
            {!full && (
              <button ref={viewButton} type="button" className="mobile-expand" onClick={() => setPresentation('full')}>
                <ModelIcon /> View model
              </button>
            )}
          </div>
        )}
      </div>
      <div className="mobile-chat-pane" inert={full}>
        {error && <p className="mobile-error">{error}</p>}
        {error && (
          <button type="button" className="mobile-link" onClick={() => {
            setError(null)
            live.current?.reopen()
            setTries((n) => n + 1)
          }}>
            Try again
          </button>
        )}
        {/* Until a view arrives the screen has no turn to show, though Send still waits on the turn the sender heard of. */}
        <Messages
          title={chat.title}
          standing={line}
          items={items}
          turns={turns}
          running={view !== null && working}
          online={online}
          waiting={view?.waiting ?? null}
          hidden={full}
          onError={setError}
          onChoose={openMenu}
        />
        {outbox.kind === 'broken' && (
          <p className="mobile-error">
            {outbox.detail}{' '}
            <button type="button" className="mobile-link" onClick={sender.reload}>
              Try again
            </button>
          </p>
        )}
        {message && (
          <form
            className="composer"
            onSubmit={(event) => {
              event.preventDefault()
              if (confirmed()) void sender.send()
            }}
          >
            {message.pictures.length > 0 && (
              <ul className="mobile-pictures">
                {message.pictures.map((picture, at) => (
                  <li key={`${at}-${picture.name}`}>
                    <img src={`data:image/${extensionOf(picture.name) === 'png' ? 'png' : 'jpeg'};base64,${picture.data}`} alt={picture.name} />
                    {editable && (
                      <button type="button" className="mobile-link" aria-label={`Remove ${picture.name}`} onClick={() => sender.removePicture(at)}>
                        Remove
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
            <textarea ref={composer} value={message.text} rows={1} placeholder="Reply or attach a photo" aria-label="Message" disabled={!editable} onChange={(event) => sender.write(event.target.value)} />
            <div className="composer-bar">
              <label className="attach" aria-disabled={!editable}>
                Add a photo
                <input
                  type="file"
                  accept="image/*"
                  hidden
                  disabled={!editable}
                  onChange={(event) => {
                    const picked = event.target.files?.[0]
                    event.target.value = ''
                    if (picked !== undefined) void sender.addPicture(readPicture(picked, message.pictures))
                  }}
                />
              </label>
              <span className="spacer" />
              <button type="submit" className="primary" disabled={!canSend(link, outbox, running) || writing}>
                Send
              </button>
            </div>
            {(OUTBOX_NOTE[outbox.kind] || outbox.kind === 'unconfirmed') && (
              <p className="mobile-outbox">
                {OUTBOX_NOTE[outbox.kind] && <span className="preview-note">{OUTBOX_NOTE[outbox.kind]}</span>}
                {outbox.kind === 'unconfirmed' && (
                  <button type="button" className="mobile-link" onClick={sender.settle}>
                    Check again
                  </button>
                )}
              </p>
            )}
            {'refused' in outbox && outbox.refused && <p className="mobile-error">{outbox.refused}</p>}
          </form>
        )}
      </div>
      {menu && (
        <DesignMenu start={menu} chat={chat} models={modelsError ? [] : models ?? []} loading={!models && !modelsError} online={online} error={modelsError}
          retired={view?.waiting?.kind === 'error' ? view.waiting.retired : undefined}
          retry={() => setTries((n) => n + 1)} onPick={onPick} close={() => setMenu(null)} />
      )}
    </section>
  )
  return <ComputerModelNames.Provider value={names ?? models ?? []}>{screen}</ComputerModelNames.Provider>
}
