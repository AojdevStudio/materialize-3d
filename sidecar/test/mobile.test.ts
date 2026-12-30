import { afterEach, describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { handlers, type Services } from '../src/methods'
import type { ChatEntry, ChatView, MobileChat, MobileChatView, MobilePairing, ModelFile, PairedDevice, StoredState } from '../src/protocol'
import { Mobile, type MobileOptions } from '../src/mobile'
import * as protocol from '../src/protocol'
import { eventually, spawnSidecar } from './sidecar'

type App = ReturnType<typeof spawnSidecar>

const HOST = 'computer.tail0000.ts.net'
/** Another service Tailscale Serve already forwards, which pairing must pass over. */
const OTHER = { [`${HOST}:443`]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:8788' } } } }
const forwarding = (port: number) => ({
  TCP: { 443: { HTTPS: true }, [port]: { HTTPS: true } },
  Web: { ...OTHER, [`${HOST}:${port}`]: { Handlers: { '/': { Proxy: `http://127.0.0.1:${port}` } } } },
})
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='

async function freePort(): Promise<number> {
  const probe = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response() })
  const { port } = probe
  await probe.stop(true)
  if (port === undefined) throw new Error('no free port')
  return port
}

/**
 * A sidecar whose phone service listens on a free port, and a `tailscale` on its PATH that prints `serve` as its
 * Serve config, which `setServe` changes.
 */
async function start(serve: (port: number) => object, env: Record<string, string> = {}, rust: Pick<NonNullable<Parameters<typeof spawnSidecar>[3]>, 'hold'> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'm3d-mobile-'))
  const bin = join(dir, 'bin')
  mkdirSync(bin)
  writeFileSync(join(bin, 'uv'), '#!/bin/sh\n[ "$1" = run ] && shift\nexec "$@"\n')
  const config = join(dir, 'serve.json')
  // Like the Mac app's executable, it answers as the command line only with TAILSCALE_BE_CLI set.
  writeFileSync(join(bin, 'tailscale'), `#!/bin/sh\n[ "$TAILSCALE_BE_CLI" = 1 ] || exit 65\n[ "$*" = "serve status --json" ] || exit 64\ncat '${config}'\n`)
  for (const tool of ['uv', 'tailscale']) chmodSync(join(bin, tool), 0o755)
  const port = await freePort()
  const setServe = (value: object) => writeFileSync(config, JSON.stringify(value))
  setServe(serve(port))
  const projects = join(dir, 'projects')
  const keychain = new Map<string, string>()
  const launch = (version?: string) => spawnSidecar(join(dir, 'state'), projects, keychain, {
    ...(version === undefined ? {} : { version }),
    script: 'models',
    env: { PATH: `${bin}:${process.env.PATH}`, M3D_MOBILE_PORT: String(port), ...env },
    ...rust,
  })
  const app = launch()
  await app.next()
  await app.call('settings.set', { model: { provider: 'faux', modelId: 'faux-a' } })
  const base = `http://127.0.0.1:${port}/api/v1`
  return { app, dir, port, projects, base, setServe, launch, keychain }
}

const pairing = async (app: App) => (await app.call('mobile.pair')) as MobilePairing

async function code(app: App): Promise<string> {
  const shown = await pairing(app)
  if (shown.kind !== 'ready') throw new Error(`pairing is ${shown.kind}`)
  const found = new URL(shown.url).searchParams.get('code')
  if (found === null) throw new Error(`no code in ${shown.url}`)
  return found
}

const redeem = (base: string, code: string, name = 'iPhone') => fetch(`${base}/pair`, { method: 'POST', body: JSON.stringify({ code, name }) })

async function pair(app: App, base: string) {
  const answer = await redeem(base, await code(app))
  expect(answer.status).toBe(200)
  return (await answer.json()) as { token: string; device: PairedDevice; computer: { id: string; name: string; version: string } }
}

/** Calls the service as the device with this token. */
const as =
  (base: string, token: string) =>
  (path: string, init: { method?: string; body?: unknown } = {}) =>
    fetch(`${base}${path}`, {
      method: init.method ?? 'GET',
      headers: token === '' ? {} : { authorization: `Bearer ${token}` },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    })

/** Waits until the chat holds this answer and its turn has ended. */
async function settled(app: App, project: string, text: string) {
  const done = (view: { entries: ChatEntry[]; running: boolean }) => !view.running && view.entries.some((e) => e.kind === 'assistant' && e.text === text)
  if (done((await app.call('chat.open', { project })) as ChatView)) return
  for (;;) {
    await app.until((event) => event.type === 'chat' && event.project === project && (event.entries as ChatEntry[]).some((e) => e.kind === 'assistant' && e.text === text), 30_000)
    if (done((await app.call('chat.open', { project })) as ChatView)) return
  }
}

/** A chat with one finished turn, made from the computer. */
async function chat(app: App): Promise<string> {
  const { project } = await app.sendDraft('new', 'make the project')
  await settled(app, project, 'made')
  return project
}

/** Reads a `text/event-stream` answer, each `data:` line as one event. */
function eventStream(response: Response) {
  if (response.body === null) throw new Error('no stream')
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  const events: Record<string, unknown>[] = []
  let buffered = ''
  const until = async (match: (event: Record<string, unknown>) => boolean, ms = 30_000) => {
    const deadline = Date.now() + ms
    for (let at = 0; ; ) {
      for (; at < events.length; at++) {
        const event = events[at]
        if (event !== undefined && match(event)) return event
      }
      const read = await Promise.race([reader.read(), Bun.sleep(Math.max(0, deadline - Date.now())).then(() => 'timeout' as const)])
      if (read === 'timeout') throw new Error('no matching event in time')
      if (read.done) throw new Error('the stream ended')
      buffered += read.value
      for (let end = buffered.indexOf('\n\n'); end >= 0; end = buffered.indexOf('\n\n')) {
        for (const line of buffered.slice(0, end).split('\n')) if (line.startsWith('data: ')) events.push(JSON.parse(line.slice('data: '.length)))
        buffered = buffered.slice(end + 2)
      }
    }
  }
  return { events, until, close: () => reader.cancel() }
}

const devices = async (app: App) => (await app.call('mobile.devices')) as PairedDevice[]

describe('pairing', () => {
  test('an expired code cannot pair', async () => {
    const { app, base } = await start(forwarding, { M3D_PAIRING_TTL_MS: '200' })
    const expired = await code(app)
    await Bun.sleep(400)
    const answer = await redeem(base, expired)
    expect(answer.status).toBe(403)
    expect(await devices(app)).toEqual([])
    await app.quit()
  })

  test('a used code cannot pair again, and gets the same answer as a wrong one', async () => {
    const { app, base } = await start(forwarding)
    const once = await code(app)
    const [first, second] = await Promise.all([redeem(base, once, 'iPhone'), redeem(base, once, 'iPad')])
    expect([first.status, second.status].sort()).toEqual([200, 403])
    const again = await redeem(base, once)
    const wrong = await redeem(base, 'not-the-code')
    // A pairing request comes before any token, so a large one is refused before it is read whole.
    expect((await fetch(`${base}/pair`, { method: 'POST', body: JSON.stringify({ code: 'x'.repeat(10_000), name: 'iPhone' }) })).status).toBe(413)
    expect([again.status, wrong.status]).toEqual([403, 403])
    expect(await again.json()).toEqual(await wrong.json())
    expect(await devices(app)).toHaveLength(1)
    await app.quit()
  })

  test('answers setup until Serve forwards to the service, then a QR of its address', async () => {
    const { app, port, setServe } = await start(() => ({}))
    expect(await pairing(app)).toEqual({ kind: 'setup', command: `tailscale serve --bg --https=${port} http://127.0.0.1:${port}` })
    // serve.test.ts covers which Serve status gets which answer.
    setServe(forwarding(port))
    const ready = await pairing(app)
    if (ready.kind !== 'ready') throw new Error(`pairing is ${ready.kind}`)
    expect(ready.url).toMatch(new RegExp(`^https://${HOST}:${port}/pair\\?code=[A-Za-z0-9_-]{22}$`))
    expect(ready.svg).toStartWith('<svg')
    expect(ready.expiresMs).toBeGreaterThan(Date.now())
    await app.quit()
  })
})

