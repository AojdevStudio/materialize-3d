import { CATALOG, newest, offered } from '../../sidecar/src/offered'
import type { ChatEntry, ChatView, MobileChat, ModelChoice, ModelFile } from '../../sidecar/src/protocol'
import type { Computer, Device, DeviceDraft, Picture } from './remote'

/**
 * The demo: a sample computer with sample chats, for someone with no computer to pair, as App Review. It runs the paired
 * screens on a device that answers from memory, so it reaches no network, Keychain, or file. Each demo starts from the
 * same sample, and leaving it drops everything it held.
 */

export const DEMO_COMPUTER: Computer = { id: 'demo', name: 'Sample computer', origin: 'demo:' }

/** The app's own catalog, with the pair a new chat starts with. */
const DEMO_MODELS = offered(CATALOG)
const choice = (index: number): ModelChoice => {
  const { provider, modelId } = newest(CATALOG.families[index])
  return { provider, modelId }
}
const LEAD = choice(CATALOG.lead)
const HELPER = choice(CATALOG.helper)

/** The words that answer a message sent in the demo. */
export const DEMO_REPLY = 'This is a demo, so no agent ran. With your own computer paired, the agent answers here and builds the model.'

const MADE = Date.UTC(2026, 11, 1)

/** An L bracket, two boxes in millimetres, as the binary STL a chat's model file holds. */
function bracketStl(): Uint8Array {
  const boxes = [
    [0, 0, 0, 60, 20, 4],
    [0, 0, 0, 4, 20, 60],
  ]
  const bytes = new Uint8Array(84 + boxes.length * 12 * 50)
  const view = new DataView(bytes.buffer)
  view.setUint32(80, boxes.length * 12, true)
  let at = 84
  const triangle = (normal: number[], ...corners: number[][]) => {
    for (const value of [...normal, ...corners.flat()]) {
      view.setFloat32(at, value, true)
      at += 4
    }
    at += 2
  }
  for (const [x0, y0, z0, x1, y1, z1] of boxes) {
    const c = (x: number, y: number, z: number) => [x ? x1 : x0, y ? y1 : y0, z ? z1 : z0]
    // Each face as two triangles, wound so its normal points out.
    const faces: [number[], number[][]][] = [
      [[0, 0, -1], [c(0, 0, 0), c(0, 1, 0), c(1, 1, 0), c(1, 0, 0)]],
      [[0, 0, 1], [c(0, 0, 1), c(1, 0, 1), c(1, 1, 1), c(0, 1, 1)]],
      [[0, -1, 0], [c(0, 0, 0), c(1, 0, 0), c(1, 0, 1), c(0, 0, 1)]],
      [[0, 1, 0], [c(0, 1, 0), c(0, 1, 1), c(1, 1, 1), c(1, 1, 0)]],
      [[-1, 0, 0], [c(0, 0, 0), c(0, 0, 1), c(0, 1, 1), c(0, 1, 0)]],
      [[1, 0, 0], [c(1, 0, 0), c(1, 1, 0), c(1, 1, 1), c(1, 0, 1)]],
    ]
    for (const [normal, [a, b, d, e]] of faces) {
      triangle(normal, a, b, d)
      triangle(normal, a, d, e)
    }
  }
  return bytes
}

const BRACKET = bracketStl()
/**
 * The bracket as a `data:` address, which the viewer reads with no request leaving the device. A fetch drops the
 * fragment, and the viewer names the model by the address's last `/` part, so the fragment gives it the file's name.
 */
export const BRACKET_URL = `data:model/stl;base64,${btoa(String.fromCharCode(...BRACKET))}#/bracket.stl`

const idle = { running: false, printed: false, printFiles: 0, parts: 0, lastMs: MADE }

