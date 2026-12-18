import { FLAGS } from '../src/protocol'
import { ENTRY } from './bundle'

type Message = Record<string, unknown>

/**
 * Waits until `ready` holds, or fails after `ms` and names the step that never came. A test waits for the work, never
 * for a fixed time, so a slow machine makes it slower but not red. This cap catches a hang only.
 */
export async function eventually(what: string, ready: () => boolean, ms = 15_000): Promise<void> {
  const deadline = Date.now() + ms
  while (!ready()) {
    if (Date.now() > deadline) throw new Error(`timed out after ${ms / 1000} s waiting until ${what}`)
    await Bun.sleep(25)
  }
}

/**
 * The sidecar as Rust runs it: a child process spoken to over stdin and stdout, one JSON object per line. The test
 * plays Rust. Like Rust, it reads stdout all the time, since the sidecar stops when no one drains it. It answers the
 * sidecar's Keychain requests from `keychain`, which stands in for the macOS Keychain, and its update-gate requests,
 * recording each in `gate` and refusing the pass while `gate.installing` is set, as an installing update does. `hold`
 * may hold a request's answer, read when the request came, until it calls `answer`, as a slow Keychain does. `rust`
 * answers the other requests a test names, by method, as Rust's Bambu Studio does. One that throws refuses its request.
 */
export function spawnSidecar(
  dataDir: string,
  projectsDir: string,
  keychain = new Map<string, string>(),
  options: {
    script?: string
    env?: Record<string, string>
    version?: string
    hold?: (request: Message, answer: () => void) => void
    rust?: Record<string, (params: unknown) => unknown>
    /** Flags after the ones Rust passes, such as `--blender-mcp <folder>`. */
    args?: string[]
  } = {},
) {
  const entry = options.script === undefined ? ENTRY.main : ENTRY.scripted
  const child = Bun.spawn([entry, `--${FLAGS.appVersion}`, options.version ?? '9.9.9', `--${FLAGS.data}`, dataDir, `--${FLAGS.projects}`, projectsDir, ...(options.args ?? [])], {
    cwd: `${import.meta.dir}/..`,
    env: { ...process.env, ...options.env, ...(options.script === undefined ? {} : { M3D_SCRIPT: options.script }) },
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const send = (message: unknown) => child.stdin.write(`${JSON.stringify(message)}\n`)
  const gate = { installing: false, requests: [] as boolean[] }

  /** Reads the Keychain or the gate now, and returns how to send that answer, now or later. */
  function answer(request: Message): () => void {
    if (request.method === 'busy') {
      const { busy } = request.params as { busy: boolean }
      gate.requests.push(busy)
      return () =>
        send(
          busy && gate.installing
            ? { kind: 'answer', id: request.id, ok: false, error: 'An update is installing.' }
            : { kind: 'answer', id: request.id, ok: true, value: null },
        )
    }
    const own = options.rust?.[String(request.method)]
    if (own !== undefined) {
      try {
        const value = own(request.params)
        return () => send({ kind: 'answer', id: request.id, ok: true, value })
      } catch (error) {
        return () => send({ kind: 'answer', id: request.id, ok: false, error: error instanceof Error ? error.message : String(error) })
      }
    }
    const params = request.params as { account: string; secret?: string }
    const value =
      request.method === 'keychain.get'
        ? { secret: keychain.get(params.account) ?? null }
        : request.method === 'keychain.set'
          ? (keychain.set(params.account, params.secret ?? ''), null)
          : request.method === 'keychain.delete'
            ? (keychain.delete(params.account), null)
            : undefined
    return () =>
      send(
        value === undefined
          ? { kind: 'answer', id: request.id, ok: false, error: `no ${String(request.method)} here` }
          : { kind: 'answer', id: request.id, ok: true, value },
      )
  }

  // Every line the sidecar writes, but its requests, waits here until a test reads it. `undefined` marks the end.
  const inbox: (Message | undefined)[] = []
  let wake: (() => void) | undefined
  void (async () => {
    let buffered = ''
    for await (const chunk of child.stdout.pipeThrough(new TextDecoderStream())) {
      buffered += chunk
      for (let end = buffered.indexOf('\n'); end >= 0; end = buffered.indexOf('\n')) {
        const message = JSON.parse(buffered.slice(0, end)) as Message
        buffered = buffered.slice(end + 1)
        if (message.kind === 'request') {
          const reply = answer(message)
          if (options.hold === undefined) reply()
          else options.hold(message, reply)
        }
        else inbox.push(message)
      }
      wake?.()
    }
    inbox.push(undefined)
    wake?.()
  })()
  let errors = ''
  const stderrDone = (async () => {
    for await (const chunk of child.stderr.pipeThrough(new TextDecoderStream())) errors += chunk
  })()

  /** The next message, waiting for it when there is none yet. */
  async function take(): Promise<Message | undefined> {
    while (inbox.length === 0) await new Promise<void>((resolve) => (wake = resolve))
    const message = inbox.shift()
    if (message === undefined) inbox.unshift(undefined)
    return message
  }

  /** Messages a call read past while it waited for its reply, in order, for `next`. */
  const skipped: Message[] = []
  const next = async () => skipped.shift() ?? (await take())
  let calls = 0
  /** Calls one method and returns its value, or throws its error. */
  const call = async (method: string, params: unknown = {}) => {
    const id = ++calls
    send({ kind: 'call', id, method, params })
    for (;;) {
      const message = await take()
      if (message === undefined) throw new Error(`the sidecar ended before it answered ${method}`)
      if (message.kind !== 'reply' || message.id !== id) {
        skipped.push(message)
        continue
      }
      if (message.ok !== true) throw new Error(String(message.error))
      return message.value
    }
  }
  /**
   * Saves a screen's draft and sends it, as the window does: `key` is a project id, or `new` for the start screen.
   * Answers the project it went to and the draft revision it went out as.
   */
  const sendDraft = async (key: string, text: string, attachments: string[] = []) => {
    const { rev } = (await call('drafts.set', { key, text, attachments })) as { rev: number }
    const { project } = (await call('chat.send', { key, rev })) as { project: { id: string } }
    return { project: project.id, rev }
  }
  /** Reads events until one matches, or fails after `ms`. */
  const until = async (match: (event: Message) => boolean, ms = 15_000) => {
    const deadline = Date.now() + ms
    for (;;) {
      const message = await Promise.race([next(), Bun.sleep(Math.max(0, deadline - Date.now())).then(() => 'timeout' as const)])
      if (message === 'timeout') throw new Error('no matching event in time')
      if (message === undefined) throw new Error('the sidecar ended first')
      if (message.kind === 'event' && match(message.event as Message)) return message.event as Message
    }
  }
  const quit = async () => {
    child.stdin.end()
    return child.exited
  }
  /** Everything the sidecar logged, once it has exited. */
  const stderr = async () => {
    await child.exited
    await stderrDone
    return errors
  }
  return { child, next, send, call, sendDraft, until, quit, stderr, gate }
}
