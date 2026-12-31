/**
 * The phone service: a small HTTP API on loopback that a paired phone or tablet reaches through the person's own
 * Tailscale Serve. `docs/adr/0001-mobile-service-over-tailscale-serve.md` is its contract. It does only what the route
 * table in `Mobile.routes` lists, each route through the same store and chat code the window's methods use, and it sends a
 * phone only `chat` and `project` events.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { existsSync, lstatSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { hostname } from 'node:os'
import { arr, bool, compile, int, obj, str, type Validator } from '@earendil-works/pi-schema'
import type { Server } from 'bun'
import { renderSVG } from 'uqr'
import { type Chats, roles as roleChange } from './chat'
import { chatFolder, modelFiles, openModelFile, openPhoto, openPreview } from './folder'
import type { Logins } from './inference'
import { offered } from './offered'
import { savePicture } from './pictures'
import type { Computer, MobileChat, MobilePairing, PairedDevice, PhoneRequest, SidecarEvent } from './protocol'
import { readServe } from './serve'
import { deviceDraft, DeviceForgotten, RoleRetired, type Store } from './store'

// The PNG can predate both the first export and the latest activity. The list only
// advertises its timestamp. The preview route checks the bytes before serving it.
function previewMs(projects: string, id: string) {
  try {
    const folder = chatFolder(projects, id)
    if (typeof folder === 'string') return null
    const path = join(folder.real, 'build', 'preview.png')
    if (realpathSync.native(path) !== path) return null
    const file = lstatSync(path)
    return file.isFile() ? file.mtimeMs : null
  } catch {
    return null
  }
}

/** Where Tailscale's command line lives in the Mac app, for a Mac that has no `tailscale` on its PATH. */
const MAC_TAILSCALE = '/Applications/Tailscale.app/Contents/MacOS/Tailscale'

/** A stream with no change for this long gets a comment line, so nothing between it and the phone closes it. */
const KEEPALIVE_MS = 15_000

/** How long after an authenticated request a device still counts as connected when no event stream is open. */
const CONNECTED_WINDOW_MS = 60_000

/** The one answer to a code that is wrong, expired, or used, so a guess learns nothing about the live one. */
const BAD_CODE = 'This code is wrong, expired, or used. Show a new code on the computer.'

/** The most a pairing request may carry, since it comes before any token. */
const PAIR_BODY_BYTES = 4096

const sha256 = (text: string) => createHash('sha256').update(text).digest()

/** A refusal with its HTTP status. Every other error answers 500. */
class Refused extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409 | 413 | 422 | 423,
    message: string,
  ) {
    super(message)
  }
}

/** The one live pairing code, kept as its hash. A new one replaces it, and it works once. */
class Pairing {
  #live: { hash: Buffer; expiresMs: number } | undefined
  readonly #ttlMs: number

  constructor(ttlMs: number) {
    this.#ttlMs = ttlMs
  }

  issue(): { code: string; expiresMs: number } {
    const code = randomBytes(16).toString('base64url')
    const expiresMs = Date.now() + this.#ttlMs
    this.#live = { hash: sha256(code), expiresMs }
    return { code, expiresMs }
  }

  /** Whether `code` is the live code, unexpired. A match takes it away at once, expired or not, so it works once. */
  redeem(code: string): boolean {
    const live = this.#live
    if (live === undefined || !timingSafeEqual(live.hash, sha256(code))) return false
    this.#live = undefined
    return Date.now() <= live.expiresMs
  }
}

/** An open event stream: the device it was opened for, and how to write to it and end it. */
type Stream = { device: string; write(line: string): void; end(): void }

/**
 * The open event streams, each for the paired device that opened it. The sidecar's `emit` hands each event here too,
 * and only `chat` and `project` events go on. Forgetting a device ends its streams.
 */
export class PhoneEvents {
  readonly #open = new Set<Stream>()
  readonly #encoder = new TextEncoder()