/** The sample chats, new each time, so a demo never sees what the last one changed. */
function sample(): { chats: MobileChat[]; views: Map<string, ChatView>; files: Map<string, ModelFile[]> } {
  const bracket: ChatEntry[] = [
    { id: 1, kind: 'user', text: 'Make an L bracket that holds a shelf 20 cm deep.', images: [], files: [] },
    {
      id: 2,
      kind: 'assistant',
      text: 'I will model the bracket as two arms, then check that it prints without supports.',
      calls: [
        { id: 'write-1', name: 'write', args: { path: 'bracket.py' } },
        { id: 'run-1', name: 'run', args: { args: ['bracket.py'] } },
      ],
      model: LEAD,
    },
    { id: 3, kind: 'tool', callId: 'write-1', name: 'write', text: 'Wrote bracket.py', failed: false, durationMs: 40 },
    { id: 4, kind: 'tool', callId: 'run-1', name: 'run', text: 'Wrote bracket.stl', failed: false, durationMs: 1800 },
    { id: 5, kind: 'assistant', text: 'The bracket is ready. Open the model to turn it around.', calls: [], model: LEAD },
  ]
  const hook: ChatEntry[] = [{ id: 1, kind: 'user', text: 'I want a hook for a backpack on the side of my desk.', images: [], files: [] }]
  const view = (project: string, entries: ChatEntry[]): ChatView => ({ project, entries, running: false, waiting: null, turn: null, work: null, handoffs: [], seq: 1 })
  return {
    chats: [
      { id: 'shelf-bracket', title: 'Shelf bracket', createdMs: MADE, lead: LEAD, helper: HELPER, status: { ...idle, printed: true, printFiles: 1, parts: 1 } },
      { id: 'desk-hook', title: 'Desk hook', createdMs: MADE, lead: LEAD, helper: null, status: idle },
    ],
    views: new Map([
      ['shelf-bracket', view('shelf-bracket', bracket)],
      ['desk-hook', view('desk-hook', hook)],
    ]),
    files: new Map([['shelf-bracket', [{ rel: 'bracket.stl', size: BRACKET.length, modifiedMs: MADE }]]]),
  }
}

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })
const notFound = () => new Response('Not found', { status: 404 })
const isEmpty = (draft: DeviceDraft) => draft.text === '' && draft.pictures.length === 0 && draft.sent === null

/** A new demo device, holding a fresh sample. It answers the computer's service and Rust's commands as they would. */
export function demoDevice(): Device {
  const { chats, views, files } = sample()
  const drafts = new Map<string, DeviceDraft>()
  /** The draft each chat last saved on the sample computer, which a send then sends. */
  const saved = new Map<string, { text: string; pictures: Picture[] }>()
  let revs = 0

  const chatAnswer = (id: string, rest: string, method: string, body: unknown): Response => {
    const chat = chats.find((c) => c.id === id)
    const view = views.get(id)
    if (chat === undefined || view === undefined) return notFound()
    if (method === 'GET' && rest === '') return json(view)
    if (method === 'GET' && rest === '/files') return json(files.get(id) ?? [])
    if (method === 'PUT' && rest === '/roles') {
      Object.assign(chat, body)
      return json({ lead: chat.lead, helper: chat.helper })
    }
    if (method === 'PUT' && rest === '/draft') {
      saved.set(id, body as { text: string; pictures: Picture[] })
      return json({ rev: ++revs })
    }
    if (method === 'POST' && rest === '/send') {
      const next = view.entries.length + 1
      const draft = saved.get(id) ?? { text: '', pictures: [] }
      views.set(id, {
        ...view,
        entries: [
          ...view.entries,
          // The chat names the pictures, as it does where it cannot load them.
          { id: next, kind: 'user', text: draft.text, images: draft.pictures.map((picture) => picture.name), files: [] },
          { id: next + 1, kind: 'assistant', text: DEMO_REPLY, calls: [], model: chat.lead },
        ],
        seq: view.seq + 1,
      })
      return json({ project: { id } })
    }
    if (method === 'POST' && /^\/sends\/\d+\/settle$/.test(rest)) return json({ accepted: true })
    return notFound()
  }

  return {
    forget: async () => {
      drafts.clear()
      saved.clear()
    },
    drafts: {
      load: async (project) => drafts.get(project) ?? null,
      save: async (project, draft) => {
        if (isEmpty(draft)) drafts.delete(project)
        else drafts.set(project, draft)
      },
    },
    // The sample computer is always in reach.
    watchLink: async (heard) => {
      await Promise.resolve()
      heard({ kind: 'connected' })
    },
    stopModelReads: async () => {},
    request: async (path, init) => {
      const method = init?.method ?? 'GET'
      if (method === 'GET' && path === '/api/v1/chats') return json(chats)
      if (method === 'GET' && path === '/api/v1/models') return json(DEMO_MODELS)
      const chat = /^\/api\/v1\/chats\/([^/]+)(.*)$/.exec(path)
      if (chat === null) return notFound()
      const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : null
      return chatAnswer(decodeURIComponent(chat[1]), chat[2], method, body)
    },
    // The bracket is the one file the sample holds.
    url: () => BRACKET_URL,
    // The demo keeps no chat list, so nothing of it is left after it ends, even when the app quits during it.
    storage: { get: () => null, set: () => {}, remove: () => {} },
  }
}