describe('a paired device', () => {
  test('reads nothing without a token, with an unknown one, or once forgotten', async () => {
    const { app, base } = await start(forwarding)
    const project = await chat(app)
    const { token, device } = await pair(app, base)
    expect((await as(base, token)(`/chats/${project}`)).status).toBe(200)
    expect((await fetch(`${base}/chats/${project}`)).status).toBe(401)
    // A second client on the tailnet that never paired.
    expect((await as(base, 'a-token-never-given')(`/chats/${project}`)).status).toBe(401)
    // A request Tailscale marks as from Funnel, the public internet, is refused even with a token.
    const funnel = await fetch(`${base}/chats/${project}`, { headers: { authorization: `Bearer ${token}`, 'tailscale-funnel-request': '?1' } })
    expect(funnel.status).toBe(403)
    // Without a token, no path says whether it is a route, or whether it parses.
    for (const path of ['/no-such-route', `/chats/${project}/files/%E0%A4%A`]) expect([path, (await fetch(`${base}${path}`)).status]).toEqual([path, 401])
    expect((await as(base, token)('/chats')).status).toBe(200)
    const stream = eventStream(await as(base, token)('/events'))

    expect(await app.call('mobile.forget', { device: device.id })).toEqual([])
    // The stream it opened before ends, so it hears no chat after it was forgotten.
    await expect(stream.until(() => false, 5_000)).rejects.toThrow('the stream ended')
    expect((await as(base, token)(`/chats/${project}`)).status).toBe(401)
    expect((await as(base, token)('/computer')).status).toBe(401)
    await app.quit()
  }, 60_000)

  test('reaches no sign-in, setting, or window method, and hears only chat events', async () => {
    const { app, base, projects } = await start(forwarding)
    const project = await chat(app)
    writeFileSync(join(projects, project, 'part.stl'), 'solid part')
    const { token } = await pair(app, base)
    const call = as(base, token)
    const methods = Object.keys(handlers({} as Services))
    const probes = ['/auth/status', '/settings', '/setup', '/printer', '/keychain', ...methods.flatMap((m) => [`/${m}`, `/${m.replace('.', '/')}`])]
    for (const path of probes) {
      for (const method of ['GET', 'POST', 'PUT']) expect([path, method, (await call(path, method === 'GET' ? {} : { method, body: {} })).status]).toEqual([path, method, 404])
    }

    const stream = eventStream(await call('/events'))
    const MARKER = 'sk-marker-5d1f0c9e'
    await app.call('auth.setKey', { provider: 'anthropic', key: MARKER })
    const { rev } = (await (await call(`/chats/${project}/draft`, { method: 'PUT', body: { text: 'hello', pictures: [] } })).json()) as { rev: number }
    expect((await call(`/chats/${project}/send`, { method: 'POST', body: { rev } })).status).toBe(200)
    await stream.until((event) => (event.entries as ChatEntry[]).some((e) => e.kind === 'assistant' && e.text === 'answered by faux-a'))
    expect(stream.events.filter((event) => event.type !== 'chat' && event.type !== 'project')).toEqual([])
    void stream.close()

    const gets = ['/computer', '/models', '/chats', `/chats/${project}`, `/chats/${project}/files`, `/chats/${project}/files/part.stl`]
    for (const path of gets) {
      const answer = await call(path)
      expect([path, answer.status]).toEqual([path, 200])
      expect(await answer.text()).not.toContain(MARKER)
    }
    await app.quit()
  }, 90_000)

  test('pairs, reads, drafts with a picture, sends once, changes both roles, and reads a model file', async () => {
    const { app, base, projects } = await start(forwarding)
    const project = await chat(app)
    const { token, device, computer } = await pair(app, base)
    expect(device.name).toBe('iPhone')
    expect(await devices(app)).toEqual([device])
    // The window hears the new device, so Settings shows it and takes the spent code away.
    expect(await app.until((event) => event.type === 'paired')).toEqual({ type: 'paired', device, devices: [device] })
    const call = as(base, token)

    expect(await (await call('/computer')).json()).toEqual({ ...computer, version: '9.9.9', device })
    const listed = (await (await call('/chats')).json()) as MobileChat[]
    expect(listed.map(({ id, lead, helper }) => ({ id, lead, helper }))).toEqual([{ id: project, lead: { provider: 'faux', modelId: 'faux-a' }, helper: null }])
    expect(Array.isArray(await (await call('/models')).json())).toBe(true)

    const stream = eventStream(await call('/events'))
    const opened = (await (await call(`/chats/${project}`)).json()) as MobileChatView
    expect(opened.modelNames).toContainEqual({ provider: 'openai-codex', modelId: 'gpt-6.3-sol', name: 'GPT 6.3 Sol' })
    expect(opened.modelNames).toContainEqual({ provider: 'openai-codex', modelId: 'gpt-6.1-sol', name: 'GPT 6.1 Sol' })
    expect(opened.entries.map((e) => e.kind)).toEqual(['user', 'assistant'])

    const saved = await call(`/chats/${project}/draft`, { method: 'PUT', body: { text: 'From the phone', pictures: [{ name: 'shot.png', data: PNG }] } })
    const { rev } = (await saved.json()) as { rev: number }
    const send = () => call(`/chats/${project}/send`, { method: 'POST', body: { rev } })
    // Two sends of one revision at once, as a retry that overlaps a slow answer, both answer and send it once.
    const [sent, overlapping] = await Promise.all([send(), send()])
    expect([sent.status, overlapping.status]).toEqual([200, 200])
    expect(((await sent.json()) as { project: { id: string } }).project.id).toBe(project)
    const answered = await stream.until((event) => (event.entries as ChatEntry[]).some((e) => e.kind === 'assistant' && e.text === 'answered by faux-a'))
    expect(answered.project).toBe(project)
    await settled(app, project, 'answered by faux-a')

    // Sent again with the same revision, as after a lost answer, it sends nothing more.
    expect((await send()).status).toBe(200)
    const asked = ((await (await call(`/chats/${project}`)).json()) as ChatView).entries.flatMap((e) => (e.kind === 'user' ? [e] : []))
    expect(asked.map(({ text, images }) => ({ text, images }))).toEqual([
      { text: 'make the project', images: [] },
      { text: 'From the phone', images: [`refs/draft-${rev}/shot.png`] },
    ])

    const roles = await call(`/chats/${project}/roles`, { method: 'PUT', body: { lead: { provider: 'faux', modelId: 'faux-b' }, helper: { provider: 'faux', modelId: 'faux-a' } } })
    expect(await roles.json()).toEqual({ lead: { provider: 'faux', modelId: 'faux-b' }, helper: { provider: 'faux', modelId: 'faux-a' } })
    // The window and the phone's stream both hear the change, so neither shows a stale pair.
    const changed = (event: Record<string, unknown>) => event.type === 'project' && (event.project as { model: { modelId: string } }).model.modelId === 'faux-b'
    await app.until(changed)
    await stream.until(changed)
    const alone = await call(`/chats/${project}/roles`, { method: 'PUT', body: { helper: null } })
    expect(await alone.json()).toEqual({ lead: { provider: 'faux', modelId: 'faux-b' }, helper: null })
    expect((await call(`/chats/${project}/roles`, { method: 'PUT', body: { lead: { provider: 'faux', modelId: 'no-such' } } })).status).toBe(500)

    const folder = join(projects, project)
    mkdirSync(join(folder, 'print'), { recursive: true })
    writeFileSync(join(folder, 'part.STL'), 'solid part')
    writeFileSync(join(folder, 'print', 'plate.3mf'), 'PK3mf')
    writeFileSync(join(folder, 'notes.txt'), 'not a model')
    utimesSync(join(folder, 'part.STL'), 1_000, 1_000)
    const files = (await (await call(`/chats/${project}/files`)).json()) as ModelFile[]
    expect(files.map((file) => file.rel)).toEqual(['print/plate.3mf', 'part.STL'])
    expect(files[1]).toEqual({ rel: 'part.STL', size: 'solid part'.length, modifiedMs: 1_000_000 })
    const read = await call(`/chats/${project}/files/print/plate.3mf`)
    expect([read.status, read.headers.get('content-type'), await read.text()]).toEqual([200, 'model/3mf', 'PK3mf'])
    expect(read.headers.get('access-control-allow-origin')).toBeNull()
    expect((await call(`/chats/${project}/files/part.STL`)).headers.get('content-type')).toBe('model/stl')
    // The phone names a file's version in the query, which the read leaves out of the file's name.
    expect(await (await call(`/chats/${project}/files/part.STL?v=1000000`)).text()).toBe('solid part')
    expect((await call('/chats/no-such-project')).status).toBe(404)
    expect((await call(`/chats/${project}/send`, { method: 'POST', body: { rev: 'one' } })).status).toBe(400)
    void stream.close()
    await app.quit()
  }, 60_000)

  test("drafts and sends apart from the computer's own unsent message, which state.get alone shows", async () => {
    const { app, base } = await start(forwarding)
    const project = await chat(app)
    const { token } = await pair(app, base)
    const call = as(base, token)
    const { rev: desk } = (await app.call('drafts.set', { key: project, text: 'Typed on the computer', attachments: [] })) as { rev: number }

    // A picture whose name is as long as a file name may be still goes out.
    const long = `${'p'.repeat(220)}.png`
    const { rev } = (await (await call(`/chats/${project}/draft`, { method: 'PUT', body: { text: 'From the phone', pictures: [{ name: long, data: PNG }] } })).json()) as { rev: number }
    const shown = async () => ((await app.call('state.get')) as StoredState).drafts
    expect(await shown()).toEqual({ [project]: { text: 'Typed on the computer', attachments: [], rev: desk } })
    expect((await call(`/chats/${project}/send`, { method: 'POST', body: { rev } })).status).toBe(200)
    await settled(app, project, 'answered by faux-a')
    expect(await shown()).toEqual({ [project]: { text: 'Typed on the computer', attachments: [], rev: desk } })
    const sent = ((await (await call(`/chats/${project}`)).json()) as ChatView).entries.flatMap((e) => (e.kind === 'user' ? e.images : []))
    expect(sent).toEqual([`refs/draft-${rev}/${long}`])
    await app.quit()
  }, 60_000)

  /** Holds the update gate's answer once `stall.held` is set, so a send waits after it read its draft. */
  const stalling = () => {
    const stall: { held: boolean; release?: () => void } = { held: false }
    const hold: NonNullable<NonNullable<Parameters<typeof spawnSidecar>[3]>['hold']> = (request, answer) => {
      if (request.method !== 'busy' || !stall.held || stall.release !== undefined) return answer()
      stall.release = answer
    }
    const stalled = async () => {
      let release: (() => void) | undefined
      await eventually('the send has asked for the update gate', () => (release = stall.release) !== undefined)
      return release as () => void
    }
    return { stall, hold, stalled }
  }

  /** The phone's calls for one chat, as a paired device. */
  const phone = (base: string, token: string, project: string) => {
    const call = as(base, token)
    return {
      call,
      draft: async (text: string, pictures: { name: string; data: string }[] = []) =>
        ((await (await call(`/chats/${project}/draft`, { method: 'PUT', body: { text, pictures } })).json()) as { rev: number }).rev,
      send: (rev: number) => call(`/chats/${project}/send`, { method: 'POST', body: { rev } }),
      settle: async (rev: number) => (await (await call(`/chats/${project}/sends/${rev}/settle`, { method: 'POST' })).json()) as { accepted: boolean },
      asked: async () => ((await (await call(`/chats/${project}`)).json()) as ChatView).entries.flatMap((e) => (e.kind === 'user' ? [e.text] : [])),
    }
  }

  describe('requests from a phone', () => {
    const names = ['new/draft', 'new/send', 'stop', 'retry', 'printed', 'preview', 'photos']
    const picture = { name: 'sample.png', data: PNG }
    const png = Buffer.from(PNG, 'base64')
    const put = (body: unknown) => ({ method: 'PUT', body })
    const post = (body: unknown) => ({ method: 'POST', body })
    const scratch = () => mkdtempSync(join(tmpdir(), 'm3d-phone-'))
    let app: App
    afterEach(async () => {
      if (app?.child.exitCode === null) await app.quit()
    })

    async function computer(env: Record<string, string> = {}, rust: Parameters<typeof start>[2] = {}) {
      const mac = await start(forwarding, env, rust)
      app = mac.app
      const restart = async (version?: string) => {
        if (app.child.exitCode === null) await app.quit()
        app = mac.launch(version)
        await app.until((e) => e.type === 'ready')
      }
      return { ...mac, restart }
    }

    const read = async (project: string) => (await app.call('chat.open', { project })) as ChatView
    const save = async (call: ReturnType<typeof as>, text: string) => {
      const response = await call('/new/draft', put({ text, pictures: [] }))
      expect(response.status).toBe(200)
      return (await response.json()) as { rev: number }
    }
    const preview = (folder: string) => {
      mkdirSync(join(folder, 'build'), { recursive: true })
      const path = join(folder, 'build', 'preview.png')
      writeFileSync(path, png)
      return path
    }

    /** Exercise the whole paired API and keep the replies, including the stream through the final change. */
    async function exercise({ base, projects }: Awaited<ReturnType<typeof start>>) {
      const paired = await pair(app, base)
      const answers = [JSON.stringify(paired)]
      const requests: Parameters<ReturnType<typeof as>>[] = []
      const request = as(base, paired.token)
      const call: typeof request = async (...args) => {
        const reply = await request(...args)
        expect([args[0], reply.status]).toEqual([args[0], 200])
        requests.push(args)
        if (args[0] !== '/events') answers.push(await reply.clone().text())
        return reply
      }
      const stream = eventStream(await call('/events'))
      const first = await call('/new/draft', put({ text: 'wait here', pictures: [picture] }))
      const sent = await call('/new/send', post(await first.json()))
      const { project: { id } } = (await sent.json()) as { project: { id: string } }
      const chat = `/chats/${id}`
      const opened = (await (await call(chat)).json()) as ChatView
      await call(`${chat}/stop`, post({ work: opened.work }))
      const folder = join(projects, id)
      preview(folder)
      writeFileSync(join(folder, 'shape.stl'), 'solid')
      await call(`${chat}/preview`)
      await call(`${chat}/photos/${opened.entries.find((e) => e.kind === 'user')?.id}/0`)
      for (const path of ['/computer', '/models', '/chats', `${chat}/files`, `${chat}/files/shape.stl`]) await call(path)
      await call(`${chat}/roles`, put({ helper: null }))
      const draft = await call(`${chat}/draft`, put({ text: 'Fail.', pictures: [] }))
      const { rev } = (await draft.json()) as { rev: number }
      await call(`${chat}/send`, post({ rev }))
      await call(`${chat}/sends/${rev}/settle`, { method: 'POST' })
      await eventually('failure', async () => (await read(id)).waiting?.kind === 'error')
      const work = (await read(id)).work
      await call(`${chat}/retry`, post({ work }))
      await eventually('failure after retry', async () => (await read(id)).waiting?.kind === 'error')
      await call(`${chat}/printed`, put({ printed: true }))
      await stream.until((event) => event.type === 'project' && (event.project as protocol.Project).printed === true)
      await stream.close()
      answers.push(...stream.events.map((e) => JSON.stringify(e)))
      return { ...paired, answers, id, requests }
    }

    async function denied(base: string, { requests, id }: Awaited<ReturnType<typeof exercise>>, token: string) {
      const before = await app.call('state.get')
      const { entries, work } = await read(id)
      for (const args of requests) {
        const res = await as(base, token)(...args)
        expect([args[0], res.status]).toEqual([args[0], 401])
      }
      expect(await app.call('state.get')).toEqual(before)
      expect(await read(id)).toMatchObject({ entries, work, running: false })
    }

    test('R1: only a token issued here grants access', async () => {
      const mac = await computer()
      const done = await exercise(mac)
      await denied(mac.base, done, '')
      await denied(mac.base, done, 'not-issued')
    }, 60_000)

    test('R2: forgetting a device also cancels its pending first send', async () => {
      const { stall, hold, stalled } = stalling()
      const mac = await computer({}, { hold })
      const done = await exercise(mac)
      const call = as(mac.base, done.token)
      const draft = await save(call, 'paused')
      const heard = eventStream(await as(mac.base, (await pair(app, mac.base)).token)('/events'))
      stall.held = true
      const sending = call('/new/send', post(draft))
      const release = await stalled()
      await app.call('mobile.forget', { device: done.device.id })
      release()
      expect((await sending).status).toBe(401)
      const saved = (await app.call('state.get')) as StoredState
      const made = saved.projects.find((p) => p.title === 'paused')!
      expect(await read(made.id)).toMatchObject({ entries: [], running: false, work: null })
      // The open window hears of the design and its unsent words at once.
      await app.until((e) => e.type === 'project' && (e.project as protocol.Project).id === made.id, 5_000)
      await app.until((e) => e.type === 'draft' && e.project === made.id && (e.draft as { text: string }).text === 'paused', 5_000)
      // Another phone hears of the design, and of a later mark, and nothing of the draft in between.
      await app.call('projects.markPrinted', { project: made.id })
      await heard.until((e) => e.type === 'project' && (e.project as protocol.Project).id === made.id && (e.project as protocol.Project).printed === true)
      expect(heard.events.map((e) => e.type)).toEqual(['project', 'project'])
      await heard.close()
      await denied(mac.base, done, done.token)
    }, 60_000)

    test('R2: a phone forgotten while its request arrives changes nothing', async () => {
      const mac = await computer()
      const id = await chat(app)
      await app.sendDraft(id, 'Fail.')
      await eventually('failure', async () => (await read(id)).waiting?.kind === 'error')
      const failed = (await read(id)).work
      const busy = await chat(app)
      await app.sendDraft(busy, 'wait here')
      const running = (await read(busy)).work
      const writes: [string, string, (rev: { rev: number }) => unknown][] = [
        ['PUT', '/new/draft', () => ({ text: 'late', pictures: [] })],
        ['POST', '/new/send', (rev) => rev],
        ['PUT', `/chats/${id}/draft`, () => ({ text: 'late', pictures: [] })],
        ['POST', `/chats/${id}/retry`, () => ({ work: failed })],
        ['POST', `/chats/${busy}/stop`, () => ({ work: running })],
        ['PUT', `/chats/${id}/printed`, () => ({ printed: true })],
        ['PUT', `/chats/${id}/roles`, () => ({ lead: { provider: 'faux', modelId: 'faux-b' } })],
      ]
      const before = [await read(id), await read(busy)].map(({ entries, work, waiting }) => ({ entries, work, waiting }))
      for (const [method, path, payload] of writes) {
        const { token, device } = await pair(app, mac.base)
        const rev = await save(as(mac.base, token), 'first')
        const { drafts, projects } = (await app.call('state.get')) as StoredState
        const text = JSON.stringify(payload(rev))
        let finish = () => {}
        // The token is read once the head of the request is in. The rest of the body comes after the phone is forgotten.
        const reply = fetch(`${mac.base}${path}`, {
          method,
          headers: { authorization: `Bearer ${token}` },
          body: new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(text.slice(0, 1)))
              finish = () => {
                controller.enqueue(new TextEncoder().encode(text.slice(1)))
                controller.close()
              }
            },
          }),
        })
        await Bun.sleep(150)
        await app.call('mobile.forget', { device: device.id })
        finish()
        const answer = await reply
        expect([path, answer.status]).toEqual([path, 401])
        const after = (await app.call('state.get')) as StoredState
        expect([path, after.drafts, after.projects]).toEqual([path, drafts, projects])
      }
      expect([await read(id), await read(busy)].map(({ entries, work, waiting }) => ({ entries, work, waiting }))).toEqual(before)
      expect((await read(busy)).running).toBe(true)
    }, 60_000)

    test('R3: the service exposes only the agreed verbs and paths', async () => {
      const { base } = await computer()
      const call = as(base, (await pair(app, base)).token)
      expect(await (await call('/computer')).json()).toMatchObject({ requests: expect.arrayContaining(names) })
      const routes = Mobile.routes({} as MobileOptions)
      expect(routes.map(({ method, path }) => `${method} ${path.slice('/api/v1/'.length)}`).sort()).toEqual([
        'GET computer', 'GET models', 'GET chats', 'GET chats/:project', 'GET events',
        'PUT chats/:project/draft', 'POST chats/:project/send', 'POST chats/:project/sends/:rev/settle',
        'PUT chats/:project/roles', 'GET chats/:project/files', 'GET chats/:project/files/*rel',
        'PUT new/draft', 'POST new/send', 'POST chats/:project/stop', 'POST chats/:project/retry',
        'PUT chats/:project/printed', 'GET chats/:project/preview', 'GET chats/:project/photos/:message/:number',
      ].sort())
    }, 60_000)

    test('R4: the paired API never initiates or completes an account change', async () => {
      const log = join(scratch(), 'accounts')
      const mac = await computer({ M3D_LOGIN_LOG: log })
      await app.call('auth.logout', { provider: 'anthropic' })
      expect(readFileSync(log, 'utf8')).toBe('logout\n')
      const { answers } = await exercise(mac)
      expect(readFileSync(log, 'utf8')).toBe('logout\n')
      for (const answer of answers) expect(answer).not.toMatch(/"(url|code|manual_code)"|"type":"login"/)
    }, 60_000)

    test('R5: replies and live changes omit the credential stored by the window', async () => {
      const writes: unknown[] = []
      const mac = await computer({}, { hold(request, answer) {
        if (request.method === 'keychain.set' || request.method === 'keychain.delete') writes.push(request.method)
        answer()
      } })
      const marker = crypto.randomUUID()
      await app.call('auth.setKey', { provider: 'anthropic', key: marker })
      expect(mac.keychain.get('anthropic')).toContain(marker)
      const { answers } = await exercise(mac)
      for (const answer of answers) expect(answer).not.toContain(marker)
      expect(writes).toEqual(['keychain.set'])
    }, 60_000)

    test('R6: a phone hears a mark set at the computer', async () => {
      const { base } = await computer()
      const id = await chat(app)
      const stream = eventStream(await as(base, (await pair(app, base)).token)('/events'))
      await app.call('projects.markPrinted', { project: id })
      await stream.until((e) => e.type === 'project' && (e.project as protocol.Project).printed === true, 5_000)
      await stream.close()
    }, 60_000)

    test('R6: the sidebar hears both changes without any Bambu operation', async () => {
      const operations: unknown[] = []
      const { base } = await computer({}, { hold(request, answer) {
        if (request.method === 'printer.check' || request.method === 'slice') operations.push(request.method)
        answer()
      } })
      const id = await chat(app)
      const call = as(base, (await pair(app, base)).token)
      for (const printed of [true, false]) {
        expect((await call(`/chats/${id}/printed`, put({ printed }))).status).toBe(200)
        await app.until((e) => e.type === 'project' && (e.project as protocol.Project).id === id && (e.project as protocol.Project).printed === printed)
        expect(await app.call('projects.status')).toMatchObject({ [id]: { printed } })
        expect(await (await call('/chats')).json()).toMatchObject([{ id, status: { printed } }])
      }
      expect(operations).toEqual([])
    }, 60_000)

    for (const recovery of ['immediate replay', 'proxy conflict', 'offline relaunch', 'JSON conflict and relaunch', 'refusal and relaunch']) {
      test(`R7: the phone Sender starts one design after a double tap and lost reply (${recovery})`, async () => {
        const { base, dir } = await computer()
        const { token } = await pair(app, base)
        const unpaired = as(base, '')
        expect((await unpaired('/new/draft', put({ text: 'unpaired', pictures: [] }))).status).toBe(401)
        expect((await unpaired('/new/send', post({ rev: 1 }))).status).toBe(401)
        expect(((await app.call('state.get')) as StoredState).projects).toEqual([])

        // Load the window code at runtime so it keeps its own DOM and TypeScript settings.
        const { Sender } = await import(join(import.meta.dir, '../../src/mobile/outbox.ts'))
        const { runOn } = await import(join(import.meta.dir, '../../src/mobile/remote.ts'))
        const file = (project: string) => join(dir, `phone-${encodeURIComponent(project)}.json`)
        const text = 'desk bracket'
        if (recovery === 'refusal and relaunch') {
          // A previous pairing left this draft with no way to check its send.
          await Bun.write(file(protocol.START), JSON.stringify({ text, pictures: [], sent: null, mayHaveArrived: true }))
        }
        const replies: string[] = []
        let lost: string | undefined
        let authorized = true
        const opened: string[] = []
        const launch = () => new Sender(protocol.START, 'connected', ({ created }: { created: { id: string } }) => opened.push(created.id))
        runOn({
          drafts: {
            load: async (project: string) => existsSync(file(project)) ? Bun.file(file(project)).json() : null,
            save: async (project: string, draft: unknown) => { await Bun.write(file(project), JSON.stringify(draft)) },
          },
          request: async (path: string, init: RequestInit) => {
            const headers = new Headers(init.headers)
            if (authorized) headers.set('authorization', `Bearer ${token}`)
            const response = await fetch(new URL(path, base), { ...init, headers })
            replies.push(`${init.method} ${path} ${response.status}`)
            if (path === '/api/v1/new/send' && response.ok && lost === undefined) {
              lost = ((await response.json()) as { project: protocol.Project }).project.id
              if (recovery === 'proxy conflict') return new Response('Conflict', { status: 409 })
              if (recovery === 'offline relaunch' || recovery === 'JSON conflict and relaunch') sender.link('offline')
              if (recovery === 'JSON conflict and relaunch') return Response.json({ error: 'Upstream conflict' }, { status: 409 })
              if (recovery === 'refusal and relaunch') authorized = false
              throw new Error('Lost the first send reply')
            }
            return response
          },
        })
        let sender = launch()
        try {
          await eventually('the phone loaded its draft', () => sender.outbox().kind === 'draft')
          if (recovery !== 'refusal and relaunch') sender.write(text)
          await Promise.all([sender.send(null), sender.send(null)])
          const expected = ['PUT /api/v1/new/draft 200', 'POST /api/v1/new/send 200']
          expect(replies.slice(0, 2)).toEqual(expected)
          if (!lost) throw new Error('The first send returned no project ID')
          if (recovery.endsWith('relaunch')) {
            if (recovery === 'refusal and relaunch') expected.push('POST /api/v1/new/send 401')
            expect(replies).toEqual(expected)
            expect(opened).toEqual([])
            await sender.pause()
            sender.close()
            authorized = true
            sender = launch()
            if (recovery === 'JSON conflict and relaunch') {
              await eventually('the phone finished reloading the draft', () => sender.outbox().kind === 'draft')
              await sender.send(null)
              expect(((await app.call('state.get')) as StoredState).projects.map((p) => p.id)).toEqual([lost])
            } else if (recovery === 'offline relaunch') {
              await eventually('the phone recovered its unconfirmed start', () => opened.length > 0)
            } else {
              await eventually('the phone reloaded the refused start', () => sender.outbox().kind !== 'loading')
              expect(sender.outbox()).toMatchObject({ kind: 'draft', message: { text }, mayHaveArrived: true })
              await sender.send(null)
            }
          }
          expect(replies).toEqual([...expected, 'POST /api/v1/new/send 200'])
          expect(opened).toEqual([lost])
          const { projects } = (await app.call('state.get')) as StoredState
          expect(projects.map((p) => p.id)).toEqual([lost])
          await settled(app, lost, 'answered by faux-a')
          expect((await read(lost)).entries.flatMap((e) => e.kind === 'user' ? [e.text] : [])).toEqual([text])
        } finally {
          await sender.pause()
          sender.close()
          runOn(null)
        }
      }, 60_000)
    }

    test('R7: a start cut off before its message leaves the words at the computer, and one repeat sends them', async () => {
      const { stall, hold, stalled } = stalling()
      const { base, restart } = await computer({}, { hold })
      const call = as(base, (await pair(app, base)).token)
      const draft = await save(call, 'cut off')
      stall.held = true
      const lost = call('/new/send', post(draft)).catch(() => undefined)
      await stalled()
      app.child.kill('SIGKILL')
      await Promise.all([lost, app.child.exited])
      stall.held = false
      await restart()
      const saved = (await app.call('state.get')) as StoredState
      const made = saved.projects.filter((p) => p.title === 'cut off')
      expect(made).toHaveLength(1)
      expect(saved.drafts[made[0]!.id]).toMatchObject({ text: 'cut off' })
      for (let ask = 0; ask < 2; ask++) expect(await (await call('/new/send', post(draft))).json()).toMatchObject({ project: { id: made[0]!.id } })
      await settled(app, made[0]!.id, 'answered by faux-a')
      const after = (await app.call('state.get')) as StoredState
      expect(after.projects).toHaveLength(1)
      expect(after.drafts).toEqual({})
      expect((await read(made[0]!.id)).entries.map((e) => e.kind)).toEqual(['user', 'assistant'])
    }, 60_000)

    test('R7: a repeat adds nothing once the person sent the cut-off words at the computer', async () => {
      const { stall, hold, stalled } = stalling()
      const { base, restart } = await computer({}, { hold })
      const call = as(base, (await pair(app, base)).token)
      const draft = await save(call, 'cut off')
      stall.held = true
      const lost = call('/new/send', post(draft)).catch(() => undefined)
      await stalled()
      app.child.kill('SIGKILL')
      await Promise.all([lost, app.child.exited])
      stall.held = false
      await restart()
      const id = ((await app.call('state.get')) as StoredState).projects[0]!.id
      await app.sendDraft(id, 'cut off, and edited here')
      await settled(app, id, 'answered by faux-a')
      const before = await read(id)
      expect(await (await call('/new/send', post(draft))).json()).toMatchObject({ project: { id } })
      expect((await read(id)).entries).toEqual(before.entries)
      expect((await read(id)).work).toBe(before.work)
    }, 60_000)

    test("R7: a repeat still sends its words when another phone's message reached the design first", async () => {
      const { stall, hold, stalled } = stalling()
      const { base, restart } = await computer({}, { hold })
      const call = as(base, (await pair(app, base)).token)
      const other = (await pair(app, base)).token
      const draft = await save(call, 'mine')
      stall.held = true
      const lost = call('/new/send', post(draft)).catch(() => undefined)
      await stalled()
      app.child.kill('SIGKILL')
      await Promise.all([lost, app.child.exited])
      stall.held = false
      await restart()
      const id = ((await app.call('state.get')) as StoredState).projects[0]!.id
      const device = phone(base, other, id)
      expect((await device.send(await device.draft('theirs'))).status).toBe(200)
      await settled(app, id, 'answered by faux-a')
      const texts = async () => (await read(id)).entries.flatMap((e) => (e.kind === 'user' ? [e.text] : []))
      expect(await texts()).toEqual(['theirs'])
      for (let ask = 0; ask < 2; ask++) {
        expect((await call('/new/send', post(draft))).status).toBe(200)
        await eventually('idle', async () => !(await read(id)).running)
        expect(await texts()).toEqual(['theirs', 'mine'])
      }
    }, 60_000)

    test('R7: two simultaneous starts with the same photo return the same design', async () => {
      const { base } = await computer()
      const call = as(base, (await pair(app, base)).token)
      const saved = await call('/new/draft', put({ text: 'desk bracket', pictures: [picture] }))
      expect(saved.status).toBe(200)
      const { rev } = await saved.json() as { rev: number }
      const send = () => call('/new/send', post({ rev }))
      const replies = await Promise.all([send(), send()])
      expect(replies.map((reply) => reply.status)).toEqual([200, 200])
      const { project } = await replies[0]!.json() as { project: protocol.Project }
      expect(await replies[1]!.json()).toEqual({ project })
      await settled(app, project.id, 'answered by faux-a')
      expect((await app.call('state.get') as StoredState).projects).toEqual([project])
      const messages = (await read(project.id)).entries.filter((entry) => entry.kind === 'user')
      expect(messages).toMatchObject([{ text: 'desk bracket', images: ['refs/draft-' + rev + '/sample.png'] }])
    }, 60_000)

    test('R7: a revision belongs to its sender across overlap and reboot', async () => {
      const gate = scratch()
      const { base, restart } = await computer({ M3D_READ_GATE: gate })
      const call = as(base, (await pair(app, base)).token)
      const other = as(base, (await pair(app, base)).token)
      const stale = await save(call, 'before')
      const draft = await save(call, 'bracket')
      const send = () => call('/new/send', post(draft))
      const changed = await call('/new/send', post(stale))
      expect(changed.status).toBe(409)
      expect(await changed.json()).toEqual({ error: 'The draft changed before it went out. Send it again.' })
      expect((await other('/new/send', post(draft))).status).toBe(409)
      const [lost, seen] = await Promise.all([send(), send()])
      expect([lost.status, seen.status]).toEqual([200, 200])
      await lost.body?.cancel()
      const { project } = (await seen.json()) as { project: protocol.Project }
      expect(project).toMatchObject({ model: { modelId: 'faux-a' }, helper: null, engine: 'manifold' })
      await settled(app, project.id, 'answered by faux-a')
      await restart()
      expect(await (await send()).json()).toEqual({ project })
      expect((await other('/new/send', post(draft))).status).toBe(409)
      expect((await app.call('state.get') as StoredState).projects).toEqual([project])
      expect((await read(project.id)).entries.map((e) => e.kind)).toEqual(['user', 'assistant'])
      expect(readFileSync(join(gate, 'messages'), 'utf8')).toBe('bracket\n')
      const desk = await app.sendDraft('new', 'make the project')
      expect((await call('/new/send', post({ rev: desk.rev }))).status).toBe(409)
    }, 60_000)

    test('R8: a stop joins its peer and a retry receipt survives another failure and restart', async () => {
      const gate = scratch()
      const { base, restart, projects } = await computer({ M3D_READ_GATE: gate })
      const id = await chat(app)
      const call = as(base, (await pair(app, base)).token)
      const path = `/chats/${id}`
      const work = async () => ((await (await call(path)).json()) as ChatView).work
      const stop = (work: string | null) => call(`${path}/stop`, post({ work }))
      const retry = (work: string | null) => call(`${path}/retry`, post({ work }))
      const hold = join(gate, 'hold-abort')
      const aborts = () => readFileSync(join(gate, 'aborts'), 'utf8')
      const failed = () => eventually('model refused', async () => (await read(id)).waiting?.kind === 'error')
      const first = await work()
      await app.sendDraft(id, 'wait for me')
      const running = await work()
      expect((await stop(running)).status).toBe(200)
      await app.sendDraft(id, 'wait for both')
      const both = await work()
      expect((await stop(running)).status).toBe(409)
      expect(await read(id)).toMatchObject({ running: true, work: both })
      writeFileSync(hold, '')
      const one = stop(both)
      await eventually('second abort reached', () => aborts() === 'abort\nabort\n')
      let joined = false
      const two = stop(both).then((response) => {
        joined = true
        return response
      })
      // Let the tool end on its own while the abort is still in flight.
      writeFileSync(join(projects, id, 'go'), '')
      await eventually('work ended before abort', async () => !(await read(id)).running)
      const device = phone(base, (await pair(app, base)).token, id)
      expect((await device.send(await device.draft('blocked'))).status).toBe(423)
      const three = stop(both)
      expect(joined).toBe(false)
      rmSync(hold)
      expect((await Promise.all([one, two, three])).map((r) => r.status)).toEqual([200, 200, 200])
      expect(aborts()).toBe('abort\nabort\n')

      await app.sendDraft(id, 'Fail.')
      await failed()
      const failure = await work()
      expect((await retry(first)).status).toBe(409)
      const lost = await retry(failure)
      expect(lost.status).toBe(200)
      await lost.body?.cancel()
      await failed()
      const again = await work()
      expect(again).not.toBe(failure)
      expect(await (await retry(failure)).json()).toEqual({ retried: false })
      await restart()
      expect(await (await retry(failure)).json()).toEqual({ retried: false })
      expect(await work()).toBe(again)
      expect(readFileSync(join(gate, 'messages'), 'utf8').split('\n').filter((s) => s === 'Fail.')).toHaveLength(2)

      rmSync(join(projects, id, 'go'))
      writeFileSync(hold, '')
      await app.sendDraft(id, 'wait through restart')
      expect((await retry(again)).status).toBe(409)
      const interrupted = stop(await work()).catch(() => undefined)
      await eventually('third abort reached', () => aborts() === 'abort\nabort\nabort\n')
      await app.quit()
      await interrupted
      rmSync(hold)
      await restart()
      await eventually('startup completed the stop', async () => !(await read(id)).running)
      expect((await read(id)).waiting).toBeNull()
      expect(aborts()).toBe('abort\nabort\nabort\nabort\n')
      await app.sendDraft(id, 'resumed')
      await eventually('the new answer', async () => {
        const view = await read(id)
        return !view.running && view.entries.at(-1)?.kind === 'assistant'
      })
    }, 90_000)

    test('R8: finishing a saved stop after an update starts no turn the old version left', async () => {
      const gate = scratch()
      const { base, restart } = await computer({ M3D_READ_GATE: gate })
      const stopped = await chat(app)
      const left = await chat(app)
      const call = as(base, (await pair(app, base)).token)
      await app.sendDraft(stopped, 'wait to be stopped')
      await app.sendDraft(left, 'wait for the update')
      writeFileSync(join(gate, 'hold-abort'), '')
      const lost = call(`/chats/${stopped}/stop`, post({ work: (await read(stopped)).work })).catch(() => undefined)
      await eventually('the stop was saved', () => existsSync(join(gate, 'aborts')))
      app.child.kill('SIGKILL')
      await Promise.all([lost, app.child.exited])
      rmSync(join(gate, 'hold-abort'))
      const asked = readFileSync(join(gate, 'messages'), 'utf8')
      await restart('10.0.0')
      await eventually('the stop ended', async () => !(await read(stopped)).running)
      expect((await read(stopped)).waiting).toBeNull()
      expect(await read(left)).toMatchObject({ running: false, waiting: { kind: 'error', fix: 'Go on' } })
      expect(readFileSync(join(gate, 'messages'), 'utf8')).toBe(asked)
    }, 60_000)

    test('R8: a stop whose abort failed is finished by the next stop', async () => {
      const gate = scratch()
      const { base } = await computer({ M3D_READ_GATE: gate })
      const id = await chat(app)
      const call = as(base, (await pair(app, base)).token)
      await app.sendDraft(id, 'wait for me')
      const { work } = await read(id)
      writeFileSync(join(gate, 'fail-abort'), '')
      expect((await call(`/chats/${id}/stop`, post({ work }))).status).toBe(500)
      expect((await call(`/chats/${id}/stop`, post({ work }))).status).toBe(200)
      expect((await read(id)).running).toBe(false)
      await app.sendDraft(id, 'after the stop')
      await settled(app, id, 'answered by faux-a')
    }, 60_000)

    test('the list tracks a preview before export and its removal under a newer file', async () => {
      const { base, projects } = await computer()
      const call = as(base, (await pair(app, base)).token)
      const id = await chat(app)
      const folder = join(projects, id)
      const file = preview(folder)
      utimesSync(file, 1, 1)
      writeFileSync(join(folder, 'notes.txt'), 'newer')
      const list = async () => (await (await call('/chats')).json() as (MobileChat & { previewMs: number | null })[]).find(chat => chat.id === id)!
      const before = await list()
      expect(before.status.parts).toBe(0)
      expect(before.previewMs).toBe(1000)
      rmSync(file)
      const after = await list()
      expect(after.status.lastMs).toBe(before.status.lastMs)
      expect(after.previewMs).toBeNull()
      symlinkSync(join(folder, 'notes.txt'), file)
      expect((await list()).previewMs).toBeNull()
    }, 5_000)

    test('R9: image reads stay with the selected entry and project', async () => {
      const { base, projects } = await computer()
      const { token } = await pair(app, base)
      const id = await chat(app)
      const device = phone(base, token, id)
      const rev = await device.draft('reference', [picture])
      expect((await device.send(rev)).status).toBe(200)
      await settled(app, id, 'answered by faux-a')
      const entry = (await read(id)).entries.find((e) => e.kind === 'user' && e.images.length > 0)
      if (entry?.kind !== 'user') throw new Error('missing picture')
      const folder = join(projects, id)
      const image = preview(folder)
      const path = `/chats/${id}`
      const photo = `photos/${entry.id}/0`
      for (const name of [photo, 'preview']) {
        const res = await device.call(`${path}/${name}`)
        expect(res.status).toBe(200)
        expect(res.headers.get('content-type')).toBe('image/png')
        expect(Buffer.from(await res.arrayBuffer())).toEqual(png)
      }
      // A photo keeps its name from the phone, whatever its bytes are.
      const jpeg = Buffer.from('ffd8ffe000104a464946', 'hex')
      const named = await device.draft('misnamed', [{ name: 'misnamed.png', data: jpeg.toString('base64') }])
      expect((await device.send(named)).status).toBe(200)
      const misnamed = (await read(id)).entries.findLast((e) => e.kind === 'user')
      expect((await device.call(`${path}/photos/${misnamed?.id}/0`)).status).toBe(200)
      await eventually('answered', async () => !(await read(id)).running)
      const other = await chat(app)
      for (const route of [`/chats/${other}/${photo}`, `/chats/${other}/preview`, `${path}/photos/${entry.id}/1`,
        `${path}/photos/${entry.id}/0%2F..%2Fsample.png`, `${path}/photos/..%2F${other}/0`, `${path}/preview/..%2F${other}`]) {
        expect([route, (await device.call(route)).status]).toEqual([route, 404])
      }
      writeFileSync(image, 'wrong format')
      expect((await device.call(`${path}/preview`)).status).toBe(404)
      writeFileSync(image, Buffer.concat([png, Buffer.alloc(8 * 1024 * 1024)]))
      expect((await device.call(`${path}/preview`)).status).toBe(404)
      const outside = preview(join(projects, other))
      for (const [file, name] of [[image, 'preview'], [join(folder, entry.images[0]!), photo]] as const) {
        rmSync(file)
        symlinkSync(outside, file)
        expect((await device.call(`${path}/${name}`)).status).toBe(404)
      }
    }, 60_000)

    test('R10: three start drafts can be edited independently', async () => {
      const { base } = await computer()
      const first = as(base, (await pair(app, base)).token)
      const second = as(base, (await pair(app, base)).token)
      const { rev } = (await app.call('drafts.set', { key: 'new', text: 'desktop', attachments: [] })) as { rev: number }
      const a = await save(first, 'one')
      const b = await save(second, 'two')
      for (const [call, draft, title] of [[first, a, 'one'], [second, b, 'two']] as const) {
        expect(await (await call('/new/send', post(draft))).json()).toMatchObject({ project: { title } })
        expect((await app.call('state.get') as StoredState).drafts).toEqual({ new: { text: 'desktop', rev, attachments: [] } })
      }
    }, 60_000)

    test('R11: capabilities match registered routes and tolerate older and newer servers', async () => {
      const { base } = await computer()
      const call = as(base, (await pair(app, base)).token)
      const info = (await (await call('/computer')).json()) as protocol.Computer
      expect(info.requests?.slice().sort()).toEqual([...names].sort())
      const routes = Mobile.routes({} as MobileOptions)
      expect(protocol.readRequests(info)).toEqual(routes.flatMap((r) => r.name ?? []))
      expect(protocol.readRequests({})).toEqual([])
      expect(protocol.readRequests({ requests: ['future', 'printed'] })).toEqual(['printed'])
    }, 60_000)
  })

  test('settles a send whose answer was lost as accepted once the chat holds it, and a replay starts no second job', async () => {
    const { app, base } = await start(forwarding)
    const project = await chat(app)
    const { token } = await pair(app, base)
    const device = phone(base, token, project)

    const rev = await device.draft('From the phone')
    // The answer is dropped before the device reads it, as when the link goes down mid-send.
    const lost = new AbortController()
    await fetch(`${base}/chats/${project}/send`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ rev }), signal: lost.signal })
    lost.abort()
    expect(await device.settle(rev)).toEqual({ accepted: true })
    expect(await device.settle(rev)).toEqual({ accepted: true })
    expect((await device.send(rev)).status).toBe(200)
    await settled(app, project, 'answered by faux-a')

    expect(await device.asked()).toEqual(['make the project', 'From the phone'])
    expect((await device.call(`/chats/${project}/sends/one/settle`, { method: 'POST' })).status).toBe(400)
    await app.quit()
  }, 60_000)

  test('settles a send the chat does not hold as refused for good, so a late post of it starts no job', async () => {
    const { app, base } = await start(forwarding)
    const project = await chat(app)
    const { token } = await pair(app, base)
    const device = phone(base, token, project)

    const rev = await device.draft('From the phone')
    expect(await device.settle(rev)).toEqual({ accepted: false })
    const late = await device.send(rev)
    expect([late.status, await late.json()]).toEqual([409, { error: 'The draft changed before it went out. Send it again.' }])
    expect(await device.settle(rev)).toEqual({ accepted: false })
    expect(await device.asked()).toEqual(['make the project'])
    expect(((await app.call('chat.open', { project })) as ChatView).running).toBe(false)
    await app.quit()
  }, 60_000)

  test('settles a stalled send as refused, so only the message sent after it starts a job and keeps its picture', async () => {
    const { stall, hold, stalled } = stalling()
    const { app, base, projects } = await start(forwarding, {}, { hold })
    const project = await chat(app)
    const { token } = await pair(app, base)
    const device = phone(base, token, project)
    const picture = [{ name: 'clip.png', data: PNG }]

    const first = await device.draft('Make it 2 mm thicker', picture)
    stall.held = true
    const sending = device.send(first)
    const release = await stalled()
    expect(await device.settle(first)).toEqual({ accepted: false })
    release()
    expect((await sending).status).toBe(409)

    const second = await device.draft('Make it 2 mm thicker', picture)
    expect((await device.send(second)).status).toBe(200)
    await settled(app, project, 'answered by faux-a')
    expect(await device.asked()).toEqual(['make the project', 'Make it 2 mm thicker'])
    expect(existsSync(join(projects, project, 'refs', `draft-${second}`, 'clip.png'))).toBe(true)
    await app.quit()
  }, 60_000)

  test('keeps a file put in place of a copied picture while the send waited, when that send is refused', async () => {
    const { stall, hold, stalled } = stalling()
    const { app, base, projects } = await start(forwarding, {}, { hold })
    const project = await chat(app)
    const { token } = await pair(app, base)
    const device = phone(base, token, project)

    const rev = await device.draft('Make it 2 mm thicker', [{ name: 'clip.png', data: PNG }])
    stall.held = true
    const sending = device.send(rev)
    const release = await stalled()
    // Someone puts their own file where the send copied its picture, while the send waits for its pass.
    const copy = join(projects, project, 'refs', `draft-${rev}`, 'clip.png')
    rmSync(copy)
    writeFileSync(copy, 'theirs')
    expect(await device.settle(rev)).toEqual({ accepted: false })
    release()

    expect((await sending).status).toBe(409)
    expect(readFileSync(copy, 'utf8')).toBe('theirs')
    await app.quit()
  }, 60_000)

  test('refuses a send that stalled past an edit, so only the edited message starts a job', async () => {
    const { stall, hold, stalled } = stalling()
    const { app, base, projects } = await start(forwarding, {}, { hold })
    const project = await chat(app)
    const { token } = await pair(app, base)
    const device = phone(base, token, project)

    const first = await device.draft('Make it 2 mm thicker', [{ name: 'clip.png', data: PNG }])
    stall.held = true
    const sending = device.send(first)
    const release = await stalled()
    const edited = await device.draft('Make it 3 mm thicker')
    release()

    const refused = await sending
    expect([refused.status, await refused.json()]).toEqual([409, { error: 'The draft changed before it went out. Send it again.' }])
    expect((await device.send(edited)).status).toBe(200)
    await settled(app, project, 'answered by faux-a')
    expect(await device.asked()).toEqual(['make the project', 'Make it 3 mm thicker'])
    await app.quit()
  }, 60_000)

  test('answers a replay that overlaps the first send with the chat, and starts one job', async () => {
    const { stall, hold, stalled } = stalling()
    const { app, base } = await start(forwarding, {}, { hold })
    const project = await chat(app)
    const { token } = await pair(app, base)
    const device = phone(base, token, project)

    const rev = await device.draft('From the phone')
    stall.held = true
    const sending = device.send(rev)
    const release = await stalled()
    // The replay reads the draft before the first send commits, then waits behind it for the update gate.
    const replaying = device.send(rev)
    await Bun.sleep(100)
    release()
    const [first, replay] = await Promise.all([sending, replaying])
    expect([first.status, replay.status]).toEqual([200, 200])
    expect(await first.json()).toMatchObject({ project: { id: project } })
    await settled(app, project, 'answered by faux-a')
    expect(await device.asked()).toEqual(['make the project', 'From the phone'])
    await app.quit()
  }, 60_000)

  test('refuses a send while the agent works, and a send to a retired lead, with the words the device shows', async () => {
    const { app, base, projects } = await start(forwarding, { M3D_RETIRED: 'faux-b' })
    const project = await chat(app)
    const { token } = await pair(app, base)
    const device = phone(base, token, project)

    expect((await device.send(await device.draft('please wait'))).status).toBe(200)
    await eventually("the turn's command has started", () => existsSync(join(projects, project, 'started')))
    const refused = await device.draft('make it red', [{ name: 'red.png', data: PNG }])
    const busy = await device.send(refused)
    expect([busy.status, await busy.json()]).toEqual([423, { error: 'The agent is still working on the last message.' }])
    writeFileSync(join(projects, project, 'go'), '')
    await settled(app, project, 'answered by faux-a')
    // The refusal retired its revision, so a replay that arrives once the agent is idle sends nothing.
    expect((await device.send(refused)).status).toBe(409)

    await app.call('projects.setLead', { project, model: { provider: 'faux', modelId: 'faux-b' } })
    expect((await device.send(await device.draft('and now?'))).status).toBe(200)
    await app.until((event) => event.type === 'chat' && event.project === project && (event.waiting as { retired?: unknown } | null)?.retired !== undefined, 30_000)
    const once = await device.draft('once more')
    const retired = await device.send(once)
    expect(retired.status).toBe(422)
    expect(((await retired.json()) as { error: string }).error).toContain('was retired')
    // That refusal retired its revision too, so a replay once the lead is chosen again sends nothing.
    await app.call('projects.setLead', { project, model: { provider: 'faux', modelId: 'faux-a' } })
    expect((await device.send(once)).status).toBe(409)
    expect(await device.asked()).toEqual(['make the project', 'please wait', 'and now?'])
    await app.quit()
  }, 60_000)

  test('a refused send deletes no file it found in the project', async () => {
    const { app, base, projects } = await start(forwarding)
    const project = await chat(app)
    const { token } = await pair(app, base)
    const device = phone(base, token, project)
    expect((await device.send(await device.draft('please wait'))).status).toBe(200)
    await eventually("the turn's command has started", () => existsSync(join(projects, project, 'started')))
    const refs = join(projects, project, 'refs')
    const found = (rev: number, name: string) => {
      mkdirSync(join(refs, `draft-${rev}`), { recursive: true })
      writeFileSync(join(refs, `draft-${rev}`, name), 'made by the person')
    }

    const text = await device.draft('make it red')
    found(text, 'keep.txt')
    expect((await device.send(text)).status).toBe(423)
    expect(existsSync(join(refs, `draft-${text}`, 'keep.txt'))).toBe(true)

    const photo = await device.draft('make it blue', [{ name: 'blue.png', data: PNG }])
    found(photo, 'beside.txt')
    expect((await device.send(photo)).status).toBe(423)
    expect(existsSync(join(refs, `draft-${photo}`, 'beside.txt'))).toBe(true)

    writeFileSync(join(projects, project, 'go'), '')
    await settled(app, project, 'answered by faux-a')
    await app.quit()
  }, 60_000)

  test('a file path that leaves the chat, by an encoded part, through a link, or into the app records, answers 404', async () => {
    const { app, base, dir, projects } = await start(forwarding)
    const project = await chat(app)
    const { token } = await pair(app, base)
    const call = as(base, token)
    const folder = join(projects, project)
    writeFileSync(join(projects, 'escape.stl'), 'outside the chat')
    writeFileSync(join(folder, '.m3d', 'hidden.stl'), 'the app records')
    writeFileSync(join(folder, 'part.stl'), 'solid part')
    writeFileSync(join(folder, 'my part.stl'), 'solid spaced')
    symlinkSync(join(folder, '.m3d', 'hidden.stl'), join(folder, 'records.stl'))

    // `folder.test.ts` holds the file rules. This checks how the route decodes a path and answers a refusal.
    expect(((await (await call(`/chats/${project}/files`)).json()) as ModelFile[]).map((f) => f.rel).sort()).toEqual(['my part.stl', 'part.stl'])
    expect(await (await call(`/chats/${project}/files/my%20part.stl`)).text()).toBe('solid spaced')
    // Each refusal names the decoded path, so a route that skipped decoding would answer with other words.
    const refusals: [string, string][] = [
      ['..%2Fescape.stl', '../escape.stl is not a model file in this chat'],
      // The URL parser folds an encoded `..` away before the route sees it, so the path names no route.
      ['%2E%2E/escape.stl', `no route GET /api/v1/chats/${project}/escape.stl`],
      ['records.stl', 'records.stl is not a model file in this chat'],
      ['.m3d%2Fhidden.stl', '.m3d/hidden.stl is not a model file in this chat'],
    ]
    for (const [rel, error] of refusals) {
      const answer = await call(`/chats/${project}/files/${rel}`)
      expect([rel, answer.status, await answer.json()]).toEqual([rel, 404, { error }])
    }
    expect((await call(`/chats/${project}/files/part.stl`)).status).toBe(200)

    // A chat folder that became a link reads nothing, listed or by name.
    renameSync(folder, join(dir, 'moved'))
    symlinkSync(join(dir, 'moved'), folder)
    for (const path of ['files', 'files/part.stl']) {
      const answer = await call(`/chats/${project}/${path}`)
      expect([path, answer.status, await answer.json()]).toEqual([path, 404, { error: `${project} is not a chat folder here` }])
    }
    await app.quit()
  }, 60_000)

  test('changes neither role when one of them is refused', async () => {
    const { app, base } = await start(forwarding)
    const project = await chat(app)
    const { token } = await pair(app, base)
    const call = as(base, token)

    const refused = await call(`/chats/${project}/roles`, { method: 'PUT', body: { lead: { provider: 'faux', modelId: 'faux-b' }, helper: { provider: 'faux', modelId: 'no-such' } } })
    expect(refused.status).toBe(500)
    const listed = ((await (await call('/chats')).json()) as MobileChat[]).find((row) => row.id === project)
    expect([listed?.lead, listed?.helper]).toEqual([{ provider: 'faux', modelId: 'faux-a' }, null])
    await app.quit()
  }, 60_000)

  test('marks a paired device connected only while its stream is open or it made a recent request', async () => {
    const { app, base } = await start(forwarding, { M3D_CONNECTED_WINDOW_MS: '150' })
    const { token, device } = await pair(app, base)
    const call = as(base, token)

    // Before any authenticated request or open stream, connected is omitted.
    expect(await devices(app)).toEqual([device])

    // An authenticated request marks it connected for the window, then clears.
    expect((await call('/computer')).status).toBe(200)
    expect(await devices(app)).toEqual([{ ...device, connected: true }])
    await Bun.sleep(220)
    expect(await devices(app)).toEqual([device])

    // An open event stream keeps it connected past the request window, and closing the stream clears it.
    const stream = eventStream(await call('/events'))
    await Bun.sleep(220)
    expect(await devices(app)).toEqual([{ ...device, connected: true }])
    await stream.close()
    await eventually(
      'the closed stream clears connected',
      async () => {
        const [shown] = await devices(app)
        return shown !== undefined && shown.connected === undefined
      },
      5_000,
    )
    expect(await devices(app)).toEqual([device])
    await app.quit()
  }, 60_000)
})