  send(event: SidecarEvent): void {
    if (event.type !== 'chat' && event.type !== 'project') return
    for (const stream of this.#open) stream.write(`data: ${JSON.stringify(event)}\n\n`)
  }

  /** Ends every stream `device` opened. */
  close(device: string): void {
    for (const stream of this.#open) if (stream.device === device) stream.end()
  }

  /** Whether `device` currently holds an open event stream. */
  has(device: string): boolean {
    for (const stream of this.#open) if (stream.device === device) return true
    return false
  }

  open(device: string): Response {
    let open: Stream
    let keepalive: ReturnType<typeof setInterval>
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => {
        open = {
          device,
          write: (line) => controller.enqueue(this.#encoder.encode(line)),
          end: () => {
            this.#open.delete(open)
            clearInterval(keepalive)
            try {
              controller.close()
            } catch {}
          },
        }
        this.#open.add(open)
        keepalive = setInterval(() => {
          try {
            open.write(': keepalive\n\n')
          } catch {
            open.end()
          }
        }, KEEPALIVE_MS)
        open.write(': open\n\n')
      },
      cancel: () => {
        this.#open.delete(open)
        clearInterval(keepalive)
      },
    })
    return new Response(body, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-store' } })
  }
}

export interface MobileOptions {
  store: Store
  chats: Chats
  logins: Logins
  version: string
  /** The folder a phone draft's pictures are kept in, as the window's pasted pictures are. */
  pictures: string
  events: PhoneEvents
  /** Tells the window and every paired device's open stream. */
  emit(event: SidecarEvent): void
  port: number
  pairingTtlMs: number
  /** Tests only: how long after a request a device still counts as connected. */
  connectedWindowMs?: number
}

type Params = Record<string, string>
/** A route a paired device can call. It runs for the device whose token the request carries. */
type Route = {
  name?: PhoneRequest
  method: 'GET' | 'POST' | 'PUT'
  path: string
  run(request: Request, params: Params, device: PairedDevice): Promise<Response>
}

/** The one route that takes no token: a device redeems the code on the computer's screen here. */
const PAIR = '/api/v1/pair'
const EVENTS = '/api/v1/events'

/** Matches a path to a route's pattern: `:name` takes one part, and `*name` takes the rest, at least one part. */
function match(pattern: string, path: string): Params | undefined {
  const want = pattern.split('/')
  const got = path.split('/')
  const params: Params = {}
  const decode = (part: string) => {
    try {
      return decodeURIComponent(part)
    } catch {
      throw new Refused(400, `${part} is not a path part`)
    }
  }
  for (const [at, part] of want.entries()) {
    const seen = got[at]
    if (seen === undefined) return undefined
    if (part.startsWith('*')) {
      const rest = got.slice(at)
      if (rest.includes('')) return undefined
      params[part.slice(1)] = rest.map(decode).join('/')
      return params
    }
    if (part.startsWith(':')) {
      if (seen === '') return undefined
      params[part.slice(1)] = decode(seen)
    } else if (part !== seen) return undefined
  }
  return got.length === want.length ? params : undefined
}

/** The request's body as text, refused once it passes `limit` bytes, before the rest is read. */
async function capped(request: Request, limit: number): Promise<string> {
  const tooLarge = new Refused(413, `The body is over ${limit} bytes.`)
  if (Number(request.headers.get('content-length') ?? 0) > limit) throw tooLarge
  const chunks: Uint8Array[] = []
  let read = 0
  for await (const chunk of request.body ?? []) {
    read += chunk.byteLength
    if (read > limit) throw tooLarge
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

async function body<T>(request: Request, schema: Validator<T>, limit = Number.POSITIVE_INFINITY): Promise<T> {
  let value: unknown
  try {
    value = JSON.parse(await capped(request, limit))
  } catch (error) {
    if (error instanceof Refused) throw error
    throw new Refused(400, 'The body is not JSON.')
  }
  if (!schema.check(value)) throw new Refused(400, schema.errors(value).map((e) => `${e.path || '/'} ${e.message}`).join('; '))
  return value
}

const json = (value: unknown) => Response.json(value)

const drafted = compile(obj({ text: str(), pictures: arr(obj({ name: str({ pattern: '^[^./][^/]*$' }), data: str() })) }))
const index = (value: string | undefined) => {
  const n = Number(value)
  return Number.isSafeInteger(n) && n >= 0 && String(n) === value ? n : undefined
}
const sent = compile(obj({ rev: int() }))
const target = compile(obj({ work: str({ minLength: 1 }) }))
const mark = compile(obj({ printed: bool() }))
const roles = compile(roleChange)
const pairs = compile(obj({ code: str(), name: str({ minLength: 1, maxLength: 100 }) }))

/** The phone service. A port it cannot listen on leaves it off, with the reason, and the rest of the sidecar runs. */
export class Mobile {
  readonly #o: MobileOptions
  readonly #routes: Route[]
  readonly #pairing: Pairing
  readonly #lastSeen = new Map<string, number>()
  readonly #connectedWindowMs: number
  readonly #listening: { on: true; server: Server<undefined>; port: number } | { on: false; detail: string }

  constructor(options: MobileOptions) {
    this.#o = options
    this.#connectedWindowMs = options.connectedWindowMs ?? CONNECTED_WINDOW_MS
    this.#pairing = new Pairing(options.pairingTtlMs)
    this.#routes = Mobile.routes(options)
    try {
      const server = Bun.serve({
        hostname: '127.0.0.1',
        port: options.port,
        // Bun's development mode answers routes of its own before `fetch`, and a shared port lets another process take
        // requests, so neither is left to Bun's defaults.
        development: false,
        reusePort: false,
        fetch: async (request, server) => {
          const path = new URL(request.url).pathname
          try {
            // Tailscale marks a request that came in over Funnel, from the public internet. The service is the tailnet's.
            if (request.headers.has('tailscale-funnel-request')) throw new Refused(403, 'This service answers only on your tailnet.')
            if (request.method === 'POST' && path === PAIR) return await this.#pair(request)
            // Every other request, to a route or not, shows a paired device's token first, so a stranger learns nothing.
            const device = await this.#device(request)
            for (const route of this.#routes) {
              const params = route.method === request.method ? match(route.path, path) : undefined
              if (params === undefined) continue
              // An event stream stays open with nothing to send for as long as no chat changes.
              if (route.path === EVENTS) server.timeout(request, 0)
              return await route.run(request, params, device)
            }
            throw new Refused(404, `no route ${request.method} ${path}`)
          } catch (error) {
            if (error instanceof DeviceForgotten) return Response.json({ error: error.message }, { status: 401 })
            if (error instanceof RoleRetired) return Response.json({ error: error.message }, { status: 422 })
            if (error instanceof Refused) return Response.json({ error: error.message }, { status: error.status })
            return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 })
          }
        },
      })
      // A server on a host and port always has its port. Bun's type also covers a Unix socket, which has none.
      if (server.port === undefined) throw new Error('it has no port')
      this.#listening = { on: true, server, port: server.port }
    } catch (error) {
      const detail = `The phone service could not listen on port ${options.port}: ${error instanceof Error ? error.message : String(error)}. Another copy of the app may be serving phones.`
      console.error(detail)
      this.#listening = { on: false, detail }
    }
  }

  /** The full surface a paired device can reach, beside `PAIR`. Each route needs the device's token. */
  static routes(options: MobileOptions): Route[] {
    const { store, chats, logins, pictures } = options
    const project = async ({ project: id }: Params) => {
      const found = (await store.projects()).find((p) => p.id === id)
      if (found === undefined) throw new Refused(404, `no project ${id}`)
      return found
    }
    /** A chat's folder where it really is, or `unmade` before the agent made it. A folder that is a link is refused. */
    const folderOf = async (params: Params) => {
      const { id } = await project(params)
      const folder = chatFolder(store.projectsDir, id)
      if (folder === 'link') throw new Refused(404, `${id} is not a chat folder here`)
      return folder
    }
    const draft: Route['run'] = async (request, params, device) => {
      const id = params.project === undefined ? '' : (await project(params)).id
      const { text, pictures: added } = await body(request, drafted)
      const attachments = added.map(({ name, data }) => savePicture(pictures, name, data))
      return json({ rev: await store.setDraft(deviceDraft(device.id, id), { text, attachments }, device.id) })
    }
    const send: Route['run'] = async (request, params, device) => {
      const id = params.project === undefined ? undefined : (await project(params)).id
      const { rev } = await body(request, sent)
      const outcome = await chats.sendFromDevice(device.id, id, rev)
      if ('sent' in outcome) return json({ project: outcome.sent })
      throw new Refused(({ changed: 409, retired: 422, engine: 422, working: 423 } as const)[outcome.refused], outcome.message)
    }
    const routes: Route[] = [
      { method: 'GET', path: '/api/v1/computer', run: async (_, __, device) => json({ ...(await computer(options, routes)), device }) },
      { method: 'GET', path: '/api/v1/models', run: async () => json(await logins.runnable(offered(store.catalog))) },
      {
        method: 'GET',
        path: '/api/v1/chats',
        run: async () => {
          const status = await chats.status()
          const listed = (await store.projects()).flatMap(({ id, title, createdMs, model, helper }): (MobileChat & { previewMs: number | null })[] => {
            // A project made after the status was read is listed next time.
            const of = status[id]
            return of === undefined ? [] : [{ id, title, createdMs, lead: model, helper, status: of, previewMs: previewMs(store.projectsDir, id) }]
          })
          return json(listed.sort((a, b) => b.status.lastMs - a.status.lastMs))
        },
      },
      {
        method: 'GET',
        path: '/api/v1/chats/:project',
        run: async (_, params) => {
          const view = await chats.open((await project(params)).id)
          const modelNames = store.catalog.families.flatMap(({ provider, versions }) =>
            versions.map(({ modelId, name }) => ({ provider, modelId, name })),
          )
          return json({ ...view, modelNames })
        },
      },
      { method: 'GET', path: EVENTS, run: async (_, __, device) => options.events.open(device.id) },
      { method: 'PUT', path: '/api/v1/chats/:project/draft', run: draft },
      { method: 'POST', path: '/api/v1/chats/:project/send', run: send },
      { name: 'new/draft', method: 'PUT', path: '/api/v1/new/draft', run: draft },
      { name: 'new/send', method: 'POST', path: '/api/v1/new/send', run: send },
      {
        name: 'stop', method: 'POST', path: '/api/v1/chats/:project/stop',
        run: async (request, params, device) => {
          const { id } = await project(params)
          const stopped = await chats.stop(id, { ...(await body(request, target)), device: device.id })
          if (!stopped) throw new Refused(409, 'This work is no longer running.')
          return json({ stopped })
        },
      },
      {
        name: 'retry', method: 'POST', path: '/api/v1/chats/:project/retry',
        run: async (request, params, device) => {
          const { id } = await project(params)
          const result = await chats.retry(id, { ...(await body(request, target)), device: device.id })
          if (result === 'stale') throw new Refused(409, 'This work is no longer waiting for a retry.')
          return json({ retried: result === 'started' })
        },
      },
      {
        name: 'printed', method: 'PUT', path: '/api/v1/chats/:project/printed',
        run: async (request, params, device) => {
          const { id } = await project(params)
          const { printed } = await body(request, mark)
          await chats.markPrinted(id, printed, device.id)
          return json({ printed })
        },
      },
      {
        name: 'preview', method: 'GET', path: '/api/v1/chats/:project/preview',
        run: async (_, params) => {
          const folder = await folderOf(params)
          return fileResponse(folder === 'unmade' ? undefined : openPreview(folder), 'No preview in this chat.')
        },
      },
      {
        name: 'photos', method: 'GET', path: '/api/v1/chats/:project/photos/:message/:number',
        run: async (_, params) => {
          const folder = await folderOf(params)
          const message = index(params.message)
          const number = index(params.number)
          const missing = 'No such photo in this chat.'
          if (folder === 'unmade' || !message || number === undefined) throw new Refused(404, missing)
          const rel = await chats.photo(params.project!, message, number)
          return fileResponse(rel === undefined ? undefined : openPhoto(folder, rel), missing)
        },
      },
      {
        method: 'POST',
        path: '/api/v1/chats/:project/sends/:rev/settle',
        run: async (_, params, device) => {
          const { id } = await project(params)
          const rev = params.rev ?? ''
          if (!/^\d{1,15}$/.test(rev)) throw new Refused(400, `${rev} is not a revision`)
          return json({ accepted: await chats.settle(device.id, id, Number(rev)) })
        },
      },
      {
        method: 'PUT',
        path: '/api/v1/chats/:project/roles',
        run: async (request, params, device) => {
          const { id } = await project(params)
          const { model: lead, helper } = await chats.setRoles(id, await body(request, roles), device.id)
          return json({ lead, helper })
        },
      },
      {
        method: 'GET',
        path: '/api/v1/chats/:project/files',
        run: async (_, params) => {
          const folder = await folderOf(params)
          return json(folder === 'unmade' ? [] : modelFiles(folder))
        },
      },
      {
        method: 'GET',
        path: '/api/v1/chats/:project/files/*rel',
        run: async (_, params) => {
          const folder = await folderOf(params)
          const rel = params.rel ?? ''
          const file = folder === 'unmade' ? undefined : openModelFile(folder, rel)
          return fileResponse(file, `${rel} is not a model file in this chat`)
        },
      },
    ]
    return routes
  }

  /** Pairs a device with the live code. The code is taken before anything waits, so two redeems of it cannot both pair. */
  async #pair(request: Request): Promise<Response> {
    const { code, name } = await body(request, pairs, PAIR_BODY_BYTES)
    if (!this.#pairing.redeem(code)) throw new Refused(403, BAD_CODE)
    const token = randomBytes(32).toString('base64url')
    const { store, emit } = this.#o
    const device = await store.addDevice(name, sha256(token).toString('hex'))
    // Settings shows the new device, and that its code is spent, without being asked.
    emit({ type: 'paired', device, devices: this.#withStatus(await store.devices()) })
    return json({ token, device, computer: await computer(this.#o, this.#routes) })
  }

  /** The paired device the request's token belongs to. */
  async #device(request: Request): Promise<PairedDevice> {
    const token = /^Bearer (\S+)$/.exec(request.headers.get('authorization') ?? '')?.[1]
    const device = token === undefined ? undefined : await this.#o.store.deviceFor(sha256(token).toString('hex'))
    if (device === undefined) throw new DeviceForgotten()
    this.#lastSeen.set(device.id, Date.now())
    return device
  }

  #withStatus(devices: PairedDevice[]): PairedDevice[] {
    const now = Date.now()
    return devices.map((device) => {
      const seen = this.#lastSeen.get(device.id)
      const connected = this.#o.events.has(device.id) || (seen !== undefined && now - seen <= this.#connectedWindowMs)
      return connected ? { ...device, connected: true } : device
    })
  }

  async devices(): Promise<PairedDevice[]> {
    return this.#withStatus(await this.#o.store.devices())
  }

  /**
   * A new pairing code, shown as a QR image of the URL Tailscale Serve gives the service, when Serve forwards to it.
   * Otherwise the command that sets Serve up, or why no phone can reach the service.
   */
  async pair(): Promise<MobilePairing> {
    if (!this.#listening.on) return { kind: 'off', detail: this.#listening.detail }
    const { port } = this.#listening
    const cli = Bun.which('tailscale') ?? (existsSync(MAC_TAILSCALE) ? MAC_TAILSCALE : undefined)
    if (cli === undefined) return { kind: 'off', detail: 'Tailscale is not installed on this computer. Install it, sign in, and try again.' }
    // The Mac app's own executable answers as the command line only when told to, and the sidecar's shell gives no hint.
    const run = Bun.spawn([cli, 'serve', 'status', '--json'], { stdout: 'pipe', stderr: 'pipe', env: { ...process.env, TAILSCALE_BE_CLI: '1' } })
    const [out, err, exit] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text(), run.exited])
    if (exit !== 0) return { kind: 'off', detail: `Tailscale did not answer: ${err.trim() || `it stopped with exit ${exit}`}` }
    const served = readServe(out, port, cli === MAC_TAILSCALE ? `'${MAC_TAILSCALE}'` : 'tailscale')
    if (served.kind !== 'served') return served
    const { code, expiresMs } = this.#pairing.issue()
    const url = `https://${served.origin}/pair?code=${code}`
    return { kind: 'ready', url, svg: renderSVG(url), expiresMs }
  }

  /** Forgets a paired device: its token stops working, and the event streams it holds open end now. */
  async forget(device: string): Promise<PairedDevice[]> {
    this.#lastSeen.delete(device)
    const left = await this.#o.store.forgetDevice(device)
    this.#o.events.close(device)
    return this.#withStatus(left)
  }

  stop(): void {
    if (this.#listening.on) void this.#listening.server.stop(true)
  }
}

async function computer({ store, version }: MobileOptions, routes: Route[]): Promise<Computer> {
  return { id: await store.computer(), name: hostname().replace(/\.local$/, ''), version, requests: routes.flatMap(({ name }) => name ?? []) }
}

function fileResponse(file: ReturnType<typeof openModelFile>, missing: string) {
  if (file === undefined) throw new Refused(404, missing)
  return new Response(file.bytes, { headers: { 'content-type': file.type } })
}
