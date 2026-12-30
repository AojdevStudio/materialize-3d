import { readRequests, START, type ModelChoice } from '../../sidecar/src/protocol'
import { Channel, invoke } from '@tauri-apps/api/core'
import { local, type SafeStorage } from '../storage'

/** The paired computer as Rust shows it to the window. The device token stays in Rust. */
export interface Computer {
  /** Names this pairing, and changes with every new one. Rust derives it from the token, which it cannot be turned back into. */
  id: string
  name: string
  origin: string
}

/**
 * What the paired screens reach: the phone's Rust side and, through it, the paired computer. The demo (`demo.ts`) is
 * another device, which answers from memory, so it reaches no network, Keychain, or file.
 */
export interface Device {
  /** Forgets the computer and every draft this device keeps for it. */
  forget: () => Promise<void>
  drafts: {
    load: (project: string) => Promise<DeviceDraft | null>
    save: (project: string, draft: DeviceDraft) => Promise<void>
  }
  /** Follows the link to the computer's event stream. A later call replaces the earlier one. */
  watchLink: (heard: (message: LinkMessage) => void) => Promise<void>
  /** Stops the model download a chat left behind. */
  stopModelReads: () => Promise<void>
  /** One request to the computer's service at `path`. */
  request: (path: string, init?: RequestInit) => Promise<Response>
  /** The address the model viewer loads the computer's file at `path` from. */
  url: (path: string) => string
  /** Where the chat list waits between launches. Its calls never throw. */
  storage: SafeStorage
}

/**
 * The phone itself. Rust's `m3dremote://` protocol (`src-mobile/src/remote.rs`) adds the device token. iOS serves a
 * custom scheme on `localhost`.
 */
const phone: Device = {
  forget: () => invoke<void>('forget'),
  drafts: {
    load: (project) => invoke<DeviceDraft | null>('draft_load', { project }),
    save: (project, draft) => invoke<void>('draft_save', { project, draft }),
  },
  watchLink: (heard) => invoke<void>('link_watch', { channel: new Channel<LinkMessage>(heard) }),
  stopModelReads: () => invoke<void>('stop_model_reads'),
  request: (path, init) => fetch(`m3dremote://localhost${path}`, init),
  url: (path) => `m3dremote://localhost${path}`,
  storage: local,
}

let device = phone

/** Runs the paired screens on `next`, as the demo does. Null runs them on the phone. */
export function runOn(next: Device | null) {
  device = next ?? phone
}

/** What Cancel found: the computer if the save had already won, and whether the code had left this device. */
type Cancelled = { computer: Computer | null; codeSent: boolean }

const availableRequests = async () => readRequests({ requests: await invoke('phone_requests') })

export async function canStop() {
  return (await availableRequests()).includes('stop')
}

export async function canPreview() {
  return (await availableRequests()).includes('preview')
}

export async function canStartDesign() {
  const requests = await availableRequests()
  return requests.includes('new/draft') && requests.includes('new/send')
}

export const pairing = {
  current: () => invoke<Computer | null>('paired_computer'),
  attempt: () => invoke<number>('pairing_attempt'),
  pair: (link: string, device: string, attempt: number) => invoke<Computer>('pair', { link, device, attempt }),
  cancel: (attempt: number) => invoke<Cancelled>('cancel_pair', { attempt }),
  forget: () => device.forget(),
}

/** Where the chat list waits between launches, on the device the screens run on. */
export const storage = () => device.storage

/** A rejection's words. Pairing and native plugins give a message, other commands a string. */
export function errorText(err: unknown): string {
  if (typeof err === 'string') return err
  if (err instanceof Error) return err.message
  if (typeof err === 'object' && err !== null && 'message' in err && typeof err.message === 'string') return err.message
  return JSON.stringify(err)
}

/** Stops the model download a chat left behind, in Rust, where the download runs. */
/**
 * Stops, when called, the model download a chat starts now. It goes to the device the download started on, even if the
 * screens run on another by the time it is called.
 */
export function modelReadsStopper(): () => void {
  const startedOn = device
  return () => void startedOn.stopModelReads()
}

/** A picture in a draft. `data` is its bytes in base64, as the computer's draft route takes them. */
export interface Picture {
  name: string
  data: string
}

/**
 * Only the sending pairing can settle a revision. A new pairing can only warn that the message may have arrived, until
 * the person edits it or a new send of it arrives.
 */
export type Delivery = {
  /** `after` is the last chat entry on screen at the tap (`LocalReply`), absent when the chat was not read yet. */
  sent: { rev: number; after?: number; retry?: true } | null
  mayHaveArrived?: true
}

/** A draft as this device keeps it (`src-mobile/src/drafts.rs`). */
export type DeviceDraft = Delivery & {
  text: string
  pictures: Picture[]
}

export const deviceDrafts = {
  load: (project: string) => device.drafts.load(project),
  save: (project: string, draft: DeviceDraft) => device.drafts.save(project, draft),
}

