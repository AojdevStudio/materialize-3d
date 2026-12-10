/** The observer's log from `sidecar/src/headless.ts`, parsed once here: tool calls with mesh hashes, and transcript entries. */
import { existsSync, readFileSync } from 'node:fs'
import { compile, int, lit, map, obj, opt, str, unknown, union, bool, num } from '@earendil-works/pi-schema'

const line = compile(
  union([
    obj({ t: lit('start'), callId: str(), operation: str(), name: str(), args: unknown(), meshes: map(str()), at: num() }),
    obj({ t: lit('end'), callId: str(), operation: str(), name: str(), isError: bool(), meshes: map(str()), at: num() }),
    obj({ t: lit('entry'), entry: obj({ id: int(), kind: str(), model: opt(unknown()) }, { open: true }), at: num() }),
    obj({ t: lit('read'), began: num(), at: num() }),
  ]),
)

export interface CallStart {
  t: 'start'
  callId: string
  operation: string
  name: string
  args: unknown
  meshes: Record<string, string>
  at: number
}
export interface CallEnd {
  t: 'end'
  callId: string
  operation: string
  name: string
  isError: boolean
  meshes: Record<string, string>
  at: number
}
export interface EntryLine {
  t: 'entry'
  entry: { id: number; kind: string; model?: unknown } & Record<string, unknown>
  at: number
}
/** One read of the transcript ended. Every entry committed before `began` is in the log. */
export interface ReadLine {
  t: 'read'
  began: number
  at: number
}
export type ObserveLine = CallStart | CallEnd | EntryLine | ReadLine

export function parseObserve(text: string): ObserveLine[] {
  const out: ObserveLine[] = []
  for (const raw of text.split('\n')) {
    if (raw.trim() === '') continue
    const parsed: unknown = JSON.parse(raw)
    if (!line.check(parsed)) throw new Error(`not an observer line: ${raw.slice(0, 200)}`)
    out.push(parsed as ObserveLine)
  }
  return out
}

export function readObserve(path: string): ObserveLine[] {
  if (!existsSync(path)) return []
  const text = readFileSync(path, 'utf8')
  // A read can overtake an append. The newline commits the record, even if the JSON before it looks complete.
  return parseObserve(text.slice(0, text.lastIndexOf('\n') + 1))
}

/** Usage as Pi reports it on an assistant message. Fields Pi left out are absent. */
export interface Usage {
  input?: number
  output?: number
  cacheRead?: number
  cacheWrite?: number
  cost?: { total?: number }
}

/** One model call: an assistant message in the transcript. */
export interface ModelCall {
  entryId: number
  usage: Usage
  stopReason: string | undefined
  errorMessage: string | undefined
}

export function modelCalls(lines: readonly ObserveLine[]): ModelCall[] {
  const seen = new Set<number>()
  const calls: ModelCall[] = []
  for (const l of lines) {
    if (l.t !== 'entry' || l.entry.kind !== 'pi.assistant' || seen.has(l.entry.id)) continue
    seen.add(l.entry.id)
    const message = (Array.isArray(l.entry.model) ? l.entry.model[0] : undefined) as
      | { usage?: Usage; stopReason?: string; errorMessage?: string }
      | undefined
    calls.push({ entryId: l.entry.id, usage: message?.usage ?? {}, stopReason: message?.stopReason, errorMessage: message?.errorMessage })
  }
  return calls
}

export const TOKEN_FIELDS = ['input', 'output', 'cacheRead', 'cacheWrite'] as const

/** Tokens summed as Pi reports them, and which of the four fields Pi reported at all. */
export function tokenTotals(calls: readonly ModelCall[]) {
  const sums = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
  const reported = new Set<string>()
  let cost = 0
  for (const { usage } of calls) {
    for (const field of TOKEN_FIELDS) {
      const value = usage[field]
      if (typeof value === 'number') {
        sums[field] += value
        reported.add(field)
      }
    }
    cost += usage.cost?.total ?? 0
  }
  return { ...sums, total: sums.input + sums.output + sums.cacheRead + sums.cacheWrite, fields: TOKEN_FIELDS.filter((f) => reported.has(f)), costUsd: cost }
}

/** The running token total after each model call, for the cap: the index of the first call that crosses `cap`. */
export function firstCrossing(calls: readonly ModelCall[], cap: number): number | undefined {
  let total = 0
  for (const [i, { usage }] of calls.entries()) {
    total += TOKEN_FIELDS.reduce((sum, field) => sum + (usage[field] ?? 0), 0)
    if (total > cap) return i
  }
  return undefined
}
