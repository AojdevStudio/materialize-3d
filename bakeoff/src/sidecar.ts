/**
 * The harness's end of the sidecar's pipe, where Rust sits in the app. It starts `sidecar/src/headless.ts`, calls the
 * window's methods, and answers the sidecar's requests: logins from memory, the update gate's pass at once, and each
 * slice through `bakeoff-slice`, the app's own slice code.
 */
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { join, normalize } from 'node:path'
import type { Subprocess } from 'bun'
import { arr, bool, compile, int, lit, nullable, obj, opt, str, union, unknown } from '@earendil-works/pi-schema'
import { REPO_DIR } from './frozen'

/** The only variables Rust gives the sidecar (sidecar/src/protocol.ts `KEPT_ENV`). */
const KEPT_ENV = ['PATH', 'HOME', 'USER', 'LANG', 'TMPDIR'] as const

/** The release build, or the binary `BAKEOFF_SLICER` names, as CI's debug build. */
export const SLICER = process.env.BAKEOFF_SLICER ?? join(REPO_DIR, 'src-tauri', 'target', 'release', 'bakeoff-slice')
const HEADLESS = join(REPO_DIR, 'sidecar', 'src', 'headless.ts')

const outbound = compile(
  union([
    obj({ kind: lit('reply'), id: int(), ok: bool(), value: opt(unknown()), error: opt(str()) }),
    obj({ kind: lit('request'), id: int(), method: str(), params: unknown() }),
    obj({ kind: lit('event'), event: obj({ type: str() }, { open: true }) }),
  ]),
)

/** What the harness reads of a `chat` event. */
const sliceParams = compile(obj({ operation: str(), project: str(), inputs: arr(str()), output: str(), printer: unknown() }))

const chatEvent = compile(
  obj(
    {
      type: lit('chat'),
      project: str(),
      running: bool(),
      seq: int(),
      waiting: nullable(obj({ kind: str(), detail: opt(str()), fix: opt(str()) }, { open: true })),
      entries: arr(obj({ id: int(), kind: str() }, { open: true })),
    },
    { open: true },
  ),
)
export type ChatState = { project: string; running: boolean; seq: number; waiting: { kind: string; detail?: string; fix?: string } | null; entries: { id: number; kind: string }[] }

