import { type ReactNode, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { flushSync } from 'react-dom'
import { extensionOf, isAgentFile, isPart, isPrintFile } from '../../sidecar/src/fileKinds'
import type { ChatView as SavedChat, MobileChat, MobileChatView, ModelChoice, ModelFile, ModelOption, NamedModel } from '../../sidecar/src/protocol'
import { ComputerModelNames } from '../studio/ModelName'
import { DemoBanner } from './DemoGuide'
import DesignMenu, { type MenuPage } from './DesignMenu'
import ModelView, { type ModelCopy } from '../studio/ModelView'
import { AWAY, DesignFiles, FileActions, FileProblem, LoadForShare, sameFile, ShareModel } from './DesignFiles'
import { openChat, type OpenChat } from '../studio/openChat'
import { buildChat } from '../studio/transcript'
import { BuildRail, BuildStatus, StopBuild } from './FollowDesign'
import Messages from './Messages'
import ReplyBox, { ReplyStatus } from './ReplyBox'
import { conversation, stepWords } from './conversation'
import ViewerTools from './ViewerTools'
import { standingLine, standingOf } from './designs'
import { BackIcon, CloseIcon, ModelIcon, ShareIcon, standingIcons } from './icons'
import { useSession } from './live'
import { emptyDraft, missingReplies, PRINT_REQUEST } from './outbox'
import { modelReadsStopper, PREVIEW_LIMIT, remoteJson, remoteUrl } from './remote'

/** The models a chat's next message runs with: its lead, and its helper or null for none. */
export type Roles = { lead: ModelChoice; helper: ModelChoice | null }

type Sheet = MenuPage | 'files' | { share: ModelFile }

/** Why the viewer cannot ask for a file now, in the words said in its place. */
const WAIT = {
  offline: AWAY,
  listing: 'Loading the model files',
  unlisted: 'This model is waiting for its file list.',
}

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

/**
 * The shared viewer, with its download tied to it: when the viewer goes away (another chat, Designs, or a file too large
 * to show), Rust stops the download it started. A newer model read replaces the last one in Rust on its own.
 */
function RemoteModelView({ url, file, full, title, ask, print, panel, retry, away, changed }: {
  url: string
  file: ModelFile
  full: boolean
  title: string
  ask?: () => void
  print?: () => void
  panel: (copy: ModelCopy) => ReactNode
  retry: number
  away?: string
  changed: () => void
}) {
  useEffect(() => modelReadsStopper(), [])
  // A new file gets a new viewer, which starts from its first angle, while the download stays tied to this one.
  return (
    <ModelView key={`${url}:${file.size}`} url={url} ext={extensionOf(file.rel)} retry reset={retry}
      mobile={{ full, panel, away, changed, tools: (view) => <ViewerTools view={view} title={title} ask={ask} print={print} /> }} />
  )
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
  const demoBanner = useContext(DemoBanner)
  const { link, sends, reconnects, listen, sender: senderOf } = useSession()
  const sender = senderOf(chat.id)
  const outbox = useSyncExternalStore(sender.subscribe, sender.outbox)
  const kept = useSyncExternalStore(sender.subscribe, sender.saved)
  const [view, setView] = useState<SavedChat | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Retry a failed download only after Reload files confirms which version to ask for.
  const [reloads, setReloads] = useState(0)
  // The list and its failure each say which connection they are of (`reconnects`): the Mac may change its files while
  // the link is down.
  const [listing, setListing] = useState<{ files: ModelFile[]; reload: number; on: number; ended: number | null }>()
  const files = listing?.files ?? null
  const [failed, setFailed] = useState<{ words: string; on: number }>()
  const filesError = failed?.on === reconnects ? failed.words : null
  const [names, setNames] = useState<NamedModel[]>()
  const [models, setModels] = useState<ModelOption[]>()
  const [modelsError, setModelsError] = useState<string | null>(null)
  const [presentation, setPresentation] = useState<'preview' | 'full'>(side === 'model' ? 'full' : 'preview')
  const [menu, setMenu] = useState<Sheet | null>(null)
  const opener = useRef<HTMLButtonElement | null>(null)
  const openMenu = (page: Sheet, button: HTMLButtonElement) => {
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
      if (event.key === 'Escape' && !document.querySelector('dialog[open]')) setPresentation('preview')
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
  const [requested, setRequested] = useState<ModelFile>()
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
        setListing({ files: found, reload: reloads, on: reconnects, ended })
        setFailed(undefined)
      },
      (err) => current && setFailed({ words: `The model files did not load. ${errorText(err)}`, on: reconnects }),
    )
    return () => {
      current = false
    }
  }, [chat.id, link, sends, reconnects, tries, ended, reloads])

  // The screen says a turn runs or ended only as the chat it shows does. `running` can know of news that still waits.
  const working = view === null || view.running
  const items = useMemo(() => buildChat(view?.entries ?? [], working, view?.handoffs ?? []), [view, working])
  const turns = useMemo(() => conversation(items), [items])
  const online = link === 'connected'
  const away = link === 'offline'
  const stale = listing !== undefined && listing.on !== reconnects
  const wait = away ? 'offline' : stale ? (filesError === null ? 'listing' : 'unlisted') : undefined
  const status = view ? { ...chat.status, running: view.running } : chat.status
  // The summary does not count every model, such as one a person attached, so only the file list says there is none.
  // Until that list is known, a summary with no model says nothing.
  const standing = standingOf(status)
  const shown = standing === 'empty' && files?.length !== 0
    ? files && standingLine({ ...status, parts: files.length }, online)
    : standingLine(status, online)
  // A turn that waits for a sign-in still runs, but nothing goes on until the person acts on the Mac.
  const paused = online && view !== null && view.running && view.waiting !== null
  const current = online && view?.running && !paused ? turns[turns.length - 1]?.steps.slice().reverse().find((step) => step.state === 'running') : undefined
  // Only the file list says there is no print file yet, since it can hold one the summary has not counted.
  const label = shown && (standing === 'made' && files && !files.some((f) => isPrintFile(f.rel)) ? shown.text : shown.label)
  const line = shown && (
    <div className="design-standing" data-tone={paused ? 'muted' : shown.tone}>
      {standingIcons[paused ? 'unknown' : shown.icon]}
      {paused ? 'Paused · your Mac needs you' : current ? `Working · ${stepWords[current.action].running.toLowerCase()}` : label}
    </div>
  )
  const sharing = menu && typeof menu === 'object' ? menu.share : null
  // A picked file that a later list no longer holds. For someone who looks at it, no other takes its place until the
  // list has said so. In the chat, the preview goes on with the model it shows by itself.
  const lost = files !== null && chosenFile !== null && !files.some((f) => f.rel === chosenFile)
  const watched = full || sharing || menu === 'files'
  if (lost && !watched) setChosenFile(null)
  const gone = lost && watched ? chosenFile : undefined
  const file = gone === undefined ? shownModel(files ?? [], chosenFile) : undefined
  // The list opens by itself for that, but not over the design menu, where the person is choosing something else.
  const listOpen = menu === 'files' || (gone !== undefined && typeof menu !== 'string')
  // Rust refuses an answer of another size than `size`, so a file replaced by one of another size since the list
  // is never shown. Rust stops reading it once more than the listed size has arrived.
  const url = file && fits(file)
    ? remoteUrl(`${chatPath(chat.id)}/files/${file.rel.split('/').map(encodeURIComponent).join('/')}?v=${file.modifiedMs}&size=${file.size}`)
    : undefined
  const load = file !== undefined && url !== undefined && (file.size <= AUTO_LOAD_LIMIT || sameFile(file, requested))
  const changed = sharing && !sameFile(sharing, file)
  const choose = () => setMenu('files')
  const reload = () => {
    if (online) setFailed(undefined)
    setReloads((n) => n + 1)
    choose()
  }
  const chatAgain = () => {
    setMenu(null)
    setPresentation('preview')
  }
  const recovery = { choose, reload, chat: chatAgain }
  const panel = (copy: ModelCopy) => {
    if (sharing && !demoBanner && !changed) {
      // While the new list is read, a model the link cut off is one still to load, not one that cannot be shown.
      return <ShareModel path={`${chatPath(chat.id)}/files`} selected={sharing} files={files ?? []}
        copy={wait === 'listing' && copy === 'failed' ? 'loading' : copy} close={() => setMenu(null)} {...recovery} />
    }
    // With the list not read again, the screen behind says why, and a list that failed has its own Try again.
    if (full && !menu && copy === 'failed' && (!stale || away)) {
      // This sheet goes by itself when the Mac is back, which would leave the focus on the page.
      return <FileProblem {...recovery} gone={() => { if (document.activeElement === document.body) close.current?.focus() }} />
    }
    return null
  }
  const awaited = link === 'offline' ? 'Model files show when your computer is back.' : 'Loading the model files'
  const noModel = files === null ? awaited : 'No model in this chat yet.'
  const replies = useSyncExternalStore(sender.subscribe, sender.replies)
  const missing = useMemo(() => missingReplies(replies, view?.entries ?? []), [replies, view])
  useEffect(() => {
    if (!missing.length && outbox.kind === 'draft') sender.caughtUp(replies)
  }, [sender, replies, missing, outbox.kind])
  const last = view?.entries[view.entries.length - 1]
  // A list read before the last turn ended can lack the print file that turn made, and offering it would ask again.
  const print = online && !stale && !writing && view && !view.waiting && !running && !chat.status.running && !chat.status.printFiles &&
    listing?.ended === ended &&
    !filesError && files?.some((f) => isPart(f.rel)) && !files.some((f) => isPrintFile(f.rel)) &&
    !replies.length && emptyDraft(outbox) && !(last?.kind === 'user' && last.text === PRINT_REQUEST)
  const send = (request?: 'print') => {
    if (!confirmed()) return
    if (request === 'print') setPresentation('preview')
    void sender.send(view === null ? null : (last?.id ?? -1), request)
  }
  const requestPrint = print ? () => send('print') : undefined
  const saved = link === 'offline' && outbox.kind === 'draft' && outbox.reading === 0 && kept
  const pictures = outbox.kind === 'draft' ? outbox.message.pictures : []

  const work = online && !demoBanner && !paused && view?.running && !error ? view.work : null
  const screen = (
    <section className="mobile-chat" data-view={presentation} data-follow={work && !full ? true : undefined}>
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
        {file && <button type="button" className="mobile-link" aria-haspopup="dialog"
          onClick={(event) => openMenu('files', event.currentTarget)}>View files</button>}
        {!online && <p className="mobile-linkline">{link === 'offline' ? 'Computer not reachable' : 'Connecting'}</p>}
      </div>
      <div className="mobile-model-pane" role={full ? 'dialog' : undefined} aria-modal={full || undefined} aria-label={full ? chat.title : undefined}>
        {full && (
          <button ref={close} type="button" className="mobile-close" aria-label="Close" autoFocus onClick={() => setPresentation('preview')}>
            <CloseIcon />
          </button>
        )}
        {full && demoBanner}
        {work && !full && <BuildRail steps={turns[turns.length - 1]?.steps ?? []} />}
        {full && file && !demoBanner && (
          <button type="button" className="viewer-share" aria-label="Share the model" aria-haspopup="dialog"
            onClick={(event) => openMenu({ share: file }, event.currentTarget)}><ShareIcon /></button>
        )}
        {/* A reread that fails leaves the model already shown in place. */}
        {filesError !== null && online && (
          <p className="mobile-error">
            {filesError}{' '}
            <button type="button" className="mobile-link" onClick={() => setTries((n) => n + 1)}>
              Try again
            </button>
          </p>
        )}
        {file === undefined ? (
          gone === undefined && (filesError === null || !online) && <p className="preview-note"><ModelIcon /> {noModel}</p>
        ) : (
          <div className="mobile-viewer">
            {url === undefined ? (
              <div className="mobile-model-note">
                <p className="mobile-error">{file.rel} is too large to show on this device (over {PREVIEW_LIMIT / MB} MB).</p>
                {!away && <button type="button" className="mobile-link" onClick={() => setTries((n) => n + 1)}>Try again</button>}
              </div>
            ) : load ? (
              <RemoteModelView url={url} file={file} full={full} title={chat.title} ask={demoBanner && status.running ? undefined : ask}
                print={!demoBanner && isPart(file.rel) ? requestPrint : undefined}
                panel={panel} retry={listing?.reload ?? 0} away={wait && WAIT[wait]} changed={() => setTries((n) => n + 1)} />
            ) : (
              <div className="mobile-model-note">
                <p>{file.rel} · {Math.ceil((file.size / MB) * 10) / 10} MB</p>
                {wait ? <p role="status">{WAIT[wait]}</p> : <button type="button" className="mobile-link" onClick={() => {
                  setRequested(file)
                  // This button goes away, so the focus moves to one that stays.
                  const target = close.current ?? viewButton.current
                  target?.focus()
                }}>Load the model</button>}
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
          build={work && <BuildStatus current={current} since={view?.turn?.startedMs} />}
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
          notice={`${work}:${missing.length}:${pictures.length}:${saved}:${!!print}:${outbox.kind}`}
        >
          <ReplyStatus
            replies={missing}
            outbox={outbox}
            saved={saved}
            remove={(index) => sender.removePicture(index)}
            print={requestPrint}
          />
        </Messages>
        <div className="reply-tools">
          <ReplyBox composer={composer} sender={sender} outbox={outbox} link={link} writing={writing} running={running} send={send} building={!!work} />
          {work && <StopBuild key={`${reconnects}:${work}`} project={chat.id} work={work} />}
        </div>
      </div>
      {listOpen && (
        <DesignFiles title={chat.title} standing={line} banner={demoBanner} files={files ?? []} error={filesError}
          loading={online && !filesError && listing?.reload !== reloads} gone={gone}
          reload={reload} close={() => {
            setMenu(null)
            // Told that the pick is gone, the person goes back to the model the chat shows by itself.
            if (gone !== undefined) setChosenFile(null)
          }} open={(next) => {
            setChosenFile(next.rel)
            setMenu(null)
            setPresentation('full')
            opener.current = close.current
          }} />
      )}
      {changed && !listOpen && <FileProblem {...recovery} />}
      {!changed && file && !url && (sharing || (full && !menu)) && <FileProblem large {...recovery} />}
      {sharing && !changed && url && !load && (
        <LoadForShare file={sharing} files={files ?? []} wait={wait && WAIT[wait]} load={() => setRequested(sharing)} close={() => setMenu(null)} choose={choose} />
      )}
      {typeof menu === 'string' && menu !== 'files' && (
        <DesignMenu start={menu} chat={chat} models={modelsError ? [] : models ?? []} loading={!models && !modelsError} online={online} error={modelsError}
          retry={() => setTries((n) => n + 1)} onPick={onPick} close={() => setMenu(null)}>
          {files && <FileActions files={files} browse={choose} share={file && !demoBanner ? () => setMenu({ share: file }) : undefined} />}
        </DesignMenu>
      )}
    </section>
  )
  return <ComputerModelNames.Provider value={names ?? models ?? []}>{screen}</ComputerModelNames.Provider>
}
