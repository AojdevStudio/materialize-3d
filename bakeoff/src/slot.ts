/**
 * One attempt at one slot (rules section 1): a fresh project folder and app data, the app's real sidecar, the first
 * message, the caps, and up to two continuations. It ends with how the run ended. Scoring is `score.ts`'s.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { CONTINUE, firstMessage, LEAD, MAX_CONTINUATIONS, MODEL_CALL_CAP, PRINTER, type Prompt, THINKING, TOKEN_CAP, WALL_CAP_MS } from './frozen'
import { firstCrossing, modelCalls, readObserve } from './observe'
import type { Engine } from './seed'
import { type ChatState, Sidecar, type SliceReceipt } from './sidecar'

/** A fault of the harness's own setup. It stops the batch instead of using up a slot's reruns. */
export class StopBatch extends Error {}

export type Ended ='finished' | 'wall_cap' | 'call_cap' | 'token_cap' | 'agent_error'

export type Attempt =
  | {
      kind: 'run'
      ended: Ended
      error: string | null
      project: string
      projectDir: string
      firstMessageAt: number
      endedAt: number
      turns: number
      continuations: number
      receipts: SliceReceipt[]
    }
  | { kind: 'infrastructure'; cause: string }

export interface AttemptPaths {
  dir: string
  data: string
  projects: string
  observe: string
  hostLog: string
}

export const attemptPaths = (dir: string): AttemptPaths => ({
  dir,
  data: join(dir, 'app-data', 'store'),
  projects: join(dir, 'projects'),
  observe: join(dir, 'observe.jsonl'),
  hostLog: join(dir, 'host.jsonl'),
})

/** Provider failures that rules section 4 reruns: HTTP 5xx, 429, network loss, an expired login. */
const INFRA = /\b(5\d\d|429)\b|overloaded|rate.?limit|network|ECONN|ETIMEDOUT|EAI_AGAIN|socket|fetch failed|timed? ?out|connection|unavailable/i

export interface SlotEnv {
  anthropic: { key: string; baseUrl: string }
  bambuCli: string
  presetCache: string
  appVersion: string
  /** The pinned rust-blender-mcp folder the sidecar gets, or null when the batch runs no Blender slot. */
  blenderMcp: string | null
  /** Checks gate items 2 and 5 between turns, for the continuation rule. */
  delivered(projectDir: string, receipts: readonly SliceReceipt[]): Promise<boolean>
}

type TurnEnd = { kind: 'idle'; state: ChatState } | { kind: 'cap'; ended: Ended } | { kind: 'exited'; code: number }

