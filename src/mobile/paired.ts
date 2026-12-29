import type { ListedDesign } from './designs'
import { chatEvent, type ChatListener } from './live'
import { Sender, type Link } from './outbox'
import { errorText, pairing, remoteJson, storage, Unreachable, watchLink, type Computer } from './remote'
import type { Roles } from './ChatScreen'
import { START, type ModelFile } from '../../sidecar/src/protocol'
import { isPart } from '../../sidecar/src/fileKinds'

/** What the paired screen shows. A new object each time anything in it changes, so React can read it as a snapshot. */
export interface PairedView {
  /** The chat list as last read, or as kept from the last launch. Null until one is read. */
  chats: ListedDesign[] | null
  /** Older Mac file lists still queued or in flight. Never saved with the designs. */
  checkingParts: ReadonlySet<string>
  /** Kept with the list. Older versions saved no time. */
  readMs: number | null
  reading: boolean
  link: Link
  /** Counts the messages the computer took from this device. */
  sends: number
  created?: string
  /** The send answer covers the gap before a list read includes the project. */
  opening?: ListedDesign
  /** Counts the times the link came up again. */
  reconnects: number
  /** Send waits: a write to the computer is out, or the pairs it kept are not read yet. */
  held: boolean
  /** Why the last list read or role pick failed. */
  error: string | null
  /** Why the last Forget failed. Its own line, so a list read after it does not clear it. */
  forgetError: string | null
}

const api = (path: string) => `/api/v1${path}`

/**
 * The chat list as last read, with the pairing it came from, so a person can open a chat and its draft while the
 * computer is out of reach. A list kept for another pairing is never shown.
 */
const CHATS_KEY = 'm3d.chats'

type KeptList = { pairing: string; chats: ListedDesign[]; readMs?: number }

function savedChats(pairing: string): KeptList | null {
  // No storage, as in a private window, reads as nothing kept: the list waits for the computer.
  const saved = storage().get(CHATS_KEY)
  if (saved === null) return null
  try {
    const kept = JSON.parse(saved) as KeptList
    return kept.pairing === pairing && Array.isArray(kept.chats) ? kept : null
  } catch {
    // A list this device cannot read waits for the computer too.
    return null
  }
}

/**
 * Drops the kept chat list, once the device forgot its computer, and at a launch that finds no pairing, as after a
 * Forget the app closed in the middle of.
 */
export function dropKeptChats() {
  storage().remove(CHATS_KEY)
}

/**
 * Whether an event from the computer's stream says a chat changed, as when the desktop picked a new pair. It carries no
 * order against this device's own saves, so it only asks for a fresh read of the list.
 */
const isProjectEvent = (event: unknown) => typeof event === 'object' && event !== null && 'type' in event && event.type === 'project'

/**
 * The paired computer: its chats, the link to it, one outbox per chat, and the one lane its writes take. Role picks and
 * sends go out in the order the person made them, from any chat screen: a pick before Send applies to that message, and
 * a pick after it to the next one. Forget acts at once: no write still waiting goes out after it. The list shows each
 * chat's newest requested pair, and each time the lane drains, or a Forget fails, it is read again, so it ends on what
 * the computer kept.
 *
 * Send waits (`held`, and `confirmed` at the moment of a tap) from the start of each write, and from the moment the link
 * comes up, until a list read after them shows the pairs the computer holds. So a message never goes out with a pair
 * other than the one shown, even when the desktop changed the pair while a write was out and its event was not applied.
 *
 * `commit` runs a change whose render must land before the caller's task ends, so a tap already queued behind it sees
 * it. The paired screen passes React's `flushSync`.
 */
export class PairedComputer {
  #view: PairedView
  readonly #heard = new Set<() => void>()
  readonly #listeners = new Set<ChatListener>()
  /** One outbox per chat for this pairing, so a chat opened again finds the send it left going out. */
  readonly #senders = new Map<string, Sender>()
  #lane = Promise.resolve()
  /** Writes started and finished. A list read while one was out, or before one began, may hold an older pair. */
  #started = 0
  #finished = 0
  /** Counts Forget taps. A write waiting when one came never goes out, even if that Forget then fails. */
  #forgets = 0
  /** Set the moment the person taps Forget. From then on the old pairing opens no chat, keeps no list, and hears no chat event. */
  #closing = false
  /** Counts list reads. Each read takes the next number. */
  #lists = 0
  /** The list reads still on their way. A read leaves as it settles, before anything else hears of it. */
  readonly #out = new Set<number>()
  /** The newest read whose answer was taken. An older one that answers later is dropped. */
  #applied = 0
  /** The number of the last read begun before the latest hold. Its answer and those before it are dropped. */
  #heldAt = 0
  /** Each chat's newest turn event by its `seq`: whether a turn runs, and how many list reads were asked for before it. */
  readonly #turns = new Map<string, { running: boolean; reads: number; seq: number }>()
  /** How many list reads were asked for before the newest event that a turn began or ended. Those reads may lack what it made. */
  #changedAt = 0
  /** Whether the link is up, as the newest link message said. */
  #connected = false
  /** Whether the error shown came from a list read, so the next read that works takes it away. */
  #listFailed = false
  /** Called once Forget worked, after the computer and this device's list of its chats are gone. */
  readonly #forgot: () => void
  readonly #commit: (change: () => void) => void
  /** Called once for each message the computer took. */
  readonly #sent: () => void

