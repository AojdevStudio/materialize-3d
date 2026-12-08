/**
 * A client for one rust-blender-mcp server over stdio: MCP's JSON-RPC, one message per line. The server runs in a
 * process group of its own, so closing the client ends it and nothing it started outlives it. A sidecar that dies
 * closes the server's input, and the server exits.
 */
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface } from 'node:readline'
import { arr, bool, compile, int, lit, map, obj, oneOf, opt, str, union, unknown, type ValidationError } from '@earendil-works/pi-schema'
import { type Owned, spawnWatchedPiped } from './owned'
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

/** How long the server may take to answer `initialize` and `tools/list`. A call has no bound: a render can run long. */
const HANDSHAKE_MS = 30_000

export class McpClient {
  readonly server: Owned<ChildProcessWithoutNullStreams>
  private next = 1
  private readonly pending = new Map<number, { resolve: (result: unknown) => void; reject: (error: Error) => void }>()
  private stderr = ''
  private gone: ServerGone | undefined

  private constructor(command: readonly string[], options: { cwd: string; env: Record<string, string> }) {
    this.server = spawnWatchedPiped(command, options)
    const child = this.server.child
    child.once('error', (error) => this.fail(new ServerGone(`rust-blender-mcp could not run: ${error.message}`)))
    void this.server.exited.then(() => this.fail(this.gone ?? new ServerGone(this.said('rust-blender-mcp exited'))))
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      this.stderr = (this.stderr + chunk).slice(-8000)
    })
    // A broken pipe either way leaves no way to get a result back.
    child.stdin.on('error', (error) => this.fail(new ServerGone(`rust-blender-mcp's input closed: ${error.message}`)))
    child.stdout.on('close', () => this.fail(new ServerGone(this.said('rust-blender-mcp closed its output'))))
    // readline passes a read error of its input on as its own.
    createInterface({ input: child.stdout })
      .on('line', (line) => this.receive(line))
      .on('error', (error) => this.fail(new ServerGone(`reading rust-blender-mcp failed: ${error.message}`)))
  }

  /**
   * Starts a server and opens an MCP session with it. Says what the server tells its client to know, if anything.
   * `own` gets the server the moment it starts, so its owner can end it during the handshake too.
   */
  static async start(
    command: readonly string[],
    options: { cwd: string; env: Record<string, string>; own?: (server: Owned) => void },
  ): Promise<{ client: McpClient; instructions: string }> {
    const client = new McpClient(command, options)
    options.own?.(client.server)
    try {
      const result = await client.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'materialize-3d', version: '1' } }, HANDSHAKE_MS)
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
    const result = await this.request('tools/list', {}, HANDSHAKE_MS)
    if (!listed.check(result)) throw new Error(`tools/list gave ${describe(result, listed.errors(result))}`)
    const names = result.tools.map((tool) => tool.name)
    const missing = SERVER_TOOLS.filter((name) => !names.includes(name))
    if (missing.length > 0 || names.length !== SERVER_TOOLS.length) {
      throw new Error(`rust-blender-mcp lists ${names.join(', ')}, not the pinned ${SERVER_TOOLS.join(', ')}`)
    }
    // Each input schema is the one the harness checks every call against, so one it cannot compile fails here.
    for (const tool of result.tools) compile(tool.inputSchema)
    return result.tools
  }

  /** Runs one tool. A `timeoutMs` bounds it, and a call that outlives it ends the server, as a hung one is never used again. */
  async call(name: string, args: Record<string, unknown>, timeoutMs?: number): Promise<Called> {
    const result = await this.request('tools/call', { name, arguments: args }, timeoutMs)
    if (!called.check(result)) throw new Error(`${name} gave ${describe(result, called.errors(result))}`)
    const content = result.content.map((item) => {
      if (item.type === 'text' && 'text' in item) return { type: 'text' as const, text: item.text }
      if (item.type === 'image' && 'data' in item) return { type: 'image' as const, data: item.data, mimeType: item.mimeType }
      return { type: 'text' as const, text: `(${item.type} content left out)` }
    })
    return { content, isError: result.isError === true }
  }

  /** Whether the server is still running and its pipes are open. */
  get alive() {
    return this.gone === undefined && this.server.running
  }

  /** Ends the server and waits until it has ended. */
  async close() {
    this.server.stop()
    await this.server.exited
  }

  private request(method: string, params: unknown, timeoutMs?: number): Promise<unknown> {
    if (this.gone !== undefined) return Promise.reject(this.gone)
    const id = this.next++
    return new Promise((resolve, reject) => {
      const timer = timeoutMs === undefined ? undefined : setTimeout(() => this.fail(new ServerGone(`rust-blender-mcp did not answer ${method} within ${timeoutMs / 1000} s`)), timeoutMs)
      this.pending.set(id, {
        resolve: (value) => (clearTimeout(timer), resolve(value)),
        reject: (error) => (clearTimeout(timer), reject(error)),
      })
      this.send({ jsonrpc: '2.0', id, method, params })
    })
  }

  private send(value: unknown) {
    if (this.gone === undefined) this.server.child.stdin.write(`${JSON.stringify(value)}\n`)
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

  /** What happened, with the end of what the server wrote to stderr, where it says why. */
  private said(what: string) {
    const stderr = this.stderr.trim()
    return stderr === '' ? what : `${what}: ${stderr.slice(-2000)}`
  }

  /** Every call out fails with `error`, and the server is ended: a client that lost its server is never used again. */
  private fail(error: ServerGone) {
    this.gone ??= error
    for (const waiting of this.pending.values()) waiting.reject(this.gone)
    this.pending.clear()
    this.server.stop()
  }
}