/** What Rust hears of the link to the computer's event stream (`src-mobile/src/events.rs`). */
export type LinkMessage = { kind: 'connected' } | { kind: 'offline'; detail: string } | { kind: 'event'; event: unknown }

/** Follows the link. A later call replaces the earlier one, so a reload of the window leaves one watcher. */
export const watchLink = (heard: (message: LinkMessage) => void) => device.watchLink(heard)

/**
 * The largest answer Rust's `m3dremote://` protocol holds, `ANSWER_LIMIT` in `src-mobile/src/remote.rs`. A model file the
 * list says is larger is not fetched at all. A test holds the two equal.
 */
export const PREVIEW_LIMIT = 64 * 1024 * 1024

export const remoteUrl = (path: string) => device.url(path)

export const NO_ANSWER = 'Your Mac did not answer. Open Materialize 3D on it, and check that Tailscale is on.'

/** The computer did not answer, so whether the request reached it is not known. Rust answers 502 for this. */
export class Unreachable extends Error {}

/** A start can be refused after its project exists. Only a stale revision (409) must be replaced. */
export class Refused extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
  }
}

const REFUSALS = new Set([409, 422, 423])
const DRAFT_CHANGED = 'The draft changed before it went out. Send it again.'

/** The words of the computer's `{ error }` answer, or null for a body that is not one, as Rust's and Tailscale's plain text. */
function errorWords(body: string): string | null {
  try {
    const parsed: unknown = JSON.parse(body)
    if (typeof parsed === 'object' && parsed !== null && 'error' in parsed && typeof parsed.error === 'string') return parsed.error
  } catch {
    // Not JSON, so not the computer's refusal.
  }
  return null
}

export async function remoteJson<T>(path: string, write?: { method: 'PUT' | 'POST'; body: unknown }): Promise<T> {
  let response: Response
  try {
    response = await device.request(
      path,
      write &&{ method: write.method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(write.body) },
    )
  } catch (err) {
    throw new Unreachable(`The computer did not answer. ${err instanceof Error ? err.message : String(err)}`)
  }
  if (response.status === 502) throw new Unreachable((await response.text()) || NO_ANSWER)
  if (!response.ok) {
    const body = await response.text()
    const words = errorWords(body)
    const message = words || body || `The computer answered ${response.status}.`
    if (path === '/api/v1/new/send' && response.status >= 400 && response.status < 500) {
      // A proxy can return a JSON 409 after the Mac accepted the start. Only DraftChanged retires its revision.
      if (response.status === 409 && words !== DRAFT_CHANGED) throw new Error(message)
      throw new Refused(message, response.status)
    }
    if (words !== null && REFUSALS.has(response.status)) throw new Refused(words, response.status)
    throw new Error(message)
  }
  return (await response.json()) as T
}

/** The draft saved on the computer under `chat`, as a new revision: its number. */
export async function saveDraft(chat: string, draft: { text: string; pictures: Picture[] }): Promise<number> {
  const saved = await remoteJson<unknown>(`${chat}/draft`, { method: 'PUT', body: draft })
  if (typeof saved === 'object' && saved !== null && 'rev' in saved && typeof saved.rev === 'number') return saved.rev
  throw new Error(`The computer saved the draft with an answer this app cannot read: ${JSON.stringify(saved)}`)
}

type Created = { id: string; title: string; createdMs: number; model: ModelChoice; helper: ModelChoice | null; printed?: boolean }
export type Sent = { id: string; created?: Created }

function model(value: unknown): value is ModelChoice {
  return typeof value === 'object' && value !== null && 'provider' in value && typeof value.provider === 'string'
    && 'modelId' in value && typeof value.modelId === 'string'
}

/** A new chat can open from the send answer, even before the next list read sees it. */
export async function sendDraft(chat: string, project: string, rev: number): Promise<Sent> {
  const sent = await remoteJson<{ project?: Partial<Created> }>(`${chat}/send`, { method: 'POST', body: { rev } })
  const { id, title, createdMs, model: lead, helper, printed } = sent?.project ?? {}
  if (typeof id === 'string' && id && id !== START) {
    if (project === id) return { id }
    if (project === START && typeof title === 'string' && typeof createdMs === 'number' && model(lead) && (helper === null || model(helper))) {
      return { id, created: { id, title, createdMs, model: lead, helper, printed } }
    }
  }
  throw new Error(`The computer answered the send with something this app cannot read: ${JSON.stringify(sent)}`)
}

/**
 * The computer's final word on the send of `rev`: whether the chat holds its message. A false answer retires `rev`, so
 * it never goes out. An answer this app cannot read throws, so it never counts as either.
 */
export async function settleSend(chat: string, rev: number): Promise<boolean> {
  const answer = await remoteJson<unknown>(`${chat}/sends/${rev}/settle`, { method: 'POST', body: {} })
  if (typeof answer === 'object' && answer !== null && 'accepted' in answer && typeof answer.accepted === 'boolean') return answer.accepted
  throw new Error(`The computer settled the message with something this app cannot read: ${JSON.stringify(answer)}`)
}