export function sha256(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

/** One slice the agent asked for, as the harness answered it: the inputs' and output's sha256 at slice time. */
export interface SliceReceipt {
  operation: string
  startedAt: number
  endedAt: number
  inputs: string[]
  inputSha: Record<string, string | null>
  output: string
  ok: boolean
  outputSha: string | null
  error: string | null
  answer: unknown
}

export interface SidecarOptions {
  data: string
  projects: string
  observe: string
  /** The harness's own log of every request it answered, slices included. */
  hostLog: string
  presetCache: string
  bambuCli: string
  appVersion: string
  /** The folder of the pinned rust-blender-mcp server and bridge, as the app bundles them beside its sidecar. Null
   * leaves the Blender engine off. */
  blenderMcp: string | null
}

type Waiter = { resolve(value: unknown): void; reject(error: Error): void }

export class Sidecar {
  readonly #o: SidecarOptions
  readonly #process: Subprocess<'pipe', 'pipe', 'pipe'>
  readonly #calls = new Map<number, Waiter>()
  readonly #slices = new Map<string, Promise<unknown>>()
  readonly #keychain = new Map<string, string>()
  readonly receipts: SliceReceipt[] = []
  /** Set when a required program went missing during the run. */
  programMissing: string | null = null
  readonly #stop = new AbortController()
  #next = 1
  #ready = Promise.withResolvers<void>()
  #chatListeners = new Set<(state: ChatState) => void>()
  readonly exited: Promise<number>

  constructor(options: SidecarOptions) {
    this.#o = options
    const env: Record<string, string> = {}
    for (const name of KEPT_ENV) {
      const value = process.env[name]
      if (value !== undefined) env[name] = value
    }
    this.#process = Bun.spawn(
      [
        'bun', HEADLESS, '--observe', options.observe, '--data', options.data, '--projects', options.projects, '--app-version', options.appVersion,
        ...(options.blenderMcp === null ? [] : ['--blender-mcp', options.blenderMcp]),
      ],
      { cwd: join(REPO_DIR, 'sidecar'), env, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' },
    )
    this.exited = this.#process.exited
    void this.#read()
    void this.#drainStderr()
    void this.exited.then((code) => {
      const error = new Error(`the sidecar exited with ${code}`)
      this.#ready.reject(error)
      for (const waiter of this.#calls.values()) waiter.reject(error)
      this.#calls.clear()
    })
  }

  get pid(): number {
    return this.#process.pid
  }

  #log(line: object) {
    appendFileSync(this.#o.hostLog, `${JSON.stringify({ ...line, at: Date.now() })}\n`)
  }

  async #drainStderr() {
    const text = await new Response(this.#process.stderr).text()
    this.#log({ t: 'stderr', text: text.slice(-20_000) })
  }

  #write(message: object) {
    this.#process.stdin.write(`${JSON.stringify(message)}\n`)
    this.#process.stdin.flush()
  }

  async #read() {
    let buffered = ''
    for await (const chunk of this.#process.stdout.pipeThrough(new TextDecoderStream())) {
      buffered += chunk
      let end: number
      while ((end = buffered.indexOf('\n')) !== -1) {
        const line = buffered.slice(0, end)
        buffered = buffered.slice(end + 1)
        if (line.trim() !== '') this.#take(line)
      }
    }
  }

  #take(line: string) {
      const message: unknown = JSON.parse(line)
      if (!outbound.check(message)) throw new Error(`not a protocol message from the sidecar: ${line.slice(0, 200)}`)
      if (message.kind === 'reply') {
        const waiter = this.#calls.get(message.id)
        this.#calls.delete(message.id)
        if (message.ok) waiter?.resolve(message.value ?? null)
        else waiter?.reject(new Error(message.error ?? 'refused'))
      } else if (message.kind === 'request') {
        void this.#answer(message.id, message.method, message.params)
      } else {
        const { event } = message
        if (event.type === 'ready') this.#ready.resolve()
        if (event.type === 'chat' && chatEvent.check(event)) for (const listen of this.#chatListeners) listen(event)
      }
  }

  ready(): Promise<void> {
    return this.#ready.promise
  }

  call<T>(method: string, params: object): Promise<T> {
    const id = this.#next++
    const { promise, resolve, reject } = Promise.withResolvers<unknown>()
    this.#calls.set(id, { resolve, reject })
    this.#write({ kind: 'call', id, method, params })
    return promise as Promise<T>
  }

  onChat(listen: (state: ChatState) => void): () => void {
    this.#chatListeners.add(listen)
    return () => this.#chatListeners.delete(listen)
  }

  async #answer(id: number, method: string, params: unknown) {
    try {
      const value = await this.#handle(method, params as Record<string, unknown>)
      this.#write({ kind: 'answer', id, ok: true, value })
    } catch (error) {
      this.#write({ kind: 'answer', id, ok: false, error: error instanceof Error ? error.message : String(error) })
    }
  }

  async #handle(method: string, params: Record<string, unknown>): Promise<unknown> {
    switch (method) {
      case 'keychain.get':
        return { secret: this.#keychain.get(String(params.account)) ?? null }
      case 'keychain.set':
        this.#keychain.set(String(params.account), String(params.secret))
        return null
      case 'keychain.delete':
        this.#keychain.delete(String(params.account))
        return null
      case 'busy':
        return null
      case 'printer.check': {
        const answer = await runSlicer(this.#o.bambuCli, ['--check'], { cache: this.#o.presetCache, printer: params })
        if (!answer.ok) throw new Error(answer.error)
        return null
      }
      case 'slice': {
        // Rust runs each operation once: a repeated request waits for the first and gets its result.
        const operation = String(params.operation)
        let running = this.#slices.get(operation)
        if (running === undefined) {
          running = this.#slice(params)
          this.#slices.set(operation, running)
        }
        return running
      }
      default:
        throw new Error(`the harness answers no ${method}`)
    }
  }

  async #slice(raw: unknown): Promise<unknown> {
    if (!sliceParams.check(raw)) throw new Error('bad slice params')
    const params = raw
    const dir = join(this.#o.projects, params.project)
    const { inputs, output } = params
    const shaOf = (rel: string) => {
      const path = join(dir, rel)
      return existsSync(path) ? sha256(path) : null
    }
    const startedAt = Date.now()
    const before = inputs.map(shaOf)
    const answer = await runSlicer(this.#o.bambuCli, [], { dir, cache: this.#o.presetCache, inputs, output, printer: params.printer }, this.#stop.signal)
    // An input that changed while Bambu read it has no one hash at slice time, so it records none and fails delivery.
    const after = inputs.map(shaOf)
    const inputSha = Object.fromEntries(inputs.map((rel, i) => [normalize(rel), before[i] === after[i] ? (before[i] ?? null) : null]))
    // Rules section 4: a required program gone after the preflight is an infrastructure failure, not the engine's.
    if (!answer.ok && !existsSync(this.#o.bambuCli)) this.programMissing = `Bambu Studio is gone: ${this.#o.bambuCli}`
    const receipt: SliceReceipt = {
      operation: params.operation,
      startedAt,
      endedAt: Date.now(),
      inputs: inputs.map((rel) => normalize(rel)),
      inputSha,
      output: normalize(output),
      ok: answer.ok,
      outputSha: answer.ok ? shaOf(output) : null,
      error: answer.ok ? null : answer.error,
      answer,
    }
    this.receipts.push(receipt)
    this.#log({ t: 'slice', receipt })
    if (!answer.ok) throw new Error(answer.error)
    return answer.sliced
  }

  /** Ends the sidecar as Rust does to quit: stdin closes. A sidecar still running after `graceMs` is killed. */
  async close(graceMs = 20_000): Promise<number> {
    // A slice still running when the run ends is ended with it, Bambu Studio and all.
    this.#stop.abort()
    try {
      this.#process.stdin.end()
    } catch {
      // Already closed: the process ended on its own.
    }
    const timer = setTimeout(() => this.#process.kill('SIGKILL'), graceMs)
    const code = await this.exited
    clearTimeout(timer)
    return code
  }
}

export type SlicerAnswer = { ok: true; studio: string; sliced?: unknown } | { ok: false; studio: string | null; error: string }

/** How long one slice may run before it is ended, Bambu Studio and all. Longer than any slice the bake-off makes. */
export const SLICE_TIMEOUT_MS = 20 * 60_000

/**
 * One run of `bakeoff-slice`, with the validated Bambu Studio named by `BAMBU_STUDIO_CLI`. It runs in a process group of
 * its own, so a timeout or `stop` ends Bambu Studio with it.
 */
export async function runSlicer(bambuCli: string, flags: string[], request: object, stop?: AbortSignal): Promise<SlicerAnswer> {
  // Linux has setsid for the group. A Mac does not, so there only the slicer itself is ended.
  const grouped = process.platform === 'linux'
  const child = Bun.spawn([...(grouped ? ['setsid'] : []), SLICER, ...flags], {
    env: { ...pick(process.env, KEPT_ENV), BAMBU_STUDIO_CLI: bambuCli },
    stdin: new TextEncoder().encode(JSON.stringify(request)),
    stdout: 'pipe',
    stderr: 'pipe',
  })
  let ended: string | null = null
  const end = (why: string) => {
    ended = why
    try {
      process.kill(grouped ? -child.pid : child.pid, 'SIGKILL')
    } catch {
      // The group already ended.
    }
  }
  const timer = setTimeout(() => end(`the slice ran past ${SLICE_TIMEOUT_MS / 60_000} minutes`), SLICE_TIMEOUT_MS)
  const onStop = () => end('the run ended while the slice ran')
  stop?.addEventListener('abort', onStop)
  try {
    const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
    if (ended !== null) return { ok: false, studio: null, error: ended }
    if (code !== 0) return { ok: false, studio: null, error: `bakeoff-slice exited with ${code}: ${err.slice(-2000)}` }
    return JSON.parse(out) as SlicerAnswer
  } finally {
    clearTimeout(timer)
    stop?.removeEventListener('abort', onStop)
  }
}

function pick(env: NodeJS.ProcessEnv, names: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {}
  for (const name of names) {
    const value = env[name]
    if (value !== undefined) out[name] = value
  }
  return out
}
