import { START, type ChatEntry } from '../../sidecar/src/protocol'
import { deviceDrafts, Refused, saveDraft, sendDraft, settleSend, type Delivery, type Picture, type Sent } from './remote'

/** The link to the paired computer, as the event stream shows it. */
export type Link = 'connecting' | 'connected' | 'offline'

/** What a draft holds: the words and the pictures that go out together. */
export interface Message {
  text: string
  pictures: Picture[]
}

/**
 * The message of one chat on its way to the computer. Only `draft` takes edits.
 * - `draft`: on this device, and no send of it is open. The next send saves it on the computer as a new revision.
 *   `reading` counts the pictures picked for it that are still being read, and it sends only once none is.
 * - `sending`: the saves and the send are in flight.
 * - `unconfirmed`: the send went out as `rev`, and no answer said whether the computer took it: none came, the computer
 *   failed after it may have taken it, or the answer could not be read. It is settled when the link comes up, or when
 *   the person checks again.
 * - `checking`: the settle is in flight. Its answer is final: the computer holds the message, or it never will.
 * - `broken`: the device file could not be read. Nothing is written over it until a read of it works.
 * `refused` is the last words the computer or the link gave about this message.
 */
export type Outbox =
  | { kind: 'loading' }
  | { kind: 'broken'; detail: string }
  | { kind: 'draft'; message: Message; refused: string | null; reading: number; retry?: number; mayHaveArrived?: true }
  | { kind: 'sending'; message: Message }
  | { kind: 'unconfirmed'; message: Message; rev: number; refused: string | null; mayHaveArrived?: true }
  | { kind: 'checking'; message: Message; rev: number; refused: string | null; mayHaveArrived?: true }

export const PRINT_REQUEST = 'Make the print file.'

export const emptyDraft = (box: Outbox) =>
  box.kind === 'draft' && box.reading === 0 && box.message.text === '' && !box.message.pictures.length

/**
 * A bubble kept until the transcript catches up. Never retain photo bytes for a sent reply. `after` is the last entry on
 * screen at the tap, kept with the sent revision for a relaunch, or null when the chat was not read yet. An older entry
 * can then hold the same words, so words alone match nothing.
 */
export type LocalReply = { after: number | null; text: string; photos: string[]; rev: number | null }

const bubble = (message: Message, after: number | null, rev: number | null): LocalReply =>
  ({ after, text: message.text, photos: message.pictures.map((picture) => picture.name), rev })

/** Chat entries lack a send id. Match each new user entry once, after the history visible at the tap.
 * A photo can be renamed or listed as a file. Its folder still names the exact revision. */
export function missingReplies(replies: LocalReply[], entries: ChatEntry[]) {
  const unmatched = replies.slice()
  for (const entry of entries) {
    if (!unmatched.length) break
    if (entry.kind !== 'user') continue
    const files = [...entry.images, ...entry.files]
    const index = unmatched.findIndex(({ after, text, photos, rev }) => {
      if (rev === null || entry.text !== text || files.length !== photos.length) return false
      const ours = (file: string) => file.startsWith(`refs/draft-${rev}/`)
      if (after === null) return files.length > 0 && files.every(ours)
      return entry.id > after && files.every((file) => ours(file) || photos.includes(file))
    })
    if (index >= 0) unmatched.splice(index, 1)
  }
  return unmatched
}

const EMPTY: Message = { text: '', pictures: [] }

const draft = (message: Message, refused: string | null = null, mayHaveArrived?: true, retry?: number): Outbox =>
  ({ kind: 'draft', message, refused, reading: 0, mayHaveArrived, retry })

/** Text saves wait this long after the last key, so typing writes the file once. */
const SAVE_AFTER_MS = 400

const FORGOT = 'This device forgot the computer, so the draft was not kept.'

/** Whether the draft can go out now. `running` is whether the chat's last view says the agent still works on a turn. */
export const canSend = (link: Link, outbox: Outbox, running: boolean) =>
  link === 'connected' &&
  !running &&
  outbox.kind === 'draft' &&
  outbox.reading === 0 &&
  (outbox.message.text.trim() !== '' || outbox.message.pictures.length > 0)

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err))

/**
 * One chat's outbox, kept outside React so a send that outlives the chat screen still saves its outcome. The paired
 * computer (`paired.ts`) keeps one for each chat, and the chat screen reads it with `useSyncExternalStore`.
 */
