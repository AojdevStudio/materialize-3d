/**
 * Chats: one Pi conversation per project. A send commits the message, the settings its turn runs with, and the
 * removal of the draft that holds the message together. A turn that stops before its answer waits with the fix named,
 * and continues once it is fixed. The window sees committed entries only.
 */
import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { extname, join, relative } from 'node:path'
import type { Context } from '@earendil-works/chord'
import { awaitWithContext, BACKGROUND_CONTEXT, withCancel } from '@earendil-works/chord/context'
import type { ImageContent, Models, TextContent } from '@earendil-works/pi-ai'
import {
  type Conversation,
  ConversationBusy,
  type ConversationId,
  configure,
  defineDoc,
  type EntryRecord,
  type Extension,
  LiveDoc,
  type RunFailure,
  type Tx,
  type WatchHandle,
} from '@earendil-works/pi-durable'
import type { ConversationView } from '@earendil-works/pi-durable'
import { nullable, obj, opt, str } from '@earendil-works/pi-schema'
import { leaves } from './agent'
import type { Busy } from './busy'
import type { Engines, Kit } from './engines'
import { type SentMessage, UserMessage } from './entries'
import { folderSummary } from './folder'
import { copyAttachments } from './pictures'
import { modelName, newest } from './offered'
import {
  type AppliedSizes,
  ASTRA,
  ASTRA_MODEL,
  type ChatEntry,
  type ChatView,
  DEFAULT_PROVIDER,
  type Engine,
  type Handoff,
  type HandoffProgress,
  HELPER,
  type ModelChoice,
  type Project,
  type ProjectStatus,
  type RestoreVersionResult,
  type SaveVersionResult,
  type SentRoles,
  type SidecarEvent,
  START,
  type Turn,
  type VersionsView,
  type Waiting,
} from './protocol'
import { isLoginFailure, isRetired } from './inference'
import { deviceDraft, DraftChanged, EngineChanged, RoleRetired, sendName, type Store } from './store'
import { clearSizeNote, rebuild, sizeNote, wasResized } from './rebuild'
import { chatEntry } from './transcript'
import {
  clearRestoreNote,
  extractTurnChecks,
  keepUnsaved,
  readVersions,
  restoreNote,
  restoreVersion as restoreSavedVersion,
  saveVersion as saveSavedVersion,
  versionFailure,
} from './versions'

const context: Context = BACKGROUND_CONTEXT

/** A model as the window or a paired device names it, before `Chats` checks that pi-ai can run it. */
export const model = obj({ provider: str(), modelId: str() })
/** The roles a send carries or a role change saves. `helper: null` lets the lead work alone. */
export const roles = obj({ lead: opt(model), helper: opt(nullable(model)) })

/** What a project's current turn runs with, frozen in the commit that sent it. */
const TurnDoc = defineDoc<{ turn: Turn | null; stopping?: string; retried?: string[]; versionedWork?: string }>({
  kind: 'm3d.turn',
  version: 1,
  scope: 'conversation',
  history: 'latest',
  fork: 'initial',
  initial: () => ({ turn: null }),
  checkpointWhen: () => true,
})

/**
 * Why a project's turn waits, and the run failure that was read, so one failure is read once. `tool` marks a wait a
 * running tool holds, such as Astra's for a sign-in: the tool goes on by itself, so nothing continues the run. Cleared
 * in the commit that sends, retries, or resumes, or by the tool once its wait ends. `saves` is how many times the
 * turn's provider login was saved when the turn last went out, so a refusal can tell a login saved since then.
 */
const WaitingDoc = defineDoc<{ waiting: Waiting | null; failure: number | null; tool: boolean; saves: number | null }>({
  kind: 'm3d.waiting',
  version: 1,
  scope: 'conversation',
  history: 'latest',
  fork: 'initial',
  initial: () => ({ waiting: null, failure: null, tool: false, saves: null }),
  checkpointWhen: () => true,
})

/**
 * The one writer of a chat's waiting record: why its turn waits now, or null. The wait is the turn's own unless `tool`
 * says a running tool holds it, so every other write lets go a wait a tool held. `kept` leaves that mark as it was,
 * which only a turn that goes on asks for. `failure` and `saves` change only when given.
 */
async function wait(
  tx: Tx,
  conversation: ConversationId,
  waiting: Waiting | null,
  { tool = false, failure, saves }: { tool?: boolean | 'kept'; failure?: number; saves?: number | undefined } = {},
): Promise<void> {
  const record = await tx.doc(WaitingDoc, conversation)
  record.waiting = waiting
  if (tool !== 'kept') record.tool = tool
  if (failure !== undefined) record.failure = failure
  if (saves !== undefined) record.saves = saves
}

const IMAGE_TYPES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' }
/** Attachments that go to the model as pictures. Every other file goes as its path in the message. */
const PICTURE = /\.(png|jpe?g|gif|webp|heic|heif)$/i
/** Models read pictures up to about 5 MB. Larger ones, and HEIC photos, go as a smaller JPEG on macOS. */
const MAX_IMAGE_BYTES = 3_500_000

export interface ChatsOptions {
  store: Store
  models: Models
  extension: Extension
  /** What a turn on each engine runs with on this machine now. A send on one waits until it is ready. */
  engines: Engines
  version: string
  busy: Busy
  emit(event: SidecarEvent): void
}

/**
 * A path the window or a phone named in a project: a regular file inside the project folder where it really leads,
 * links followed. Anything else, such as a pipe that would hold every read, is refused.
 */
export function inside(folder: string, rel: string): string {
  const path = join(folder, rel)
  const back = relative(realpathSync.native(folder), realpathSync.native(path))
  if (back === '' || leaves(back) || !statSync(path).isFile()) throw new Error(`${rel} is not a file in the project folder`)
  return path
}