  constructor(
    readonly computer: Computer,
    forgot: () => void,
    commit: (change: () => void) => void = (change) => change(),
    sent: () => void = () => {},
  ) {
    this.#forgot = forgot
    this.#commit = commit
    this.#sent = sent
    const kept = savedChats(computer.id)
    this.#view = {
      // A saved empty list cannot tell us there are still no designs.
      chats: kept?.chats.length ? kept.chats : null,
      checkingParts: new Set(),
      readMs: kept?.readMs ?? null,
      reading: false,
      link: 'connecting',
      sends: 0,
      reconnects: 0,
      held: false,
      error: null,
      forgetError: null,
    }
  }

  subscribe = (heard: () => void) => {
    this.#heard.add(heard)
    return () => this.#heard.delete(heard)
  }

  view = () => this.#view

  #set(change: Partial<PairedView>) {
    this.#view = { ...this.#view, ...change }
    for (const heard of this.#heard) heard()
  }

  /** Holds Send, or lets it go. A read begun before a hold cannot know what made it, so only a read begun after it may let Send go. */
  #hold(held: boolean) {
    if (held) this.#heldAt = this.#lists
    this.#set({ held })
  }

  /** Whether Send may go now, from this record rather than the last drawn screen, so a tap that lands before the screen redraws sends nothing either. */
  confirmed = () => this.#connected && !this.#view.held && this.#finished === this.#started

  /** Whether Forget runs, so the old pairing opens no chat. */
  forgetting = () => this.#closing

  /** Follows the link to the computer. The link stays current while Forget waits, so a Forget that fails leaves it right. */
  watch() {
    watchLink((message) => {
      if (message.kind === 'connected') {
        // Pairs changed elsewhere while the link was down were not heard, so Send waits for a list read started now.
        // The hold lands in the same render as the link, so Send is never on in between, and the new read drops any
        // read begun before the link came back, so an older answer cannot let Send go.
        if (this.#connected) return
        this.#connected = true
        // What was said while the link was down was not heard, so a chat opened before now hears nothing more. The
        // screen opens it again with a whole read, which has whatever comes until then.
        this.#listeners.clear()
        this.#hold(true)
        this.#set({ link: 'connected', error: null, reconnects: this.#view.reconnects + 1 })
        this.refresh()
        // The start sheet checks for new/send before it lets the sender recover a start.
        for (const sender of this.#senders.values()) if (sender.project !== START) sender.link('connected')
        return
      }
      if (message.kind === 'offline') {
        this.#connected = false
        if (this.#view.link === 'offline') return
        this.#set({ link: 'offline' })
        for (const sender of this.#senders.values()) sender.link('offline')
        return
      }
      if (this.#closing) return
      const change = chatEvent(message.event)
      if (change !== null) {
        // A chat that is not open still learns whether its turn runs, so it shows the right Send when it opens again.
        this.#senders.get(change.project)?.setRunning(change.running, change.seq)
        for (const heard of this.#listeners) heard(change)
        // The computer numbers an event before it reads what the event says, so an older one can come after a newer one.
        // It changes nothing shown. One that says otherwise tells of a turn not heard of, so the list is read again.
        const last = this.#turns.get(change.project)
        const late = last !== undefined && change.seq < last.seq
        // The computer says a turn began or ended only here. The row says so at once, and one list read brings what the
        // turn made. The turn's other events tell nothing new, so they read nothing. A chat not listed yet is held
        // against its last event.
        const { chats } = this.#view
        const known = late ? last : (chats?.find((chat) => chat.id === change.project)?.status ?? last)
        if (!late) this.#turns.set(change.project, { running: change.running, reads: this.#lists, seq: change.seq })
        if (known?.running !== change.running) {
          this.#changedAt = this.#lists
          if (chats !== null && !late) this.#set({ chats: this.#withTurns(chats, this.#applied) })
          // While this device's own writes are out, the read after them brings it.
          if (this.#finished === this.#started) this.refresh()
        }
      }
      // A chat changed on the computer, maybe its pair. The event may be older than a pair this device already
      // confirmed, so it changes nothing shown: Send waits while a new list read, which drops any older one, shows the
      // pair the computer holds. While this device's own writes are out, the read after them shows it.
      if (isProjectEvent(message.event) && this.#finished === this.#started) {
        // Send turns off before this event's task ends, so a tap already queued behind it finds it off.
        this.#commit(() => this.#hold(true))
        this.refresh()
      }
    }).catch((err) => this.#set({ error: errorText(err) }))
  }

  /**
   * `chats` with what each turn event says, where the event came after list read `request` was asked for. The computer
   * may have answered that read before the turn began or ended (`flow/DesignRow.tla`).
   */
  #withTurns(chats: ListedDesign[], request: number): ListedDesign[] {
    return chats.map((chat) => {
      const turn = this.#turns.get(chat.id)
      if (turn === undefined || turn.reads < request || turn.running === chat.status.running) return chat
      return { ...chat, status: { ...chat.status, running: turn.running } }
    })
  }

  // v0.4.0 omits part counts. Only the latest list queues work, and a slow file read occupies just one slot.
  readonly #missing = new Map<string, string>()
  readonly #partReads = new Set<string>()

  #queueParts(listed: ListedDesign[]) {
    this.#missing.clear()
    const previous = new Map(this.#view.chats?.map(({ id, status }) => [id, status]))
    return listed.map((chat) => {
      const { id, status } = chat
      if (status.parts !== undefined || status.printFiles) return chat
      this.#missing.set(this.#partKey(id, status.lastMs), id)
      // Keep a known model visible during a refresh. Never infer emptiness from a previous list.
      const known = previous.get(id)
      if (known?.lastMs !== status.lastMs || !known.parts) return chat
      return { ...chat, status: { ...status, parts: known.parts } }
    })
  }

  #fillParts() {
    for (const [key, id] of this.#missing) {
      if (this.#closing || this.#partReads.size >= 4) break
      if (this.#partReads.has(key)) continue
      this.#partReads.add(key)
      void this.#readParts(id, key)
    }
  }

  #partKey(id: string, lastMs: number) {
    return `${this.#forgets}:${lastMs}:${id}`
  }

  async #readParts(id: string, key: string) {
    try {
      const parts = await remoteJson<ModelFile[]>(api(`/chats/${encodeURIComponent(id)}/files`))
        .then((files) => files.filter(({ rel }) => isPart(rel)).length)
        .catch(() => undefined)
      const { chats, readMs } = this.#view
      if (this.#closing || !chats || !this.#missing.delete(key)) return
      const checkingParts = new Set(this.#missing.values())
      if (parts === undefined) return this.#set({ checkingParts })
      const chat = chats.find((item) => item.id === id)
      if (!chat) return
      const status = { ...chat.status, parts }
      const updated = chats.map((item) => item === chat ? { ...chat, status } : item)
      this.#set({ chats: updated, checkingParts })
      storage().set(CHATS_KEY, JSON.stringify({ pairing: this.computer.id, chats: updated, readMs }))
    } finally {
      this.#partReads.delete(key)
      this.#fillParts()
    }
  }

  /**
   * Reads the chat list. While the computer is away, the list from the last read stands, and the link says why it is
   * not newer. A read that fails while the link is up, or while Send waits on it, shows why. A read that ends after the
   * device forgot the computer keeps nothing.
   */
  refresh = () => {
    const request = ++this.#lists
    const before = this.#started
    const quiet = this.#finished === before
    this.#out.add(request)
    this.#set({ reading: true })
    remoteJson<ListedDesign[]>(api('/chats')).then(
      (answer) => {
        this.#out.delete(request)
        // A newer read that failed does not drop this answer, but one that succeeded does, and so does a hold since.
        if (request <= this.#applied || request <= this.#heldAt || !quiet || this.#started !== before || this.#closing) return
        this.#applied = request
        const turns = this.#withTurns(answer, request)
        const listed = this.#queueParts(turns)
        const readMs = Date.now()
        // The pairs and the release of Send land in one render, so Send never lets go while the old pairs show.
        this.#commit(() => {
          const opening = this.#view.opening
          this.#set({
            chats: listed, readMs, checkingParts: new Set(this.#missing.values()),
            opening: opening && !listed.some((chat) => chat.id === opening.id) ? opening : undefined,
          })
          this.#hold(false)
        })
        if (this.#listFailed) {
          this.#listFailed = false
          this.#set({ error: null })
        }
        // With no storage the save is lost, and the next launch reads the list from the computer.
        storage().set(CHATS_KEY, JSON.stringify({ pairing: this.computer.id, chats: listed, readMs }))
        // An answer asked for before a turn began or ended lacks what the turn made, so one more read brings it, unless
        // a newer read is still on its way. One that failed is not.
        const behind = this.#changedAt >= request || turns.some((chat, at) => chat !== answer[at])
        if (behind && !this.#out.has(this.#lists)) this.refresh()
        this.#fillParts()
      },
      (err) => {
        this.#out.delete(request)
        if (request !== this.#lists || !(this.#view.held || this.#connected || !(err instanceof Unreachable))) return
        this.#listFailed = true
        this.#set({ error: errorText(err) })
      },
    ).finally(() => {
      if (request === this.#lists) this.#set({ reading: false })
    })
  }

  /** Clears the error shown and reads the list again, as Refresh and Try again do. */
  retry = () => {
    this.#set({ error: null })
    this.refresh()
  }

  /** Runs a write to the computer after every write before it. Send waits from its start until the read after the lane drains. */
  #write<T>(work: () => Promise<T>): Promise<T> {
    this.#started += 1
    this.#hold(true)
    const run = this.#lane.then(work)
    this.#lane = run.then(
      () => undefined,
      () => undefined,
    )
    return run.finally(() => {
      this.#finished += 1
      if (!this.#closing && this.#finished === this.#started) this.refresh()
    })
  }

  /** Asks the computer for a new pair for `chat`, shown at once. */
  pick = (chat: string, change: Partial<Roles>) => {
    // A pick still waiting when Forget is tapped never goes out, even if that Forget fails. A send holds itself back
    // while Forget runs, and goes on if it fails.
    const forgetsBefore = this.#forgets
    // The write holds Send before the new pair shows, so no one who hears the change finds Send still on.
    const written = this.#write(() =>
      this.#closing || this.#forgets !== forgetsBefore
        ? Promise.resolve(undefined)
        : remoteJson<Roles>(`${api('/chats')}/${encodeURIComponent(chat)}/roles`, { method: 'PUT', body: change }),
    )
    this.#set({ chats: this.#view.chats?.map((c) => (c.id === chat ? { ...c, ...change } : c)) ?? null })
    written.catch((err: unknown) => {
      // The write held Send when it began, and the lane's read after it lets Send go with the pair the computer kept.
      this.#listFailed = false
      this.#set({ error: errorText(err) })
    })
  }

  /** The chat's one outbox for this pairing, the same each time the chat opens. */
  sender = (project: string) => {
    let sender = this.#senders.get(project)
    if (sender === undefined) {
      if (this.#closing) throw new Error('This device is forgetting the computer, so it opens no chat.')
      // A send takes the lane, so it goes out after every pick before it and before every pick after it.
      sender = new Sender(
        project,
        project === START ? 'connecting' : this.#view.link,
        ({ created }) => {
          if (created && this.#closing) return
          const sends = this.#view.sends + 1
          if (created) {
            const { id, title, createdMs, model: lead, helper, printed } = created
            const status = { running: this.#turns.get(id)?.running ?? false, printed: !!printed, printFiles: 0, lastMs: createdMs }
            this.#set({ sends, created: id, opening: { id, title, createdMs, lead, helper, status } })
            if (this.#finished === this.#started) this.refresh()
          } else this.#set({ sends })
          this.#sent()
        },
        (work) => this.#write(work),
      )
      this.#senders.set(project, sender)
    }
    return sender
  }

  /** Hears each chat change the computer streams, until the link comes up again or the returned function is called. */
  listen = (heard: ChatListener) => {
    this.#listeners.add(heard)
    return () => this.#listeners.delete(heard)
  }

  /**
   * Forgets the computer. Every sender pauses before anything waits, so nothing goes to the computer. Its draft writes
   * already queued land before Rust clears the drafts. A Forget that fails lets the same senders go on, with their
   * newest words.
   */
  forget = async () => {
    // A second tap while a Forget runs would pause senders the first one may yet resume.
    if (this.#closing) return
    this.#closing = true
    this.#missing.clear()
    this.#set({ forgetError: null })
    this.#forgets += 1
    const paused = [...this.#senders.values()]
    await Promise.all(paused.map((sender) => sender.pause()))
    try {
      await pairing.forget()
    } catch (err) {
      this.#closing = false
      for (const sender of paused) sender.resume()
      // A pick this Forget dropped never went out, and a list the computer sent while Forget waited was dropped, so Send
      // waits for the read that shows the pairs the computer kept.
      // The error shown before the Forget goes now. One a write still in the lane gives later stays.
      this.#set({ forgetError: errorText(err), error: null })
      this.#hold(true)
      // The read starts after every write still in the lane, since a read that overlaps a write is dropped. It then
      // follows the lane's own read, so either one that works lets Send go.
      void this.#lane.then(this.refresh)
      return
    }
    dropKeptChats()
    for (const sender of paused) sender.close()
    this.#senders.clear()
    this.#forgot()
  }
}