export class Sender {
  #outbox: Outbox = { kind: 'loading' }
  #replies: LocalReply[] = []
  #link: Link
  #saving: ReturnType<typeof setTimeout> | undefined
  /** The device file's writes go out one at a time, in order, so an older draft never lands after a newer one. */
  #writes: Promise<unknown> = Promise.resolve()
  /** The message the device file holds, as the last write that landed wrote it. */
  #written: Message | null = null
  /** Set once the device forgets its computer. No write, save, or send goes out after it. */
  #closed = false
  /**
   * Network work, and the device writes queued while Forget runs, wait on this. It is settled except during Forget:
   * `pause` makes a new one, a Forget that fails resolves it, and one that works rejects it.
   */
  #gate: Promise<void> = Promise.resolve()
  #lift: ((forgot: boolean) => void) | null = null
  /**
   * Whether the chat's last view says the agent still works on a turn, so a send would be refused. It outlives the chat
   * screen, so a chat opened again keeps Send off until a newer view says the turn ended.
   */
  #running = false
  /** The `seq` of the view `#running` came from. */
  #runningSeq = -1
  /** Set when the link comes up again while a settle is under way. */
  #relinked = false
  readonly #heard = new Set<() => void>()
  readonly #chat: string
  /** Called when the computer holds a message this device sent. */
  readonly #sent: (result: Sent) => void
  /** Runs a send's saves and send in their turn among the device's other writes to the computer, such as role picks. */
  readonly #order: (work: () => Promise<void>) => Promise<unknown>

  constructor(
    readonly project: string,
    link: Link,
    sent: (result: Sent) => void,
    order: (work: () => Promise<void>) => Promise<unknown> = (work) => work(),
  ) {
    this.#chat = project === START ? '/api/v1/new' : `/api/v1/chats/${encodeURIComponent(project)}`
    this.#link = link
    this.#sent = sent
    this.#order = order
    this.#load()
  }