/** A picture the model can read: as it is, or on macOS as a JPEG made with `sips`. Undefined when neither works. */
function picture(folder: string, rel: string): ImageContent | undefined {
  const path = inside(folder, rel)
  const type = IMAGE_TYPES[extname(rel).toLowerCase()]
  if (type !== undefined && statSync(path).size <= MAX_IMAGE_BYTES) {
    return { type: 'image', data: readFileSync(path).toString('base64'), mimeType: type }
  }
  if (process.platform !== 'darwin') return undefined
  // The JPEG is made in a folder of its own outside the project, so no link in the project can steer where it is written.
  const scratch = mkdtempSync(join(tmpdir(), 'm3d-send-'))
  try {
    const out = join(scratch, 'picture.jpg')
    const converted = Bun.spawnSync(['sips', '-s', 'format', 'jpeg', '-Z', '2000', path, '--out', out])
    if (converted.exitCode !== 0) return undefined
    return { type: 'image', data: readFileSync(out).toString('base64'), mimeType: 'image/jpeg' }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

/**
 * The message the model reads: the text, a note naming where each attachment is saved, and each picture as a picture.
 * A file that is not a picture, such as a PDF, 3MF, or STL, goes by its path only, for the agent to open itself. So does
 * a picture the model cannot read, such as a HEIC photo that could not be made a JPEG.
 */
function userContent(
  folder: string,
  text: string,
  attachments: string[],
): { content: string | (TextContent | ImageContent)[]; shown: string[]; named: string[] } {
  const read = attachments.filter((rel) => PICTURE.test(rel)).map((rel) => ({ rel, image: picture(folder, rel) }))
  const shown = read.flatMap(({ rel, image }) => (image === undefined ? [] : [rel]))
  const named = [
    ...attachments.filter((rel) => !PICTURE.test(rel)),
    ...read.flatMap(({ rel, image }) => (image === undefined ? [rel] : [])),
  ]
  let note = ''
  if (shown.length > 0) note += `\n\n(Pictures attached, saved in this folder as: ${shown.join(', ')})`
  if (named.length > 0) note += `\n\n(Files attached, saved in this folder as: ${named.join(', ')})`
  const content = note === '' ? text : [{ type: 'text' as const, text: `${text}${note}` }, ...read.flatMap(({ image }) => image ?? [])]
  return { content, shown, named }
}

/** A chat's state as one read found it, and that read's place in the order of reads. */
type State = {
  running: boolean
  waiting: Waiting | null
  turn: Turn | null
  handoffs: HandoffProgress[]
  failure: RunFailure | undefined
  seq: number
}

const workOf = (turn: Turn | null) => turn === null ? null : turn.work ?? turn.requestId

type DeviceWork = { device: string; work: string }

/** What the window sees of a chat. Every view and `chat` event is made here. */
const view = (project: string, entries: ChatEntry[], { running, waiting, turn, handoffs, seq }: State): ChatView => ({
  project,
  entries,
  running,
  waiting,
  turn,
  work: workOf(turn),
  handoffs,
  seq,
})

/**
 * A send refused before it committed: the agent still works on the last message, the role it would run with is
 * retired, or this machine cannot run the chat's engine now, as `message` says. Nothing is sent.
 */
class SendRefused extends Error {
  constructor(
    message: string,
    readonly reason: 'working' | 'retired' | 'engine',
  ) {
    super(message)
  }
}

/**
 * What a paired device's send came to: the project its message is in, or why the revision never goes out, with the words
 * the device shows. `changed` is a draft saved again or settled since `rev`. `working`, `retired`, and `engine` also retire `rev`,
 * so a later send of it is `changed`. A start that is refused keeps `rev`, so the device can ask again once the cause is
 * gone.
 */
type DeviceSend = { sent: Project } | { refused: 'changed' | 'working' | 'retired' | 'engine'; message: string }

export class Chats {
  readonly #o: ChatsOptions
  /** A send writes attachments before its live run appears in Pi. Replays can prepare the same draft together. */
  readonly #preparing = new Map<string, number>()
  readonly #rebuilds = new Map<string, { cancel(): void; done: Promise<boolean> }>()
  /** Exclusive lock for saving or restoring a project's versions so they never overlap turns or rebuilds. */
  readonly #versionOps = new Set<string>()
  /** Size changes that run or wait for startup, so a stop or a quit ends either. */
  readonly #sizeJobs = new Set<{ project: string; cancel: () => void }>()
  readonly #reconciled = Promise.withResolvers<void>()
  #settled = false
  /** One abort per saved stop. Other stops of the same run wait for it. */
  readonly #stops = new Map<string, Promise<void>>()
  readonly #boot = Promise.withResolvers<void>()
  readonly #watches = new Map<string, WatchHandle<ConversationView>>()
  /**
   * The watches on helper conversations whose call still runs, by that conversation's id, with the chat they show in.
   * Each is kept while it starts, so two reads at once start one watch.
   */
  readonly #helperWatches = new Map<number, { project: string; watch: Promise<WatchHandle<ConversationView> | undefined> }>()
  /** By project, the order of the newest read whose helpers the watches follow. */
  readonly #helperReads = new Map<string, number>()
  /** The newest entry each watched chat has sent the window. */
  readonly #sent = new Map<string, number>()
  #seq = 0
  /** Tools waiting for a sign-in, by provider. */
  readonly #signIns = new Map<string, Set<() => void>>()

  constructor(options: ChatsOptions) {
    this.#o = options
    void this.#reconciled.promise.catch(() => {})
  }

  cancelRebuilds(): void {
    for (const { cancel } of this.#sizeJobs) cancel()
  }

  #projectBusy(id: string): boolean {
    return this.#preparing.has(id) || this.#rebuilds.has(id) || this.#versionOps.has(id)
  }

  async #chatActive(conversation: ConversationId): Promise<boolean> {
    return this.#o.store.harness.commit(async (tx) => {
      const live = await tx.doc(LiveDoc, conversation)
      const waiting = await tx.doc(WaitingDoc, conversation)
      const record = await tx.doc(TurnDoc, conversation)
      const unread = live.runFailure && live.runFailure.reason !== 'aborted' && waiting.failure !== live.runFailure.taskId
      return Boolean(live.run || record.stopping || waiting.waiting || unread)
    }, context)
  }

  /** Lazily captures Version 1 for a pre-feature design that already has a model on disk. */
  async #ensureInitialVersion(project: Project): Promise<void> {
    const { store } = this.#o
    if (readVersions(store.projectsDir, project.id).versions.length > 0) return
    const conversation = await this.#conversationOf(project)
    const entries = await this.#entries(conversation)
    const firstUser = entries.find(
      (entry): entry is Extract<ChatEntry, { kind: 'user' }> | Extract<ChatEntry, { kind: 'imported'; role: 'user' }> =>
        entry.kind === 'user' || (entry.kind === 'imported' && entry.role === 'user'),
    )
    const lastAssistant = [...entries].reverse().find((entry) => entry.kind === 'assistant')
    const toolTexts = entries
      .filter((entry): entry is Extract<ChatEntry, { kind: 'tool' }> => entry.kind === 'tool' && !entry.failed)
      .map((entry) => entry.text)
    const saved = saveSavedVersion(store.projectsDir, project, {
      source: 'initial',
      onlyIfEmpty: true,
      ...(firstUser?.text ? { prompt: firstUser.text } : {}),
      ...(lastAssistant?.kind === 'assistant' ? { assistantEntryId: lastAssistant.id } : {}),
      checks: extractTurnChecks(toolTexts),
    })
    if (saved.ok && saved.created) this.#o.emit({ type: 'versions', ...saved.view })
  }

  async #keepBeforeTurn(project: Project): Promise<void> {
    const { store } = this.#o
    try {
      // A send over a running turn is refused later, and finds the part half changed. That turn's own send kept what was there.
      if ((await store.harness.snapshot(LiveDoc, project.conversation as ConversationId, context))?.run) return
      await this.#ensureInitialVersion(project)
      const kept = keepUnsaved(store.projectsDir, project, 'Before your next message')
      if (kept?.ok === false) throw new Error(kept.reason)
      if (kept?.created) this.#o.emit({ type: 'versions', ...kept.view })
    } catch (error) {
      console.error(JSON.stringify({ event: 'versions.keep.failed', project: project.id, error: String(error) }))
      throw new Error(versionFailure(error, 'Could not keep your current part as a version, so the message was not sent. Try again.'))
    }
  }

  async listVersions(id: string): Promise<VersionsView> {
    const { store } = this.#o
    const project = await store.project(id)
    if (!this.#projectBusy(id) && readVersions(store.projectsDir, id).versions.length === 0) {
      this.#versionOps.add(id)
      try {
        if (!(await this.#chatActive(project.conversation as ConversationId))) {
          await this.#ensureInitialVersion(project)
        }
      } finally {
        this.#versionOps.delete(id)
      }
    }
    return readVersions(store.projectsDir, id)
  }

  async saveVersion(id: string, options: { source?: 'sizes' | 'auto'; label?: string } = {}): Promise<SaveVersionResult> {
    const { store, busy } = this.#o
    if (this.#projectBusy(id)) return { ok: false, reason: 'This design is busy. Try again when it finishes.' }
    let reserved = false
    try {
      return await busy.during(async () => {
        if (!this.#settled) await this.#reconciled.promise
        if (this.#projectBusy(id)) return { ok: false, reason: 'This design is busy. Try again when it finishes.' }
        this.#versionOps.add(id)
        reserved = true
        const project = await store.project(id)
        if (await this.#chatActive(project.conversation as ConversationId)) {
          return { ok: false, reason: 'Finish the current chat turn before saving a version.' }
        }
        const saved = saveSavedVersion(store.projectsDir, project, {
          source: options.source ?? 'sizes',
          ...(options.label !== undefined ? { label: options.label } : {}),
        })
        if (saved.ok) this.#o.emit({ type: 'versions', ...saved.view })
        return saved
      })
    } catch (error) {
      return { ok: false, reason: versionFailure(error, 'Could not save this version.') }
    } finally {
      if (reserved) this.#versionOps.delete(id)
    }
  }

  async restoreVersion(id: string, version: number): Promise<RestoreVersionResult> {
    const { store, busy } = this.#o
    if (this.#projectBusy(id)) return { ok: false, reason: 'This design is busy. Try again when it finishes.' }
    let reserved = false
    try {
      return await busy.during(async () => {
        if (!this.#settled) await this.#reconciled.promise
        if (this.#projectBusy(id)) return { ok: false, reason: 'This design is busy. Try again when it finishes.' }
        this.#versionOps.add(id)
        reserved = true
        const project = await store.project(id)
        if (await this.#chatActive(project.conversation as ConversationId)) {
          return { ok: false, reason: 'Finish the current chat turn before going back to an earlier version.' }
        }
        const result = restoreSavedVersion(store.projectsDir, project, version)
        if (result.ok) this.#o.emit({ type: 'versions', ...result.view })
        return result
      })
    } catch (error) {
      return { ok: false, reason: versionFailure(error, 'Could not go back to that version. Your current files are unchanged.') }
    } finally {
      if (reserved) this.#versionOps.delete(id)
    }
  }

  /** Captures a version after an agent turn finishes if the part changed. Idempotent across restarts and replays. */
  async #maybeVersionTurn(projectId: string, conversation: Conversation, state: State): Promise<void> {
    const work = workOf(state.turn)
    if (state.running || state.waiting !== null || work === null || this.#projectBusy(projectId)) return
    const { store } = this.#o
    const snap = await store.harness.snapshot(TurnDoc, conversation.id, context)
    if (snap?.stopping || snap?.versionedWork === work) return
    this.#versionOps.add(projectId)
    try {
      const eligible = await store.harness.commit(async (tx) => {
        const live = await tx.doc(LiveDoc, conversation.id)
        const waiting = await tx.doc(WaitingDoc, conversation.id)
        const record = await tx.doc(TurnDoc, conversation.id)
        const unread = live.runFailure && live.runFailure.reason !== 'aborted' && waiting.failure !== live.runFailure.taskId
        if (live.run || record.stopping || waiting.waiting || unread) return false
        return workOf(record.turn) === work && record.versionedWork !== work
      }, context)
      if (!eligible) return
      const project = await store.project(projectId)
      const entries = await this.#entries(conversation)
      const lastUserIdx = entries.map((e) => e.kind).lastIndexOf('user')
      const turnEntries = lastUserIdx >= 0 ? entries.slice(lastUserIdx) : entries
      const userEntry = lastUserIdx >= 0 ? (entries[lastUserIdx] as Extract<ChatEntry, { kind: 'user' }>) : undefined
      const lastAssistant = [...turnEntries].reverse().find((e): e is Extract<ChatEntry, { kind: 'assistant' }> => e.kind === 'assistant')
      if (lastAssistant !== undefined && !wasResized(store.projectsDir, project)) {
        const toolTexts = turnEntries
          .filter((e): e is Extract<ChatEntry, { kind: 'tool' }> => e.kind === 'tool' && !e.failed)
          .map((e) => e.text)
        const saved = saveSavedVersion(store.projectsDir, project, {
          source: 'turn',
          ...(userEntry?.text ? { prompt: userEntry.text } : {}),
          assistantEntryId: lastAssistant.id,
          checks: extractTurnChecks(toolTexts),
        })
        if (saved.ok && saved.created) this.#o.emit({ type: 'versions', ...saved.view })
      }
      await store.harness.commit(async (tx) => {
        const record = await tx.doc(TurnDoc, conversation.id)
        if (workOf(record.turn) === work) record.versionedWork = work
      }, context)
    } catch (error) {
      console.error(JSON.stringify({ event: 'versions.turn.failed', project: projectId, error: String(error) }))
    } finally {
      this.#versionOps.delete(projectId)
    }
  }

  async applySizes(id: string, values: Record<string, number>): Promise<AppliedSizes> {
    const { store, busy } = this.#o
    if (this.#projectBusy(id)) return { ok: false, reason: 'This design is busy. Try again when it finishes.' }
    const job = withCancel(context)
    const done = Promise.withResolvers<boolean>()
    let rebuilding = false
    let reserved = false
    const entry = { project: id, cancel: job.cancel }
    this.#sizeJobs.add(entry)
    try {
      return await busy.during(async () => {
        if (!this.#settled) await awaitWithContext(this.#reconciled.promise, job.context)
        if (this.#projectBusy(id)) return { ok: false, reason: 'This design is busy. Try again when it finishes.' }
        this.#rebuilds.set(id, { cancel: job.cancel, done: done.promise })
        reserved = true
        const project = await store.project(id)
        const conversation = project.conversation as ConversationId
        // A retry or sign-in can only start from a wait. Read the wait and run in one commit so neither can slip through.
        if (await this.#chatActive(conversation)) return { ok: false, reason: 'Finish the current chat turn before changing sizes.' }
        await this.#ensureInitialVersion(project)
        rebuilding = true
        const result = await rebuild(store.projectsDir, project, values, job.context)
        if (result.ok) this.#o.emit({ type: 'versions', ...readVersions(store.projectsDir, id) })
        return result
      })
    } catch (error) {
      if (job.context.abortSignal?.aborted) return { ok: false, reason: 'The rebuild stopped.' }
      const message = error instanceof Error && !('code' in error) ? error.message.trim() : ''
      return { ok: false, reason: message || 'Could not rebuild this design. The original files are unchanged.' }
    } finally {
      this.#sizeJobs.delete(entry)
      if (reserved) this.#rebuilds.delete(id)
      done.resolve(rebuilding)
    }
  }

  async #conversation(project: string): Promise<Conversation> {
    return this.#conversationOf(await this.#o.store.project(project))
  }

  async #conversationOf(project: Project): Promise<Conversation> {
    const found = await this.#o.store.harness.conversation(project.conversation as ConversationId, context)
    if (found === undefined) throw new Error(`project ${project.id} has no conversation`)
    return found
  }

  async #entries(conversation: Conversation, after = 0): Promise<ChatEntry[]> {
    const entries: ChatEntry[] = []
    let cursor: Parameters<Conversation['entries']>[2]
    do {
      const page = await conversation.entries({ order: 'ascending', minEntryId: (after + 1) as EntryRecord['id'] }, 500, cursor, context)
      entries.push(...page.items.flatMap((entry) => chatEntry(entry) ?? []))
      cursor = page.next
    } while (cursor !== undefined)
    return entries
  }

  /**
   * A chat's state, with its order taken at once, before anything else is awaited, so a `chat.open` that reads
   * between two reads is ordered by when it read too.
   */
  async #state(conversation: Conversation): Promise<State> {
    const { harness } = this.#o.store
    const seq = this.#nextSeq()
    const [live, waiting, turn] = await Promise.all([
      harness.snapshot(LiveDoc, conversation.id, context),
      harness.snapshot(WaitingDoc, conversation.id, context),
      harness.snapshot(TurnDoc, conversation.id, context),
    ])
    // A helper call publishes its handoff in its details before the helper starts, so a call without one has not begun.
    const calls = (live?.tools ?? []).flatMap((slot) => {
      const handoff = slot.name === HELPER && slot.status !== 'done' ? (slot.details as { handoff?: Handoff } | undefined)?.handoff : undefined
      return handoff === undefined ? [] : [{ callId: slot.callId, handoff }]
    })
    const handoffs = await Promise.all(calls.map(({ callId, handoff }) => this.#progress(callId, handoff)))
    return { running: live?.run !== undefined, waiting: waiting?.waiting ?? null, turn: turn?.turn ?? null, handoffs, failure: live?.runFailure, seq }
  }

  /** How far a running helper call got: the steps its helper took so far, and the newest. */
  async #progress(callId: string, handoff: Handoff): Promise<HandoffProgress> {
    const child = await this.#o.store.harness.conversation(handoff.conversation as ConversationId, context)
    const calls = child === undefined ? [] : (await this.#entries(child)).flatMap((entry) => (entry.kind === 'assistant' ? entry.calls : []))
    const last = calls.at(-1)
    return { callId, handoff, steps: calls.length, last: last === undefined ? null : { name: last.name, args: last.args } }
  }

  /**
   * Keeps a watch on each helper conversation of `handoffs`, the chat's helper calls that still run, so each step a
   * helper takes reaches the window. The lead's watch does not see them. A watch whose call ended is dropped. Reads end
   * out of order, so only the newest read of the chat changes its watches: an older one that ends later, or is still
   * at work when a newer one starts, stops and starts none.
   */
  async #followHelpers(project: string, lead: Conversation, { handoffs, seq }: State): Promise<void> {
    if (seq < (this.#helperReads.get(project) ?? 0)) return
    this.#helperReads.set(project, seq)
    const newest = () => this.#helperReads.get(project) === seq
    const live = new Set(handoffs.map(({ handoff }) => handoff.conversation))
    for (const [id, followed] of [...this.#helperWatches]) {
      if (!newest()) return
      if (followed.project !== project || live.has(id)) continue
      this.#helperWatches.delete(id)
      await (await followed.watch)?.stop()
    }
    let attached = false
    for (const id of live) {
      // A watch this read started still gets the read below, which a newer read that found it in place does not give.
      if (!newest()) break
      if (this.#helperWatches.has(id)) continue
      const watch = this.#followHelper(id, () => this.#changed(project, lead))
      this.#helperWatches.set(id, { project, watch })
      await watch
      attached = true
    }
    // A step the helper committed after its progress was read but before its watch started wakes no one, so read the
    // chat once more. That read finds every watch in place, so it starts none and reads no further.
    if (attached) await this.#changed(project, lead)
  }

  /** Starts a watch on helper conversation `id` that calls `changed` on each of its commits. */
  async #followHelper(id: number, changed: () => Promise<void>): Promise<WatchHandle<ConversationView> | undefined> {
    const child = await this.#o.store.harness.conversation(id as ConversationId, context)
    if (child === undefined) return undefined
    const watch = await child.watch(context)
    watch.start(async (call) => {
      if (call.kind === 'value') await changed()
    })
    return watch
  }

  /** Read only the named entry, in this project's conversation. Imported messages can have photos too. */
  async photo(project: string, message: number, index: number): Promise<string | undefined> {
    const conversation = await this.#conversation(project)
    const id = message as EntryRecord['id']
    const { items } = await conversation.entries({ minEntryId: id, maxEntryId: id }, 1, undefined, context)
    const entry = items[0] && chatEntry(items[0])
    return entry && 'images' in entry ? entry.images[index] : undefined
  }

  /** The whole chat, and from now on its changes as `chat` events. */
  async open(project: string): Promise<ChatView> {
    const conversation = await this.#conversation(project)
    await this.#watch(project, conversation)
    const entries = await this.#entries(conversation)
    // The first read sets where the chat's changes start. A later read, as from a paired phone, leaves it, so an entry
    // another window has not heard yet still reaches it. A window merges entries by id, so one it holds is harmless.
    if (!this.#sent.has(project)) this.#sent.set(project, entries.at(-1)?.id ?? 0)
    const state = await this.#state(conversation)
    await this.#followHelpers(project, conversation, state)
    return view(project, entries, state)
  }

  async #watch(project: string, conversation: Conversation): Promise<void> {
    if (this.#watches.has(project)) return
    const watch = await conversation.watch(context)
    this.#watches.set(project, watch)
    watch.start(async (call) => {
      if (call.kind === 'value') await this.#changed(project, conversation)
    })
  }

  /**
   * The order of a read of a chat's state. It grows across sidecar runs too: a sidecar that starts again after a crash
   * reads after the one before it, so the window, which still holds that one's views, takes the new run's views. It
   * starts from the clock in microseconds, and each read is after the last.
   */
  #nextSeq(): number {
    this.#seq = Math.max(this.#seq + 1, Date.now() * 1000)
    return this.#seq
  }

  async #changed(project: string, conversation: Conversation): Promise<void> {
    let state = await this.#state(conversation)
    const failure = await this.#unread(conversation, state)
    if (failure !== undefined) {
      // The waiting document is not part of the view a watch follows, so its commit wakes no one: read it here.
      // A login saved since the turn went out lets it go on now: the sign-in that saved it found no wait to let go.
      if (await this.#read(conversation, failure, state.turn)) this.#resume(project, failure.taskId)
      state = await this.#state(conversation)
    }
    await this.#followHelpers(project, conversation, state)
    await this.#maybeVersionTurn(project, conversation, state)
    const entries = await this.#entries(conversation, this.#sent.get(project) ?? 0)
    if (entries.length > 0) this.#sent.set(project, entries.at(-1)?.id ?? 0)
    this.#o.emit({ type: 'chat', ...view(project, entries, state) })
  }

  /** The run failure in `state` that no read has recorded yet. A stop is the person's own, so it needs no read. */
  async #unread(conversation: Conversation, { failure }: State): Promise<RunFailure | undefined> {
    const recorded = (await this.#o.store.harness.snapshot(WaitingDoc, conversation.id, context))?.failure ?? null
    return failure !== undefined && failure.reason !== 'aborted' && failure.taskId !== recorded ? failure : undefined
  }

  /** Whether `turn` started on another version of the app. */
  #fromOtherVersion(turn: Turn | null): boolean {
    return turn !== null && turn.app !== this.#o.version
  }

  /**
   * Reads why a run stopped: a provider with no login, or a refused one, waits for a sign-in. A lead its provider
   * reported removed is recorded retired in this chat, and waits for the person to choose a lead again. Anything else
   * waits for a retry.
   * Resolves true when the login was missing or refused but a newer one was saved since the turn went out, so the
   * wait can be let go at once. The login read here may be older than that save, so only the save count, read in the
   * commit, decides. A turn from another version of the app is left to wait.
   */
  async #read(conversation: Conversation, failure: RunFailure, turn: Turn | null): Promise<boolean> {
    const { models, store } = this.#o
    const provider = turn?.model.provider ?? DEFAULT_PROVIDER
    const name = models.getProvider(provider)?.name ?? provider
    const auth = await models.getAuth(provider).catch(() => undefined)
    const detail = typeof failure.detail === 'string' ? failure.detail : failure.reason
    const login = auth === undefined || (failure.reason === 'model_error' && isLoginFailure(detail))
    const removed = !login && turn !== null && failure.reason === 'model_error' && isRetired(detail) ? turn.model : undefined
    const project = removed === undefined ? undefined : await store.projectOf(conversation.id)
    return store.harness.commit(async (tx) => {
      // A send that came after this failure started a new turn, which this failure must not hold.
      const current = await tx.doc(TurnDoc, conversation.id)
      if (current.stopping || workOf(current.turn) !== workOf(turn)) return false
      if ((await tx.doc(WaitingDoc, conversation.id)).failure === failure.taskId) return false
      const retired = removed === undefined || project === undefined ? undefined : await store.retire(tx, project, 'lead', removed)
      const waiting: Waiting = login
        ? { kind: 'login', provider, name, fix: `Sign in to ${name}. The message picks up where it stopped.` }
        : retired !== undefined
          ? { kind: 'error', detail: `${modelName(retired.model, store.catalog)}, the lead model, was retired by its provider.`, fix: 'Try again', retired }
          : { kind: 'error', detail, fix: 'Try again' }
      await wait(tx, conversation.id, waiting, { failure: failure.taskId })
      const sent = (await tx.doc(WaitingDoc, conversation.id)).saves
      // Read in this commit, so a sign-in either lands before it and is seen here, or after it and finds this wait.
      const saves = await store.loginSavesIn(tx, provider)
      return login && sent !== null && saves > sent && turn !== null && !this.#fromOtherVersion(turn)
    }, context)
  }

  /**
   * The final word on paired device `device`'s send of revision `rev` to `project`, after its answer was lost: true when
   * the chat holds its message. Otherwise the revision is retired in the same commit, so a send of it still on its way is
   * refused and the answer stays false. Nothing deletes the pictures a refused send copied into the project: no request
   * can tell for sure that a copy is not someone's file. A sweep at start that takes them is planned (#366).
   */
  async settle(device: string, project: string, rev: number): Promise<boolean> {
    const { store } = this.#o
    const conversation = await this.#conversation(project)
    return store.harness.commit(async (tx) => {
      await store.requireDevice(tx, device)
      if ((await tx.submissionByRequest(conversation.id, sendName(rev))) !== undefined) return true
      await store.retireDraft(tx, deviceDraft(device, project), rev)
      return false
    }, context)
  }

  /**
   * Sends paired device `device`'s draft for `project` saved as revision `rev`, as `send` does. A send refused before it
   * committed never goes out: one refused as `working` or `retired` leaves the draft in place, so it is settled before the
   * answer. A replay that already went out is the answer then, and otherwise the revision is retired, so a replay once the
   * agent is idle or the role changed sends nothing. Any other failure throws, and may have come after the commit.
   */
  async sendFromDevice(device: string, project: string | undefined, rev: number): Promise<DeviceSend> {
    try {
      return { sent: await this.#send(project, rev, undefined, 'manifold', device) }
    } catch (error) {
      if (project === undefined) await this.#showCutOff()
      if (error instanceof DraftChanged) return { refused: 'changed', message: error.message }
      if (!(error instanceof SendRefused)) throw error
      if (project !== undefined && await this.settle(device, project, rev)) return { sent: await this.#o.store.project(project) }
      return { refused: error.reason, message: error.message }
    }
  }

  /** Shows the window each project a paired device's cut-off start made, with its unsent message. */
  async #showCutOff(): Promise<void> {
    for (const { project, draft } of await this.#o.store.cutOff()) {
      this.#o.emit({ type: 'project', project })
      this.#o.emit({ type: 'draft', project: project.id, draft })
    }
  }

  /**
   * Sends the draft saved as revision `rev` under `key`, a project id or `START`, and answers the project it went to.
   * A project the start screen makes builds with `engine`. A send in a chat runs the chat's own.
   */
  async send(key: string, rev: number, pair: SentRoles | undefined, engine: Engine): Promise<Project> {
    if (pair !== undefined) this.#refuseUnrunnable(pair)
    return this.#send(key === START ? undefined : key, rev, pair, engine)
  }

  /**
   * Saves a project's roles, from the window or a paired device, and tells both. A model pi-ai cannot run is refused,
   * and the refusal saves neither role. A saved role lets go of the retirement its chat recorded for that role.
   */
  async setRoles(id: string, change: SentRoles, device?: string): Promise<Project> {
    this.#refuseUnrunnable(change)
    const project = await this.#o.store.setRoles(id, change, device)
    this.#o.emit({ type: 'project', project })
    return project
  }

  /** Sets or clears a project's printed mark, from the window or a paired device, and tells both. */
  async markPrinted(id: string, printed: boolean, device?: string): Promise<void> {
    const project = await this.#o.store.markPrinted(id, printed, device)
    this.#o.emit({ type: 'project', project })
  }

  /** The kit a send on `engine` runs with, refused while this machine cannot run it, with its first fix. */
  async #ready(engine: Engine): Promise<Kit> {
    const ready = await this.#o.engines.ready(engine)
    if ('need' in ready) throw new SendRefused(ready.need.fix, 'engine')
    return ready.kit
  }

  /** Refuses roles naming a model pi-ai cannot run, before anything is saved. */
  #refuseUnrunnable({ lead, helper }: SentRoles): void {
    for (const role of [lead, helper]) {
      if (role !== undefined && role !== null && this.#o.models.getModel(role.provider, role.modelId) === undefined) throw new Error(`${role.provider} has no model ${role.modelId}`)
    }
  }

  /**
   * Sends revision `rev` to `to`, or starts a project when it is absent.
   * Each step is safe to run again after a crash or a lost answer: the project a start screen revision made is found,
   * not made again, a message already committed as `draft-<rev>` is not sent again, and the files are copied once.
   * The message, the settings its turn runs with, and the removal of the draft commit together. Only that revision's
   * content goes out. A draft saved after it is the next message and stays, even one that reads the same. A project
   * the start screen makes gets the roles the send carries, and the default lead and helper for a role it leaves out,
   * and builds with `engine` from its first message: a retry of a first try that never went out carries the engine
   * picked since. Every other turn runs the engine its project builds with.
   */
  async #send(to: string | undefined, rev: number, pair: SentRoles | undefined, engine: Engine, device?: string): Promise<Project> {
    const { store, extension, version, busy } = this.#o
    // A start screen send goes out as the draft its project took, even if the project's draft changed since, as after a
    // crash before the message. Any other send goes out as its draft, only while that is still this revision.
    // A start screen send fills a role it leaves out with the default as saved when the send's commit accepts the turn,
    // so a retry of a first try that never went out takes the defaults saved since. The Astra a new chat can run is
    // found here, as it reads a sign-in, and the commit takes it only while the Astra setting is on then.
    // An engine this machine cannot run now makes no project and moves no draft. A revision that already made its
    // project goes on as a replay, and the check below decides whether its message still goes out.
    const checked = to === undefined && !(await store.madeFor(rev)) ? { engine, kit: await this.#ready(engine) } : null
    const astra = to === undefined && pair?.helper === undefined ? await this.#newHelper() : null
    const { project, draft: started } = to === undefined
      ? await store.startProject(rev, pair?.lead, pair?.helper === undefined ? astra : pair.helper, engine, device)
      : { project: await store.project(to), draft: undefined }
    // A start moved its draft to the project it made, for the window and a phone alike.
    const saved = device === undefined || to === undefined ? project.id : deviceDraft(device, to)
    const conversation = await this.#conversation(project.id)
    const requestId = sendName(rev)
    // A phone's start that was cut off leaves its words as the project's draft at the computer. Once the person there
    // edited or sent them, they are the person's, and the phone's repeat adds nothing. While they are still unsent they
    // go out, even after another device's message.
    const done = async (tx: Tx) =>
      (await tx.submissionByRequest(conversation.id, requestId)) !== undefined ||
      (device !== undefined && started !== undefined && !(await store.unsentIn(tx, project.id, rev)))
    // The message and the draft are read together, so an overlapping send of this revision, as a phone's replay, finds
    // the message its twin committed or the draft its twin has yet to take.
    const draft = await store.harness.commit(async (tx) => {
      await store.requireDevice(tx, device)
      if (await done(tx)) return undefined
      return started ?? store.draftIn(tx, saved, rev)
    }, context)
    if (draft === undefined) {
      await this.#watch(project.id, conversation)
      return store.project(project.id)
    }
    // A start screen send runs the engine it carries while its chat has no message yet, as when an update refused the
    // first try that made the project. Every other send runs the engine its project builds with. A message not yet
    // committed goes out only while this machine can run that engine, so the draft stays, and its commit checks again
    // that the project builds with it.
    const fresh = started !== undefined && ((await store.harness.snapshot(TurnDoc, conversation.id, context))?.turn ?? null) === null
    const runs = fresh ? engine : project.engine
    const { tools: engineTools, workflow } = checked?.engine === runs ? checked.kit : await this.#ready(runs)
    if (this.#rebuilds.has(project.id) || this.#versionOps.has(project.id)) {
      throw new SendRefused('Wait for the size change to finish.', 'working')
    }
    this.#preparing.set(project.id, (this.#preparing.get(project.id) ?? 0) + 1)
    try {
      const folder = store.projectFolder(project.id)
      // The agent may rewrite the part, so what is there now is a version first.
      if (to !== undefined) await this.#keepBeforeTurn(project)
      const attachments = await copyAttachments(folder, rev, draft.attachments)
      const restored = restoreNote(store.projectsDir, project)
      const resized = sizeNote(store.projectsDir, project)
      const note = restored + resized
      const { content, shown, named } = userContent(folder, draft.text + note, attachments)
      let committed = false
      await busy.during(() => store.harness.commit(async (tx) => {
        await store.requireDevice(tx, device)
        if (await done(tx)) return
        const record = await tx.doc(TurnDoc, conversation.id)
        if (record.stopping) throw new SendRefused('The agent is still working on the last message.', 'working')
        // Both roles freeze here, the carried ones as carried and the rest as saved now: the lead in the conversation's
        // model, and the helper in the turn the helper call reads. A start screen send also keeps them as its project's.
        // A phone's late repeat in a chat that has a turn keeps the roles the chat has since.
        const first = record.turn === null
        const starts = started !== undefined && (device === undefined || first)
        const { lead, helper: frozen, thinking, saves } = await store.send(tx, project.id, saved, rev, pair, runs, starts ? { astra, first } : undefined)
        const offered = frozen === null ? engineTools.filter((tool) => tool.name !== HELPER) : engineTools
        await conversation.submit(tx, {
          type: 'input',
          content,
          requestId,
          whenBusy: 'reject',
          entry: { kind: UserMessage.kind, data: { text: draft.text, images: shown, files: named } satisfies SentMessage },
        })
        await configure(tx, conversation.id, { model: lead, thinkingLevel: thinking, extensions: [extension], tools: offered, instructions: workflow.text, cwd: folder })
        const turn: Turn = {
          requestId,
          work: crypto.randomUUID(),
          model: lead,
          helper: frozen,
          engine: runs,
          thinking,
          tools: offered.map((t) => t.name),
          instructions: workflow.version,
          app: version,
          startedMs: Date.now(),
        }
        record.turn = turn
        await wait(tx, conversation.id, null, { saves })
        committed = true
      }, context))
      if (restored !== '' && committed) clearRestoreNote(store.projectsDir, project)
      if (resized !== '' && committed) clearSizeNote(store.projectsDir, project)
    } catch (error) {
      if (error instanceof ConversationBusy) throw new SendRefused('The agent is still working on the last message.', 'working')
      if (error instanceof RoleRetired) throw new SendRefused(error.message, 'retired')
      if (error instanceof EngineChanged) throw new SendRefused(error.message, 'engine')
      throw error
    } finally {
      const remaining = this.#preparing.get(project.id)! - 1
      if (remaining) this.#preparing.set(project.id, remaining)
      else this.#preparing.delete(project.id)
    }
    await this.#watch(project.id, conversation)
    const made = await store.project(project.id)
    // A start screen send keeps its pair as the project's roles, so a paired device that has the project open hears them.
    if (started !== undefined) this.#o.emit({ type: 'project', project: made })
    return made
  }

  /**
   * Goes on from where the turn stopped, with the model, tools, and instructions it started with, and clears what it
   * waited on. A turn whose lead was retired goes on with the lead the person chose since, which the turn then records,
   * and is refused with the fix until they choose one. The turn records the app version that goes on with it. With
   * `login`, the run failure a sign-in wait was recorded for, it goes on only while the turn still waits on that one, so
   * when two paths let one wait go, as a sign-in and the read of a failure that crossed it, the turn goes on once, and
   * a late one never lets go a newer wait from the same refused login. Such a turn goes on by itself, so it waits for
   * the pass while an update installs, instead of failing and being left waiting when the install fails.
   */
  async #continue(project: string, login?: number, request?: DeviceWork): Promise<'started' | 'repeated' | 'stale'> {
    const { store, version } = this.#o
    if (!request && (this.#rebuilds.has(project) || this.#versionOps.has(project))) return 'stale'
    const conversation = await this.#conversation(project)
    const commit = () =>
      store.harness.commit(async (tx) => {
        await store.requireDevice(tx, request?.device)
        if (this.#rebuilds.has(project) || this.#versionOps.has(project)) return 'stale' as const
        const record = await tx.doc(TurnDoc, conversation.id)
        const { turn } = record
        if (request && record.retried?.includes(request.work)) return 'repeated' as const
        const waiting = await tx.doc(WaitingDoc, conversation.id)
        if (record.stopping || turn === null || !waiting.waiting || waiting.tool || (await tx.doc(LiveDoc, conversation.id)).run) return 'stale' as const
        if (login !== undefined && (waiting.waiting.kind !== 'login' || waiting.failure !== login)) return 'stale' as const
        if (request && (workOf(turn) !== request.work || waiting.waiting.kind !== 'error')) return 'stale' as const
        // A turn sent before pairs offered Astra as the `astra` tool, which this app calls `helper`.
        if (turn.helper === undefined) {
          turn.helper = turn.tools.includes(ASTRA) ? { ...ASTRA_MODEL } : null
          if (turn.helper !== null) {
            const names = turn.tools.map((name) => (name === ASTRA ? HELPER : name))
            turn.tools = names
            await configure(tx, conversation.id, { tools: this.#o.engines.manifold.tools.filter((tool) => names.includes(tool.name)) })
          }
        }
        // A lead this chat found retired goes on with the lead the person chose since, and waits until they choose one.
        if (waiting.waiting.kind === 'error' && waiting.waiting.retired?.role === 'lead') {
          const gone = (await store.retiredIn(tx, project)).find((r) => r.role === 'lead')
          if (gone !== undefined) throw new RoleRetired(store.retiredFix(gone))
          const lead = await store.leadIn(tx, project)
          await configure(tx, conversation.id, { model: lead })
          turn.model = lead
        }
        await conversation.submit(tx, { type: 'continue' })
        if (login === undefined) record.retried = [...(record.retried ?? []), turn.work ?? turn.requestId]
        turn.work = crypto.randomUUID()
        turn.app = version
        const saves = await store.loginSavesIn(tx, turn.model.provider)
        await wait(tx, conversation.id, null, { tool: 'kept', saves })
        return 'started' as const
      }, context)
    const result = login === undefined ? await this.#o.busy.during(commit) : await this.#o.busy.duringWhenAllowed(commit)
    if (result === 'started') await this.#watch(project, conversation)
    return result ?? 'stale'
  }

  /**
   * Lets a sign-in wait go, in the background: it may wait out an installing update, which must not hold up the chat's
   * other changes, the start, or a quit. The wait stays recorded until the turn goes on, so a failure here leaves the
   * fix shown.
   */
  #resume(project: string, login: number): void {
    this.#continue(project, login).catch((error: unknown) => console.error(`going on after a sign-in failed: ${String(error)}`))
  }

  /**
   * Resolves once the person is signed in to `provider`, for a running tool: with `after`, signed in with a login saved
   * after that many saves, as the one then saved was refused. Until then it holds the turn where it is, with the fix
   * named on its chat, and goes on once they sign in. A stop ends the wait. A wait the tool held before a restart is
   * let go once the sign-in is there.
   */
  async loginFor(conversation: number, task: string, provider: string, waiting: Context, after: number | undefined): Promise<void> {
    const { models, store } = this.#o
    const id = conversation as ConversationId
    const name = models.getProvider(provider)?.name ?? provider
    const project = await store.projectOf(conversation)
    const hold = (waiting: Waiting | null) => store.harness.commit((tx) => wait(tx, id, waiting, { tool: waiting !== null }), context)
    const ready = async () =>
      after === undefined ? (await models.getAuth(provider).catch(() => undefined)) !== undefined : (await store.loginSaves(provider)) > after
    const fix =
      after === undefined
        ? `Sign in to ${name}. The helper picks up where it stopped.`
        : `${name} refused the saved sign-in. Sign in again. The helper picks up where it stopped.`
    let held = (await store.harness.snapshot(WaitingDoc, id, context))?.tool ?? false
    try {
      for (;;) {
        // The waiter is in place before the check, so a sign-in that lands between the two is not missed.
        const { promise, resolve } = Promise.withResolvers<void>()
        const waiters = this.#signIns.get(provider) ?? new Set()
        this.#signIns.set(provider, waiters.add(resolve))
        try {
          if (await ready()) return
          if (!held) {
            held = true
            await hold({ kind: 'login', provider, name, fix })
            await this.#show(project)
          }
          await this.#o.busy.parked(task, () => awaitWithContext(promise, waiting), waiting.abortSignal)
        } finally {
          waiters.delete(resolve)
        }
      }
    } finally {
      if (held) {
        await hold(null)
        await this.#show(project)
      }
    }
  }

  /**
   * The helper a chat made on the start screen gets: the newest Astra while the Astra setting is on, when the person
   * is signed in to it and pi-ai can run it. Otherwise none, and the lead works alone. With the setting off, no login
   * is read, so a slow Keychain never holds a send that runs no helper.
   */
  async #newHelper(): Promise<ModelChoice | null> {
    const { models, store } = this.#o
    const family = store.catalog.families[store.catalog.helper]
    if (family === undefined || !(await store.astra())) return null
    const astra = newest(family)
    if (models.getModel(astra.provider, astra.modelId) === undefined) return null
    if ((await models.getAuth(astra.provider).catch(() => undefined)) === undefined) return null
    return { provider: astra.provider, modelId: astra.modelId }
  }

  /** The helper the turn of `conversation` froze when it was sent, for its helper call. A turn with none has no call. */
  async helperOf(conversation: number): Promise<ModelChoice> {
    const helper = (await this.#o.store.harness.snapshot(TurnDoc, conversation as ConversationId, context))?.turn?.helper
    if (helper === undefined || helper === null) throw new Error('this turn has no helper model')
    return helper
  }

  /** Records that a provider reported `model` removed, as the helper call of `conversation`'s turn found. */
  async retired(conversation: number, model: ModelChoice): Promise<void> {
    const project = await this.#o.store.projectOf(conversation)
    await this.#o.store.harness.commit((tx) => this.#o.store.retire(tx, project, 'helper', model), context)
  }

  /** Sends the window a chat's state, for a change its watch does not see. */
  async #show(project: string): Promise<void> {
    await this.#changed(project, await this.#conversation(project))
  }

  /** Each project's status for the sidebar, by project id. */
  async status(): Promise<Record<string, ProjectStatus>> {
    const { store } = this.#o
    const rows = await Promise.all(
      (await store.projects()).map(async (project) => {
        const { running, turn } = await this.#state(await this.#conversationOf(project))
        const { printFiles, parts, newestMs } = folderSummary(join(store.projectsDir, project.id))
        const lastMs = Math.max(project.createdMs, turn?.startedMs ?? 0, newestMs)
        return [project.id, { running, printed: project.printed === true, printFiles, parts, lastMs }] as const
      }),
    )
    return Object.fromEntries(rows)
  }

  retry(project: string, request?: DeviceWork) {
    return this.#continue(project, undefined, request)
  }

  async tools(project: string): Promise<string[]> {
    const agent = await (await this.#conversation(project)).agent(context)
    return agent.tools.map((tool) => tool.name)
  }

  /** Save the stop before aborting. No send or continuation may cross it, even if the run ends by itself. */
  async stop(project: string, request?: DeviceWork): Promise<boolean> {
    const rebuild = this.#rebuilds.get(project)
    // A phone's stop names a chat turn, and a phone does not show a size change made on this Mac.
    if (!request) {
      for (const job of this.#sizeJobs) if (job.project === project) job.cancel()
      if (await rebuild?.done) return true
    }
    const { store } = this.#o
    const conversation = await this.#conversation(project)
    const saved = await store.harness.commit(async (tx) => {
      await store.requireDevice(tx, request?.device)
      const record = await tx.doc(TurnDoc, conversation.id)
      const work = workOf(record.turn)
      if (work === null || (request && request.work !== work)) return
      if (record.stopping) return work
      if (!(await tx.doc(LiveDoc, conversation.id)).run) {
        // The window can also dismiss a sign-in wait after a run failed.
        if (!request && (await tx.doc(WaitingDoc, conversation.id)).waiting?.kind === 'login') await wait(tx, conversation.id, null)
        return
      }
      record.stopping = work
      return work
    }, context)
    if (saved === undefined) {
      if (!request) await this.#show(project)
      return false
    }
    await (this.#stops.get(saved) ?? this.#finishStop(conversation, saved))
    await this.#show(project)
    return true
  }

  #finishStop(conversation: Conversation, work: string, ready?: Promise<void>): Promise<void> {
    const finish = async () => {
      if (ready) await ready
      // While the stop is saved no other work starts, so a stop that is no longer saved has nothing left to end.
      if ((await this.#o.store.harness.snapshot(TurnDoc, conversation.id, context))?.stopping !== work) return
      await conversation.abort(context)
      await this.#o.store.harness.commit(async (tx) => {
        // A failure can arrive between saving the stop and aborting. A late read must not restore that wait.
        const failure = (await tx.doc(LiveDoc, conversation.id)).runFailure
        await wait(tx, conversation.id, null, failure ? { failure: failure.taskId } : {})
        const record = await tx.doc(TurnDoc, conversation.id)
        record.versionedWork = work
        delete record.stopping
      }, context)
    }
    const done = finish().finally(() => this.#stops.delete(work))
    this.#stops.set(work, done)
    return done
  }

  /** Conversation.abort enables scheduling. Mark every interrupted run first, while the scheduler is still paused. */
  async prepareStops(): Promise<void> {
    const { store } = this.#o
    for (const project of await store.projects()) {
      const id = project.conversation as ConversationId
      const work = (await store.harness.snapshot(TurnDoc, id, context))?.stopping
      if (!work) continue
      const run = (await store.harness.snapshot(LiveDoc, id, context))?.run
      if (run) await store.harness.abortTask(run.taskId, context)
      void this.#finishStop(await this.#conversationOf(project), work, this.#boot.promise)
    }
  }

  /** A turn that started on another version of the app waits for the person to go on with this one. */
  async #outdated(conversation: ConversationId): Promise<void> {
    const waiting: Waiting = { kind: 'error', detail: `Materialize 3D was updated to ${this.#o.version} while this turn ran.`, fix: 'Go on' }
    await this.#o.store.harness.commit((tx) => wait(tx, conversation, waiting), context)
  }

  /**
   * After a sign-in: every tool and every turn that waited on that provider goes on, except a turn that started on
   * another version of the app, which waits for the person to go on with this one.
   */
  async signedIn(provider: string): Promise<void> {
    const { store } = this.#o
    for (const resolve of this.#signIns.get(provider) ?? []) resolve()
    for (const project of await store.projects()) {
      const conversation = project.conversation as ConversationId
      const waiting = await store.harness.snapshot(WaitingDoc, conversation, context)
      if (waiting?.waiting?.kind !== 'login' || waiting.waiting.provider !== provider || waiting.tool) continue
      const turn = (await store.harness.snapshot(TurnDoc, conversation, context))?.turn ?? null
      if (this.#fromOtherVersion(turn)) {
        await this.#outdated(conversation)
        await this.#show(project.id)
      } else if (waiting.failure !== null) {
        this.#resume(project.id, waiting.failure)
      }
    }
  }

  /**
   * At start: a turn that ran on another version of the app stops, waiting for the person to go on with this one,
   * instead of going on with code it did not start with. Then runs a crash cut off go on from their last committed
   * step, every chat is watched, failures not yet read are read, and turns that waited on a login that is now there
   * go on.
   */
  async reconcile(): Promise<void> {
    const { store } = this.#o
    try {
      const projects = await store.projects()
      const outdated: Conversation[] = []
      for (const project of projects) {
        const conversation = await this.#conversation(project.id)
        const { running, turn } = await this.#state(conversation)
        if (running && this.#fromOtherVersion(turn)) outdated.push(conversation)
      }
      await Promise.all(
        outdated.map(async (conversation) => {
          await conversation.abort(context)
          await this.#outdated(conversation.id)
        }),
      )
      // An abort wakes every turn, so the saved stops finish only once no turn from another version is left to wake.
      this.#boot.resolve()
      await Promise.all(this.#stops.values())
      store.harness.resume()
      await this.#showCutOff()
      for (const project of projects) {
        const conversation = await this.#conversation(project.id)
        await this.#watch(project.id, conversation)
        const state = await this.#state(conversation)
        const failure = await this.#unread(conversation, state)
        if (failure !== undefined) await this.#read(conversation, failure, state.turn)
        const record = await store.harness.snapshot(WaitingDoc, conversation.id, context)
        const running = (await this.#state(conversation)).running
        if (record?.tool && !running) {
          // A tool held this wait, and its run is gone: nothing will let it go but this.
          await store.harness.commit((tx) => wait(tx, conversation.id, null), context)
          continue
        }
        if (record === undefined || record.waiting?.kind !== 'login' || record.tool || running) {
          if (!running && (record?.waiting ?? null) === null && state.turn !== null) {
            await this.#maybeVersionTurn(project.id, conversation, await this.#state(conversation))
          }
          continue
        }
        const waiting = record.waiting
        if (this.#fromOtherVersion(state.turn)) await this.#outdated(conversation.id)
        else if (record.failure !== null && (await this.#savedSince(record, waiting.provider))) this.#resume(project.id, record.failure)
      }
      this.#settled = true
      this.#reconciled.resolve()
      // The window may have read a chat before this, and what was set right here, such as a wait, reaches no watch. So
      // each chat's state as reconciled goes to the window, an idle chat's too.
      for (const project of projects) {
        const conversation = await this.#conversation(project.id)
        this.#o.emit({ type: 'chat', ...view(project.id, [], await this.#state(conversation)) })
      }
    } catch (error) {
      this.#reconciled.reject(error)
      throw error
    }
  }

  /**
   * Whether a login the turn did not go out with is there: one saved since it last went out, as a sign-in that a crash
   * cut off before it let the turn go. The login it went out with was missing or refused, so trying it again cannot help.
   */
  async #savedSince(record: { saves: number | null }, provider: string): Promise<boolean> {
    if (record.saves !== null) return (await this.#o.store.loginSaves(provider)) > record.saves
    return (await this.#o.models.getAuth(provider).catch(() => undefined)) !== undefined
  }

  async close(): Promise<void> {
    this.cancelRebuilds()
    const helpers = await Promise.all([...this.#helperWatches.values()].map(({ watch }) => watch))
    await Promise.all([...this.#watches.values(), ...helpers.flatMap((watch) => watch ?? [])].map((watch) => watch.stop()))
  }
}
