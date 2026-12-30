import { CATALOG, newest, offered } from '../../sidecar/src/offered'
import type { ChatEntry, ChatView, MobileChat, ModelChoice, ModelFile } from '../../sidecar/src/protocol'
import { sampleModels } from './demoModels'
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
export const DEMO_REPLY = 'This is a demo, so no agent ran. The sample model and files are unchanged.'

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

let models: ReturnType<typeof sampleModels> | undefined

type Sample = {
  id: keyof ReturnType<typeof sampleModels>
  title: string
  minutesAgo: number
  request: string
  answer: string
  step: string
  stage: 'ready' | 'working' | 'made' | 'printed'
}

const samples: Sample[] = [
  {
    id: 'planter', title: 'Twist planter', minutesAgo: 2, stage: 'ready',
    request: 'Make a 120 mm planter with spiral ribs and a removable saucer.',
    answer: 'I added a drain hole. The planter is 88 mm tall and the saucer is 14 mm tall. Together they stand 92 mm high.',
    step: 'Twisted the ribs around the pot and left a drain hole in the base.',
  },
  {
    id: 'vase', title: 'Bud vase', minutesAgo: 5, stage: 'working',
    request: 'Make a small vase for one stem, 84 mm wide and 96 mm tall.',
    answer: 'This prepared example stays here to show the wall check. You can turn the vase to see how it narrows at the neck.',
    step: 'Shaped the neck for a single stem. Checking the walls around the shoulder.',
  },
  {
    id: 'cup', title: 'Pencil cup', minutesAgo: 24 * 60, stage: 'made',
    request: 'Make a fluted cup for my desk, 76 mm wide and 100 mm tall.',
    answer: 'The pencils rest on a flat base. I kept the inside smooth and added straight flutes on the outside.',
    step: 'Left a solid floor under the pencils and beveled the bottom edge.',
  },
  {
    id: 'bowl', title: 'Ripple bowl', minutesAgo: 4 * 24 * 60, stage: 'printed',
    request: 'Make a shallow bowl for keys, 144 mm wide and 48 mm tall.',
    answer: 'I gave the bowl a low rim with a ripple pattern and a flat foot so it sits level.',
    step: 'Added ripples around the rim and checked that the base sits flat.',
  },
]

function conversation({ id, request, answer, step, stage }: Sample, parts: string[]): ChatEntry[] {
  const working = stage === 'working'
  const entries: ChatEntry[] = [
    { id: 1, kind: 'user', text: request, images: [], files: [] },
    { id: 2, kind: 'assistant', model: LEAD, text: working ? answer : '',
      calls: [{ id: 'shape', name: 'write', args: { path: id + '.py' } }] },
    { id: 3, kind: 'tool', callId: 'shape', name: 'write', text: 'Wrote ' + id + '.py', failed: false },
    { id: 4, kind: 'assistant', model: LEAD, text: step,
      calls: [{ id: 'build', name: 'run', args: { args: [id + '.py'] } }] },
  ]
  if (working) return entries
  entries.push({ id: 5, kind: 'tool', callId: 'build', name: 'run', text: 'Built ' + parts.join(' and '), failed: false })
  if (stage === 'ready') {
    entries.push(
      { id: 6, kind: 'assistant', model: LEAD, text: 'The saucer lifts off. I’ll keep the two parts separate in the print file.',
        calls: [{ id: 'print', name: 'slice', args: { inputs: parts, output: 'planter.3mf' } }] },
      { id: 7, kind: 'tool', callId: 'print', name: 'slice', text: 'Made planter.3mf', failed: false },
    )
  }
  entries.push({ id: entries.length + 1, kind: 'assistant', model: LEAD, text: answer, calls: [] })
  return entries
}

function sample() {
  const generated = models ??= sampleModels()
  const now = Date.now()
  const chats: MobileChat[] = []
  const views = new Map<string, ChatView>()
  const files = new Map<string, ModelFile[]>()
  const urls = new Map<string, string>()
  for (const sample of samples) {
    const { id, title, stage } = sample
    const made = now - sample.minutesAgo * 60_000
    const parts = generated[id].map((file) => file.rel).filter((rel) => rel.endsWith('.stl'))
    const running = stage === 'working'
    chats.push({
      id, title, createdMs: made, lead: LEAD, helper: HELPER,
      status: { running, printed: stage === 'printed', printFiles: generated[id].length - parts.length, parts: parts.length, lastMs: made },
    })
    views.set(id, {
      project: id, entries: conversation(sample, parts), running, waiting: null, turn: null, work: running ? 'demo-work' : null, handoffs: [], seq: 1,
    })
    files.set(id, generated[id].map(({ rel, size, url }) => {
      urls.set('/api/v1/chats/' + id + '/files/' + rel, url)
      return { rel, size, modifiedMs: made }
    }))
  }
  return { chats, views, files, urls }
}

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })
const notFound = () => new Response('Not found', { status: 404 })
const isEmpty = (draft: DeviceDraft) => draft.text === '' && draft.pictures.length === 0 && draft.sent === null

/** A new demo device, holding a fresh sample. It answers the computer's service and Rust's commands as they would. */
export function demoDevice(): Device {
  const { chats, views, files, urls } = sample()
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
    url: (path) => urls.get(path.split('?')[0]) ?? 'data:,',
    // The demo keeps no chat list, so nothing of it is left after it ends, even when the app quits during it.
    storage: { get: () => null, set: () => {}, remove: () => {} },
  }
}