  #load() {
    deviceDrafts.load(this.project).then(
      (saved) => {
        const message = saved === null ? EMPTY : { text: saved.text, pictures: saved.pictures }
        this.#written = message
        if (this.project === START && saved?.sent?.retry) return this.#set(draft(message, null, undefined, saved.sent.rev))
        if (saved?.sent) this.#replies = [bubble(message, saved.sent.after ?? null, saved.sent.rev)]
        const mayHaveArrived = saved?.mayHaveArrived
        this.#set(saved?.sent ? { kind: 'unconfirmed', message, rev: saved.sent.rev, refused: null, mayHaveArrived } : draft(message, null, mayHaveArrived))
        void this.settle()
      },
      (err) => this.#set({ kind: 'broken', detail: errorText(err) }),
    )
  }

  /** Reads the device file again, after it could not be read. */
  reload = () => {
    if (this.#outbox.kind !== 'broken') return
    this.#set({ kind: 'loading' })
    this.#load()
  }

  subscribe = (heard: () => void) => {
    this.#heard.add(heard)
    return () => this.#heard.delete(heard)
  }

  outbox = () => this.#outbox
  replies = () => this.#replies

  /** A send answer and its chat event can arrive in either order. Keep the bubbles through both. */
  caughtUp(replies: LocalReply[]) {
    if (this.#replies !== replies || !replies.length || this.#outbox.kind !== 'draft') return
    this.#replies = []
    this.#tell()
  }

  /** Whether this device's file holds the message as it reads now, with words or a picture in it. An edit makes it false until its write lands. */
  saved = () => {
    const outbox = this.#outbox
    if (outbox.kind === 'loading' || outbox.kind === 'broken' || outbox.message !== this.#written) return false
    return outbox.message.text !== '' || outbox.message.pictures.length > 0
  }

  #set(outbox: Outbox) {
    this.#outbox = outbox
    this.#tell()
  }

  #tell() {
    for (const heard of this.#heard) heard()
  }

  /** Writes the draft now, in place of any text save still waiting. */
  flush = () => {
    clearTimeout(this.#saving)
    this.#saving = undefined
    const outbox = this.#outbox
    if (outbox.kind === 'draft') {
      const sent = outbox.retry === undefined ? null : { rev: outbox.retry, retry: true as const }
      this.#write(outbox.message, { sent, mayHaveArrived: outbox.mayHaveArrived })
    }
    if (outbox.kind === 'unconfirmed' || outbox.kind === 'checking') this.#write(outbox.message, { sent: { rev: outbox.rev }, mayHaveArrived: outbox.mayHaveArrived })
  }

  #write(message: Message, delivery: Delivery) {
    this.#save(message, delivery).catch((err) => {
      const outbox = this.#outbox
      if (outbox.kind === 'draft') this.#set({ ...outbox, refused: errorText(err) })
    })
  }

  /** Writes the message and its delivery state after every write before it. Rejects once the sender is closed. */
  #save(message: Message, delivery: Delivery): Promise<void> {
    const gate = this.#gate
    // The newest bubble is the send that is out, so its tap goes to the file with its revision.
    const after = this.#replies[this.#replies.length - 1]?.after ?? undefined
    const sent = delivery.sent && { ...delivery.sent, after }
    const saved = this.#writes.then(async () => {
      await gate
      if (this.#closed) throw new Error(FORGOT)
      await deviceDrafts.save(this.project, { ...message, ...delivery, sent })
      this.#written = message
      this.#tell()
    })
    // The next write waits for this one whether it lands or not. Its caller hears how it went.
    this.#writes = saved.catch(() => {})
    return saved
  }

  /**
   * Holds back every save, send, and settle, and every device write after the ones already queued, as when the device
   * starts to forget its computer. A text save still waiting is queued first. Resolves once the queued writes landed,
   * so Rust can clear the drafts after them.
   */
  pause(): Promise<unknown> {
    if (this.#saving !== undefined) this.flush()
    if (this.#lift === null) {
      this.#gate = new Promise((resolve, reject) => {
        this.#lift = (forgot) => (forgot ? reject(new Error(FORGOT)) : resolve())
      })
      // Only the work held behind it hears a Forget that worked.
      this.#gate.catch(() => {})
    }
    return this.#writes
  }

  /** Lets go what `pause` held, after a Forget that failed, with the message as it was. */
  resume() {
    this.#lift?.(false)
    this.#lift = null
    this.#gate = Promise.resolve()
    void this.settle()
  }

  /** Drops what `pause` held, and stops every later write, save, send, and settle, once the device forgot its computer after `pause`. */
  close() {
    this.#closed = true
    clearTimeout(this.#saving)
    this.#lift?.(true)
  }

  running = () => this.#running

  /**
   * Takes whether the chat's turn runs, from an event or a whole read of the chat, unless a newer one already said. The
   * computer's `seq` grows across its restarts (`ChatView` in `sidecar/src/protocol.ts`), so the newest always wins. An
   * equal `seq` is taken too, unlike the chat view's `merge`: a computer whose clock went back across a restart can
   * number a fresh read like the last news, and a turn that ended must not keep Send off.
   */
  setRunning(running: boolean, seq: number) {
    if (seq < this.#runningSeq) return
    this.#runningSeq = seq
    if (this.#running === running) return
    this.#running = running
    this.#tell()
  }

  link(link: Link) {
    this.#link = link
    if (link !== 'connected') return
    // A settle already under way may have gone out on the link that just dropped, so it asks again if it fails.
    if (this.#outbox.kind === 'checking') this.#relinked = true
    else void this.settle()
  }

  #edit(message: Message) {
    if (this.#outbox.kind !== 'draft') return
    this.#set({ kind: 'draft', message, refused: null, reading: this.#outbox.reading })
  }

  write(text: string) {
    if (this.#outbox.kind !== 'draft') return
    this.#edit({ ...this.#outbox.message, text })
    clearTimeout(this.#saving)
    this.#saving = setTimeout(this.flush, SAVE_AFTER_MS)
  }

  /** Adds the picture `read` gives once it is read, and keeps the draft from going out until then. */
  async addPicture(read: Promise<Picture>) {
    if (this.#outbox.kind !== 'draft') return
    this.#set({ ...this.#outbox, reading: this.#outbox.reading + 1 })
    const picked = await read.then(
      (picture) => ({ picture }),
      (err: unknown) => ({ refused: errorText(err) }),
    )
    // A draft with a picture still reading cannot send, so it is still a draft.
    const outbox = this.#outbox
    if (outbox.kind !== 'draft') return
    const reading = outbox.reading - 1
    if ('refused' in picked) return this.#set({ ...outbox, refused: picked.refused, reading })
    this.#set({ kind: 'draft', message: { ...outbox.message, pictures: [...outbox.message.pictures, picked.picture] }, refused: null, reading })
    this.flush()
  }

  removePicture(at: number) {
    if (this.#outbox.kind !== 'draft') return
    this.#edit({ ...this.#outbox.message, pictures: this.#outbox.message.pictures.filter((_, i) => i !== at) })
    this.flush()
  }

  /**
   * Sends the draft. The computer saves it as a new revision, and the device saves that revision before the send goes,
   * so a send whose answer is lost, even across a relaunch, is settled by its revision and never sent as a second job.
   */
  async send(after: number | null, request?: 'print') {
    let outbox = this.#outbox
    if (request === 'print') {
      if (!emptyDraft(outbox) || this.#replies.length) return
      outbox = draft({ text: PRINT_REQUEST, pictures: [] })
    }
    if (!canSend(this.#link, outbox, this.#running) || outbox.kind !== 'draft') return
    const { message, mayHaveArrived, retry } = outbox
    clearTimeout(this.#saving)
    this.#replies = [...this.#replies, bubble(message, after, null)]
    this.#set({ kind: 'sending', message })
    await this.#order(() => this.#sendNow(message, mayHaveArrived, retry))
  }

  #restore(message: Message, refused: string | null, mayHaveArrived?: true, retry?: number) {
    this.#replies = this.#replies.slice(0, -1)
    this.#set(draft(message, refused, mayHaveArrived, retry))
    this.flush()
  }

  async #sendNow(message: Message, mayHaveArrived?: true, retry?: number) {
    let rev: number
    try {
      // The words as typed reach the device first, so a computer that never answers loses none of them.
      if (retry === undefined) {
        await this.#save(message, { sent: null, mayHaveArrived })
        await this.#gate
        rev = await saveDraft(this.#chat, message)
      } else rev = retry
      await this.#save(message, { sent: { rev }, mayHaveArrived })
      await this.#gate
    } catch (err) {
      // No send went out, so the draft stays as it was.
      this.#restore(message, errorText(err), mayHaveArrived, retry)
      return
    }
    let result: Sent
    try {
      const reply = this.#replies[this.#replies.length - 1]
      this.#replies = [...this.#replies.slice(0, -1), { ...reply, rev }]
      this.#tell()
      result = await sendDraft(this.#chat, this.project, rev)
    } catch (err) {
      if (err instanceof Refused) return this.#refused(err, message, rev, mayHaveArrived)
      this.#set({ kind: 'unconfirmed', message, rev, refused: errorText(err), mayHaveArrived })
      return this.settle()
    }
    this.#done(result)
  }

  #refused(error: Refused, message: Message, rev: number, mayHaveArrived?: true) {
    // A start may already own a project. Retry the same revision until an edit or a stale draft.
    const retry = this.project === START && error.status !== 409 ? rev : undefined
    this.#restore(message, error.message, mayHaveArrived, retry)
  }

  #done(result: Sent) {
    // The computer holds the message now, and the read this starts shows it. Until then nobody could tell its entry from
    // an older one, so a bubble that matches nothing gives way here.
    this.#replies = this.#replies.filter(({ after }) => after !== null)
    this.#set(draft(EMPTY))
    this.flush()
    this.#sent(result)
  }

  async #recover(rev: number): Promise<Sent | null> {
    // A start can have made a project even before a refusal. Only replay its saved revision.
    if (this.project === START) return sendDraft(this.#chat, START, rev)
    return await settleSend(this.#chat, rev) ? { id: this.project } : null
  }

  /**
   * Asks the computer for its final word on the unconfirmed send, while the link is up. A settle that gets no answer
   * leaves the send unconfirmed until the link comes up again or the person checks again.
   */
  settle = async (): Promise<void> => {
    const outbox = this.#outbox
    if (this.#lift !== null || this.#closed || outbox.kind !== 'unconfirmed' || this.#link !== 'connected') return
    const { message, rev, refused, mayHaveArrived } = outbox
    this.#relinked = false
    this.#set({ kind: 'checking', message, rev, refused, mayHaveArrived })
    let result: Sent | null
    try {
      result = await this.#recover(rev)
    } catch (err) {
      if (this.project === START && err instanceof Refused) return this.#refused(err, message, rev, mayHaveArrived)
      this.#set({ kind: 'unconfirmed', message, rev, refused: errorText(err), mayHaveArrived })
      if (this.#relinked) return this.settle()
      return
    }
    if (result !== null) return this.#done(result)
    // The computer retired the revision, so the draft comes back, and the next send saves it as a new one.
    this.#restore(message, refused, mayHaveArrived)
  }
}