export async function runAttempt(prompt: Prompt, engine: Engine, paths: AttemptPaths, env: SlotEnv, log: (line: string) => void): Promise<Attempt> {
  mkdirSync(paths.data, { recursive: true })
  mkdirSync(paths.projects, { recursive: true })
  const sidecar = new Sidecar({
    data: paths.data,
    projects: paths.projects,
    observe: paths.observe,
    hostLog: paths.hostLog,
    presetCache: env.presetCache,
    bambuCli: env.bambuCli,
    appVersion: env.appVersion,
    blenderMcp: env.blenderMcp,
  })
  try {
    await Promise.race([sidecar.ready(), Bun.sleep(60_000).then(() => Promise.reject(new Error('the sidecar was not ready in 60 s')))])
    await sidecar.call('auth.setKey', { provider: 'anthropic', key: env.anthropic.key, baseUrl: env.anthropic.baseUrl })
    // Rules section 1: the app's defaults. A store that opens with others is a fault of the harness, so the batch stops.
    const { settings } = await sidecar.call<{ settings: { model: { provider: string; modelId: string }; thinking: string; printer: { machine: string; process: string; filament: string; plate?: string | null } } }>('state.get', {})
    const { model, thinking, printer } = settings
    const same =
      model.provider === LEAD.provider &&
      model.modelId === LEAD.modelId &&
      thinking === THINKING &&
      printer.machine === PRINTER.machine &&
      printer.process === PRINTER.process &&
      printer.filament === PRINTER.filament &&
      // No plate set: the app leaves the key out.
      (printer.plate ?? null) === PRINTER.plate
    if (!same) throw new StopBatch(`the app's defaults are not the rules' settings: ${JSON.stringify(settings)}`)

    let latest: ChatState | undefined
    let project = ''
    const watchers = new Set<(state: ChatState) => void>()
    // A chat event carries only the entries new since the last one, so the harness keeps every entry it was shown.
    const shown = new Map<number, ChatState['entries'][number]>()
    // Chat reads can arrive out of order. An event older than one already taken is dropped.
    let newest = -1
    sidecar.onChat((s) => {
      if (project !== '' && s.project !== project) return
      if (s.seq < newest) return
      newest = s.seq
      for (const entry of s.entries) shown.set(entry.id, entry)
      latest = { ...s, entries: [...shown.values()].sort((a, b) => a.id - b.id) }
      for (const w of watchers) w(latest)
    })

    let firstMessageAt = 0
    /** When the last turn ended: the end of the run's wall time (rules section 1). */
    let lastTurnEndedAt = 0
    let turns = 0
    /** Sends one message and resolves when its turn ends, a cap is crossed, or the sidecar ends. */
    const turn = async (send: () => Promise<string>): Promise<TurnEnd> => {
      const before = Math.max(0, ...(latest?.entries.filter((e) => e.kind === 'user').map((e) => e.id) ?? []))
      const idle = Promise.withResolvers<TurnEnd>()
      // The turn ended when the chat is idle after an answer to this message. An answer with no text and no call is
      // hidden from the chat's entries, so the transcript the observer copied counts too.
      const answered = (sent: number) => modelCalls(readObserve(paths.observe)).some((c) => c.entryId > sent)
      const check = (s: ChatState) => {
        const sent = s.entries.find((e) => e.kind === 'user' && e.id > before)
        if (sent === undefined || s.running) return
        try {
          if (s.waiting !== null || s.entries.some((e) => e.kind === 'assistant' && e.id > sent.id) || answered(sent.id)) {
            lastTurnEndedAt = Date.now()
            idle.resolve({ kind: 'idle', state: s })
          }
        } catch (error) {
          idle.reject(error)
        }
      }
      project = await send()
      turns++
      watchers.add(check)
      if (latest !== undefined) check(latest)
      const capReached = Promise.withResolvers<TurnEnd>()
      const tick = setInterval(() => {
        if (latest !== undefined) check(latest)
        try {
          const cap = crossed(Date.now())
          if (cap !== null) capReached.resolve({ kind: 'cap', ended: cap })
        } catch (error) {
          capReached.reject(error)
        }
      }, 1000)
      const exited = sidecar.exited.then((code): TurnEnd => ({ kind: 'exited', code }))
      try {
        return await Promise.race([idle.promise, capReached.promise, exited])
      } finally {
        clearInterval(tick)
        watchers.delete(check)
      }
    }

    /** The cap the run crossed by `now`, if any (rules section 1). */
    const crossed = (now: number): Ended | null => {
      if (now - firstMessageAt > WALL_CAP_MS) return 'wall_cap'
      const calls = modelCalls(readObserve(paths.observe))
      if (calls.length > MODEL_CALL_CAP) return 'call_cap'
      if (firstCrossing(calls, TOKEN_CAP) !== undefined) return 'token_cap'
      return null
    }

    let continuations = 0
    let end = await turn(async () => {
      const { rev } = await sidecar.call<{ rev: number }>('drafts.set', { key: 'new', text: firstMessage(prompt), attachments: [] })
      // The wall time starts with the send of the first message.
      firstMessageAt = Date.now()
      // The start screen's send carries the engine the new chat builds with, as the window's does.
      const sent = await sidecar.call<{ project: { id: string; engine: Engine } }>('chat.send', { key: 'new', rev, pair: { lead: LEAD, helper: null }, engine })
      if (sent.project.engine !== engine) throw new StopBatch(`the chat builds with ${sent.project.engine}, not the slot's ${engine}`)
      log(`sent the first message to project ${sent.project.id} on ${engine}`)
      return sent.project.id
    })
    const projectDir = () => join(paths.projects, project)
    // Every return below awaits its result, so `finally` closes the sidecar only after the run is recorded.
    for (;;) {
      if (end.kind === 'exited') return { kind: 'infrastructure', cause: `the sidecar exited with ${end.code} during a turn` }
      if (sidecar.programMissing !== null) return { kind: 'infrastructure', cause: sidecar.programMissing }
      // A run past a cap fails on it, whatever its last turn did: the caps are read before a stop reason or a continuation,
      // from a transcript copied after the turn ended, so a model call the turn ended on is counted.
      await caughtUp(lastTurnEndedAt)
      if (end.kind === 'cap') {
        lastTurnEndedAt = Date.now()
        return await stop(end.ended)
      }
      const cap = crossed(lastTurnEndedAt)
      if (cap !== null) return await stop(cap)
      const { waiting } = end.state
      if (waiting !== null) {
        const detail = `${waiting.kind}: ${waiting.detail ?? waiting.fix ?? ''}`
        if (waiting.kind === 'login' || INFRA.test(detail)) return { kind: 'infrastructure', cause: `provider: ${detail}` }
        log(`the turn stopped: ${detail}`)
        return await finish('agent_error', detail)
      }
      if (await env.delivered(projectDir(), sidecar.receipts)) return await finish('finished', null)
      if (continuations === MAX_CONTINUATIONS) return await finish('finished', null)
      continuations++
      log(`continuation ${continuations}`)
      end = await turn(async () => {
        const { rev } = await sidecar.call<{ rev: number }>('drafts.set', { key: project, text: CONTINUE, attachments: [] })
        await sidecar.call('chat.send', { key: project, rev })
        return project
      })
    }

    async function stop(cap: Ended): Promise<Attempt> {
      log(`stopped: ${cap}`)
      await sidecar.call('chat.stop', { project }).catch(() => undefined)
      return finish(cap, null)
    }

    /** Resolves once the observer finished a read of the transcript that began after `moment`. */
    async function caughtUp(moment: number): Promise<void> {
      for (let i = 0; i < 80; i++) {
        if (readObserve(paths.observe).some((l) => l.t === 'read' && l.began > moment)) return
        await Bun.sleep(250)
      }
      throw new Error('the observer did not read the transcript within 20 s')
    }

    async function finish(ended: Ended, error: string | null): Promise<Attempt> {
      const endedAt = lastTurnEndedAt
      await caughtUp(Math.max(endedAt, Date.now() - 1))
      const transcript = readObserve(paths.observe).filter((l) => l.t === 'entry')
      writeFileSync(join(paths.dir, 'transcript.json'), JSON.stringify(transcript.map((l) => l.t === 'entry' && l.entry), null, 1))
      return { kind: 'run', ended, error, project, projectDir: projectDir(), firstMessageAt, endedAt, turns, continuations, receipts: [...sidecar.receipts] }
    }
  } catch (error) {
    if (error instanceof StopBatch) throw error
    return { kind: 'infrastructure', cause: `harness: ${error instanceof Error ? error.message : String(error)}` }
  } finally {
    await sidecar.close()
  }
}
