/**
 * The Mac for the simulator pictures: the real sidecar with scripted models and two made-up designs, behind a TLS front
 * that stands where Tailscale Serve stands.
 *
 *   M3D_DEVICE=<udid> bun mac.ts <tailnet-host> <key.pem> <cert.pem> <listen-address>
 *
 * The tests steer it on http://127.0.0.1:47392: /new-code puts a pairing code in the simulator's Photos, /down and /up
 * cut the link and bring it back, /remove-lid deletes a model file, /drop-next-send takes the next reply but loses the
 * answer and goes down until /up, and /hold-next-settle answers the next question about a lost send 25 s late.
 */
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ChatView, MobilePairing } from '../../sidecar/src/protocol'
import { spawnSidecar } from '../../sidecar/test/sidecar'

const [host, key, cert, address] = process.argv.slice(2)
if (!host || !key || !cert || !address) throw new Error('usage: mac.ts <tailnet-host> <key.pem> <cert.pem> <listen-address>')
const PORT = 47391
const SIDECAR_PORT = 47393

const dir = mkdtempSync(join(tmpdir(), 'm3d-pictures-mac-'))
const bin = join(dir, 'bin')
mkdirSync(bin)
const serve = { TCP: { [PORT]: { HTTPS: true } }, Web: { [`${host}:${PORT}`]: { Handlers: { '/': { Proxy: `http://127.0.0.1:${SIDECAR_PORT}` } } } } }
writeFileSync(join(bin, 'tailscale'), `#!/bin/sh\n[ "$*" = "serve status --json" ] || exit 64\necho '${JSON.stringify(serve)}'\n`)
writeFileSync(join(bin, 'uv'), '#!/bin/sh\n[ "$1" = run ] && shift\nexec "$@"\n')
for (const tool of ['tailscale', 'uv']) chmodSync(join(bin, tool), 0o755)

const projects = join(dir, 'projects')
const mac = spawnSidecar(join(dir, 'state'), projects, new Map(), {
  script: 'models',
  env: { PATH: `${bin}:${process.env.PATH}`, M3D_MOBILE_PORT: String(SIDECAR_PORT) },
})
await mac.next()
await mac.call('settings.set', { model: { provider: 'faux', modelId: 'faux-a' } })

/** A round solid from its outline, radius and height in millimetres, as a binary STL. */
function lathe(outline: [number, number][]): Buffer {
  const SIDES = 72
  const at = ([radius, height]: [number, number], side: number) => {
    const turn = (side / SIDES) * 2 * Math.PI
    return [radius * Math.cos(turn), radius * Math.sin(turn), height]
  }
  const faces: number[][][] = []
  for (const [i, from] of outline.slice(0, -1).entries()) {
    const to = outline[i + 1]!
    for (let side = 0; side < SIDES; side++) {
      const [a, b, c, d] = [at(from, side), at(from, side + 1), at(to, side + 1), at(to, side)]
      faces.push([a, b, c], [a, c, d])
    }
  }
  const file = Buffer.alloc(84 + faces.length * 50)
  file.writeUInt32LE(faces.length, 80)
  for (const [i, face] of faces.entries()) for (const [j, n] of face.flat().entries()) file.writeFloatLE(n, 84 + i * 50 + 12 + j * 4)
  return file
}

async function design(words: string, files: Record<string, Buffer> = {}): Promise<string> {
  const { project } = await mac.sendDraft('new', words)
  for (;;) {
    const { running, entries } = (await mac.call('chat.open', { project })) as ChatView
    if (!running && entries.some((entry) => entry.kind === 'assistant')) break
    await Bun.sleep(200)
  }
  mkdirSync(join(projects, project), { recursive: true })
  for (const [name, bytes] of Object.entries(files)) writeFileSync(join(projects, project, name), bytes)
  return project
}
await design('Desk cable clip')
const cup = await design('Pencil cup', {
  'lid.stl': lathe([[0, 0], [41, 0], [41, 5], [8, 5], [8, 14], [0, 14]]),
  'cup.stl': lathe([[0, 0], [38, 0], [38, 100], [35, 100], [35, 3], [0, 3]]),
})

const run = (...command: string[]) => {
  const done = Bun.spawnSync(command, { stdout: 'pipe', stderr: 'pipe', timeout: 90_000 })
  if (done.exitCode !== 0) throw new Error(`${command.slice(0, 3).join(' ')} ended with ${done.exitCode}: ${done.stderr.toString().slice(0, 300)}`)
}
let codes = 0
async function newCode() {
  const pairing = (await mac.call('mobile.pair')) as MobilePairing
  if (pairing.kind !== 'ready') throw new Error(`pairing is ${pairing.kind}`)
  const picture = join(dir, `picture-${++codes}`)
  writeFileSync(`${picture}.svg`, pairing.svg)
  run('sips', '-s', 'format', 'png', '-Z', '1050', `${picture}.svg`, '--out', `${picture}.png`)
  run('xcrun', 'simctl', 'addmedia', process.env.M3D_DEVICE ?? 'no device', `${picture}.png`)
}

const streams = new Set<AbortController>()
let up = true
let dropNextSend = false
let holdNextSettle = false
const down = () => {
  up = false
  for (const stream of streams) stream.abort()
  streams.clear()
}

Bun.serve({
  hostname: address,
  port: PORT,
  tls: { key: Bun.file(key), cert: Bun.file(cert) },
  idleTimeout: 0,
  development: false,
  fetch: async (request) => {
    const { pathname, search } = new URL(request.url)
    if (!up) return new Response('The link is down.', { status: 502 })
    const upstream = new AbortController()
    const headers = new Headers(request.headers)
    headers.delete('host')
    const body = request.method === 'GET' ? undefined : await request.arrayBuffer()
    if (pathname.endsWith('/settle') && holdNextSettle) {
      holdNextSettle = false
      await Bun.sleep(25_000)
    }
    const answer = await fetch(`http://127.0.0.1:${SIDECAR_PORT}${pathname}${search}`, { method: request.method, headers, body, signal: upstream.signal })
    if (pathname.endsWith('/send') && dropNextSend) {
      dropNextSend = false
      down()
      return new Response('The link dropped before the answer.', { status: 502 })
    }
    if (pathname === '/api/v1/pair' && answer.ok) {
      const grant = (await answer.json()) as { computer: { name: string } }
      return Response.json({ ...grant, computer: { ...grant.computer, name: 'Studio Mac' } })
    }
    if (pathname === '/api/v1/events') {
      streams.add(upstream)
      request.signal.addEventListener('abort', () => {
        streams.delete(upstream)
        upstream.abort()
      })
    }
    return new Response(answer.body, { status: answer.status, headers: answer.headers })
  },
})

const steps: Record<string, () => unknown> = {
  '/new-code': newCode,
  '/down': down,
  '/up': () => (up = true),
  '/remove-lid': () => rmSync(join(projects, cup, 'lid.stl')),
  '/drop-next-send': () => (dropNextSend = true),
  '/hold-next-settle': () => (holdNextSettle = true),
}
Bun.serve({
  hostname: '127.0.0.1',
  port: 47392,
  idleTimeout: 0,
  development: false,
  fetch: async (request) => {
    const step = steps[new URL(request.url).pathname]
    if (!step) return new Response('no such step', { status: 404 })
    await step()
    return new Response('done')
  },
})
// The sidecar holds its port until it has ended, and the next device's Mac needs that port.
process.on('SIGTERM', () => void mac.quit().finally(() => process.exit(0)))
console.log('ready')
