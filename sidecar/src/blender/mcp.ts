/**
 * A client for one rust-blender-mcp server over stdio: MCP's JSON-RPC, one message per line. The server runs in a
 * process group of its own, so closing the client ends it and nothing it started outlives it.
 */
import { type ChildProcess, type ChildProcessWithoutNullStreams, spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { arr, bool, compile, int, lit, map, obj, oneOf, opt, str, union, unknown, type ValidationError } from '@earendil-works/pi-schema'
import { BLENDER_MCP_VERSION, SERVER_TOOLS, type ServerTool } from './pins'

const message = compile(
  obj(
    {
      id: opt(union([int(), str()])),
      method: opt(str()),
      result: opt(unknown()),
      error: opt(obj({ code: int(), message: str() }, { open: true })),
    },
    { open: true },
  ),
)

const initialized = compile(
  obj({ serverInfo: obj({ name: lit('rust-blender-mcp'), version: lit(BLENDER_MCP_VERSION) }, { open: true }), instructions: opt(str()) }, { open: true }),
)

const listed = compile(obj({ tools: arr(obj({ name: oneOf(SERVER_TOOLS), description: str(), inputSchema: map(unknown()) }, { open: true })) }, { open: true }))

const called = compile(
  obj(
    {
      content: arr(
        union([
          obj({ type: lit('text'), text: str() }, { open: true }),
          obj({ type: lit('image'), data: str(), mimeType: str() }, { open: true }),
          obj({ type: str() }, { open: true }),
        ]),
      ),
      isError: opt(bool()),
    },
    { open: true },
  ),
)

/** A tool the server offers, with the JSON Schema of its arguments. */
export interface ServerToolInfo {
  name: ServerTool
  description: string
  inputSchema: Record<string, unknown>
}

/** What a call gave back, in the content the model reads. */
export interface Called {
  content: ({ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string })[]
  isError: boolean
}

/** The server is gone: it exited, or its pipe closed. A call that was out has no result. */
export class ServerGone extends Error {}

const describe = (value: unknown, errors: ValidationError[]) =>
  `${JSON.stringify(value).slice(0, 300)} (${errors.map((e) => `${e.path} ${e.message}`.trim()).join('; ')})`

export class McpClient {
  readonly process: ChildProcessWithoutNullStreams
  /** Resolves when the server process has ended. */
  readonly exited: Promise<void>
  private next = 1
  private readonly pending = new Map<number, { resolve: (result: unknown) => void; reject: (error: Error) => void }>()
  private stderr = ''
  private gone: ServerGone | undefined

  private constructor(command: readonly string[], options: { cwd: string; env: Record<string, string> }) {
    const [program, ...args] = command
    if (program === undefined) throw new Error('no server command')
    // A process group of its own: the group is what `close` ends.
    this.process = spawn(program, args, { cwd: options.cwd, env: options.env, detached: true })
    this.exited = new Promise((resolve) => this.process.once('exit', () => resolve()))
    void this.exited.then(() => this.fail(new ServerGone(`rust-blender-mcp exited${this.stderr === '' ? '' : `: ${this.stderr.trim().slice(-2000)}`}`)))
    this.process.on('error', (error) => this.fail(new ServerGone(`rust-blender-mcp could not run: ${error.message}`)))
    this.process.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      this.stderr = (this.stderr + chunk).slice(-8000)
    })
    createInterface({ input: this.process.stdout }).on('line', (line) => this.receive(line))
  }

  /** Starts a server and opens an MCP session with it. Says what the server tells its client to know, if anything. */
  static async start(command: readonly string[], options: { cwd: string; env: Record<string, string> }): Promise<{ client: McpClient; instructions: string }> {
    const client = new McpClient(command, options)
    try {
      const result = await client.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'materialize-3d', version: '1' } })
      if (!initialized.check(result)) throw new Error(`not the pinned rust-blender-mcp ${BLENDER_MCP_VERSION}: ${describe(result, initialized.errors(result))}`)
      client.send({ jsonrpc: '2.0', method: 'notifications/initialized' })
      return { client, instructions: result.instructions ?? '' }
    } catch (error) {
      await client.close()
      throw error
    }
  }

  /** The server's tools, which must be the pinned server's, no more and no fewer. */
  async tools(): Promise<ServerToolInfo[]> {
    const result = await this.request('tools/list', {})
    if (!listed.check(result)) throw new Error(`tools/list gave ${describe(result, listed.errors(result))}`)
    const names = result.tools.map((tool) => tool.name)
    const missing = SERVER_TOOLS.filter((name) => !names.includes(name))
    if (missing.length > 0 || names.length !== SERVER_TOOLS.length) {
      throw new Error(`rust-blender-mcp lists ${names.join(', ')}, not the pinned ${SERVER_TOOLS.join(', ')}`)
    }
    return result.tools
  }

  async call(name: string, args: Record<string, unknown>): Promise<Called> {
    const result = await this.request('tools/call', { name, arguments: args })
    if (!called.check(result)) throw new Error(`${name} gave ${describe(result, called.errors(result))}`)
    const content = result.content.map((item) => {
      if (item.type === 'text' && 'text' in item) return { type: 'text' as const, text: item.text }
      if (item.type === 'image' && 'data' in item) return { type: 'image' as const, data: item.data, mimeType: item.mimeType }
      return { type: 'text' as const, text: `(${item.type} content left out)` }
    })
    return { content, isError: result.isError === true }
  }

  /** Whether the server is still running. */
  get alive() {
    return this.gone === undefined && this.process.exitCode === null && this.process.signalCode === null
  }

  /** Ends the server's process group and waits for the server to end. */
  async close() {
    endGroup(this.process)
    await this.exited
  }

  private request(method: string, params: unknown): Promise<unknown> {
    if (this.gone !== undefined) return Promise.reject(this.gone)
    const id = this.next++
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.send({ jsonrpc: '2.0', id, method, params })
    })
  }

  private send(value: unknown) {
    this.process.stdin.write(`${JSON.stringify(value)}\n`)
  }

  private receive(line: string) {
    if (line.trim() === '') return
    let value: unknown
    try {
      value = JSON.parse(line)
    } catch {
      return this.fail(new ServerGone(`rust-blender-mcp wrote a line that is not JSON: ${line.slice(0, 300)}`))
    }
    if (!message.check(value)) return this.fail(new ServerGone(`rust-blender-mcp sent ${describe(value, message.errors(value))}`))
    const { id, method } = value
    if (method !== undefined) {
      // A request from the server: a ping is answered, and this client offers nothing else.
      if (id !== undefined) this.send(method === 'ping' ? { jsonrpc: '2.0', id, result: {} } : { jsonrpc: '2.0', id, error: { code: -32601, message: `${method} is not offered` } })
      return
    }
    if (typeof id !== 'number') return
    const waiting = this.pending.get(id)
    if (waiting === undefined) return
    this.pending.delete(id)
    if (value.error !== undefined) waiting.reject(new Error(`rust-blender-mcp: ${value.error.message}`))
    else waiting.resolve(value.result)
  }

  private fail(error: ServerGone) {
    this.gone ??= error
    for (const waiting of this.pending.values()) waiting.reject(error)
    this.pending.clear()
    endGroup(this.process)
  }
}

/**
 * Ends the process group a child leads, and every process in it. A group already gone is fine. The group is one this
 * module made for the child, so it holds only what the child started.
 */
export function endGroup(child: ChildProcess, signal: NodeJS.Signals = 'SIGKILL') {
  if (child.pid === undefined) return
  try {
    process.kill(-child.pid, signal)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
  }
}
