import { describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { createModels, InMemoryCredentialStore } from '@earendil-works/pi-ai'
import { AgentDoc, type ConversationId, createRegistry, defineDoc, type TaskId } from '@earendil-works/pi-durable'
import type { AppState, ChatEntry, ChatView, HandoffProgress, ModelChoice, Need, Project, Turn } from '../src/protocol'
import { CATALOG, type Catalog, DEFAULT_MODEL as OPUS } from '../src/offered'
import { Store } from '../src/store'
import { eventually, spawnSidecar } from './sidecar'

type App = ReturnType<typeof spawnSidecar>
type Where = ReturnType<typeof scratch>

const FAUX_A = { provider: 'faux', modelId: 'faux-a' }
const FAUX_B = { provider: 'faux', modelId: 'faux-b' }
const ASTRA = { provider: 'openai-codex', modelId: 'gpt-6-astra' }
const SOL_6_1 = { provider: 'openai-codex', modelId: 'gpt-6.1-sol' }
const SOL_6_3 = { provider: 'openai-codex', modelId: 'gpt-6.3-sol' }
const helper = CATALOG.families[CATALOG.helper]!
const newestHelper = { provider: helper.provider, modelId: helper.versions[0].modelId }
const CODEX_KEY = JSON.stringify({ type: 'api_key', key: 'codex-key' })
/** The scripted helper task that takes two steps, as `STEPS` in the scripted sidecar. Importing that file would run it. */
const STEPS = 'Take two steps.'

/** A scratch store, project root, and a `uv` that runs what follows `uv run`, so tests need neither uv nor Python. */
function scratch() {
  const dir = mkdtempSync(join(tmpdir(), 'm3d-pair-'))
  const bin = join(dir, 'bin')
  mkdirSync(bin)
  writeFileSync(join(bin, 'uv'), '#!/bin/sh\n[ "$1" = run ] && shift\nexec "$@"\n')
  chmodSync(join(bin, 'uv'), 0o755)
  return { data: join(dir, 'state'), projects: join(dir, 'projects'), env: { PATH: `${bin}:${process.env.PATH}` }, keychain: new Map<string, string>() }
}

async function start(where: Where, script: string, env: Record<string, string> = {}): Promise<App> {
  const app = spawnSidecar(where.data, where.projects, where.keychain, { script, env: { ...where.env, ...env } })
  await app.next()
  return app
}

const view = async (app: App, project: string) => (await app.call('chat.open', { project })) as ChatView
const answers = (entries: ChatEntry[]) => entries.flatMap((entry) => (entry.kind === 'assistant' && entry.text !== '' ? [entry] : []))
const projectIn = async (app: App, id: string) => ((await app.call('state.get')) as AppState).projects.find((p) => p.id === id)

/** Waits until the chat holds this answer, already committed or in a later change. */
async function answered(app: App, project: string, text: string): Promise<void> {
  const has = (entries: ChatEntry[]) => answers(entries).some((entry) => entry.text === text)
  if (has((await view(app, project)).entries)) return
  await app.until((event) => event.type === 'chat' && event.project === project && has(event.entries as ChatEntry[]), 30_000)
}

/** A project made on the start screen with `lead`, then given `helper`, ready for its first real message. */
async function project(app: App, lead: ModelChoice, helper: ModelChoice | null): Promise<string> {
  await app.call('settings.set', { model: lead })
  const { project } = await app.sendDraft('new', 'make the project')
  await answered(app, project, 'made')
  await app.call('projects.setHelper', { project, model: helper })
  return project
}

/** Opens the store the sidecar left, once it has quit, to read what only the store holds. */
const openStore = (where: Where, catalog?: Catalog) =>
  Store.open({
    dataDir: where.data,
    projectsDir: where.projects,
    models: createModels({ credentials: new InMemoryCredentialStore() }),
    registry: createRegistry(),
    env: () => {
      throw new Error('no conversation runs here')
    },
    ...(catalog === undefined ? {} : { catalog }),
  })

describe('a new chat', () => {
  test('starts with Opus and Astra when ChatGPT is signed in, and with Opus alone when it is not', async () => {
    const where = scratch()
    const app = await start(where, 'models')
    const { project: alone } = await app.sendDraft('new', 'a clip')
    await app.call('auth.setKey', { provider: 'openai-codex', key: 'codex-key' })
    const { project: paired } = await app.sendDraft('new', 'a knob')
    expect(await projectIn(app, alone)).toMatchObject({ model: OPUS, helper: null })
    expect(await projectIn(app, paired)).toMatchObject({ model: OPUS, helper: newestHelper })
    await app.quit()
  })

  test('takes the helper picked on the start screen, none included, and the saved default as it is at the send for no pick', async () => {
    const where = scratch()
    const app = await start(where, 'models')
    await app.call('auth.setKey', { provider: 'openai-codex', key: 'codex-key' })
    const startWith = async (text: string, roles: { helper?: ModelChoice | null }) => {
      const { rev } = (await app.call('drafts.set', { key: 'new', text, attachments: [] })) as { rev: number }
      return ((await app.call('chat.send', { key: 'new', rev, pair: roles })) as { project: Project }).project.id
    }
    expect(await projectIn(app, await startWith('a clip', { helper: FAUX_B }))).toMatchObject({ model: OPUS, helper: FAUX_B })
    expect(await projectIn(app, await startWith('a knob', { helper: null }))).toMatchObject({ model: OPUS, helper: null })
    expect(await projectIn(app, await startWith('a cap', {}))).toMatchObject({ model: OPUS, helper: newestHelper })
    // The window showed Astra, then the Astra setting went off before the send arrived. With no pick, the saved setting
    // decides, and the chat starts with no helper. Astra picked there still runs.
    await app.call('settings.set', { astra: false })
    const lid = await startWith('a lid', {})
    expect(await projectIn(app, lid)).toMatchObject({ model: OPUS, helper: null })
    expect((await view(app, lid)).turn).toMatchObject({ model: OPUS, helper: null })
    const box = await startWith('a box', { helper: ASTRA })
    expect(await projectIn(app, box)).toMatchObject({ model: OPUS, helper: ASTRA })
    expect((await view(app, box)).turn).toMatchObject({ model: OPUS, helper: ASTRA })
    await expect(startWith('a hook', { helper: { provider: 'faux', modelId: 'faux-z' } })).rejects.toThrow('faux has no model faux-z')
    await app.quit()
  }, 30_000)

  test('sent again after its message went out, as after a lost answer, leaves a helper picked in the project since', async () => {
    const where = scratch()
    const app = await start(where, 'models')
    await app.call('settings.set', { model: FAUX_A })
    const { rev } = (await app.call('drafts.set', { key: 'new', text: 'a clip', attachments: [] })) as { rev: number }
    const { project } = (await app.call('chat.send', { key: 'new', rev, pair: { lead: FAUX_A, helper: FAUX_B } })) as { project: Project }
    await answered(app, project.id, 'answered by faux-a')
    await app.call('projects.setHelper', { project: project.id, model: null })
    const replay = (await app.call('chat.send', { key: 'new', rev, pair: { lead: FAUX_A, helper: FAUX_B } })) as { project: Project }
    expect(replay.project).toMatchObject({ id: project.id, helper: null })
    expect(await projectIn(app, project.id)).toMatchObject({ helper: null })
    await app.quit()
  }, 60_000)

  test('runs a chat send on the pair the window showed at Send, and leaves the saved roles to the pickers', async () => {
    const where = scratch()
    const app = await start(where, 'models')
    const id = await project(app, FAUX_A, FAUX_B)
    const { rev } = (await app.call('drafts.set', { key: id, text: 'which model?', attachments: [] })) as { rev: number }
    await app.call('chat.send', { key: id, rev, pair: { lead: FAUX_B, helper: null } })
    await answered(app, id, 'answered by faux-b')
    expect((await view(app, id)).turn).toMatchObject({ model: FAUX_B, helper: null })
    expect(await projectIn(app, id)).toMatchObject({ model: FAUX_A, helper: FAUX_B })
    await app.quit()
  }, 60_000)

  test('sent again with a new helper, lets go of a retirement its chat recorded for the old one', async () => {
    const where = scratch()
    const store = await openStore(where)
    await store.setSettings({ model: FAUX_A })
    const rev = await store.setDraft('new', { text: 'a clip', attachments: [] })
    const { project } = await store.startProject(rev, undefined, FAUX_B, 'manifold')
    await store.harness.commit((tx) => store.retire(tx, project.id, 'helper', FAUX_B), BACKGROUND_CONTEXT)
    const sent = await store.harness.commit((tx) => store.send(tx, project.id, project.id, rev, { lead: FAUX_A, helper: null }, 'manifold', { astra: null, first: false }), BACKGROUND_CONTEXT)
    expect(sent).toMatchObject({ lead: FAUX_A, helper: null })
    expect(await store.retiredFor(project.id)).toEqual([])
    expect((await store.project(project.id)).helper).toBeNull()
    await store.close()
  })

  test('sent again after its first try failed, takes the helper picked on the start screen since, and says so to paired devices', async () => {
    const where = scratch()
    const app = await start(where, 'helper')
    await app.call('settings.set', { model: FAUX_A })
    const { rev } = (await app.call('drafts.set', { key: 'new', text: 'make the project', attachments: [] })) as { rev: number }
    // The first try makes the project, then an installing update refuses its message.
    app.gate.installing = true
    await expect(app.call('chat.send', { key: 'new', rev, pair: { lead: FAUX_A, helper: FAUX_B } })).rejects.toThrow('An update is installing.')
    app.gate.installing = false
    const { project } = (await app.call('chat.send', { key: 'new', rev, pair: { lead: FAUX_A, helper: null } })) as { project: Project }
    expect(project).toMatchObject({ helper: null })
    // A phone with the project open updates its pickers only from project events.
    await app.until((event) => event.type === 'project' && (event.project as Project).id === project.id && (event.project as Project).helper === null)
    expect(await projectIn(app, project.id)).toMatchObject({ helper: null })
    expect((await view(app, project.id)).turn).toMatchObject({ model: FAUX_A, helper: null })
    await app.quit()
  }, 60_000)

  test('sent again after its first try never went out, takes the defaults saved since for the roles it leaves out', async () => {
    const where = scratch()
    const app = await start(where, 'models')
    await app.call('auth.setKey', { provider: 'openai-codex', key: 'codex-key' })
    await app.call('settings.set', { model: OPUS })
    const { rev } = (await app.call('drafts.set', { key: 'new', text: 'a clip', attachments: [] })) as { rev: number }
    // The first try makes the project, then an installing update refuses its message.
    app.gate.installing = true
    await expect(app.call('chat.send', { key: 'new', rev, pair: {} })).rejects.toThrow('An update is installing.')
    app.gate.installing = false
    await app.call('settings.set', { model: FAUX_A, astra: false })
    const { project } = (await app.call('chat.send', { key: 'new', rev, pair: {} })) as { project: Project }
    expect(project).toMatchObject({ model: FAUX_A, helper: null })
    await answered(app, project.id, 'answered by faux-a')
    expect((await view(app, project.id)).turn).toMatchObject({ model: FAUX_A, helper: null })
    await app.quit()
  }, 60_000)

  test('sent again, takes the Astra setting as saved when it accepts the turn, not when it started', async () => {
    const where = scratch()
    let holdPass = false
    let release: () => void = () => {}
    const held = Promise.withResolvers<void>()
    // The pass a send asks for just before its commit waits while the test saves new defaults.
    const app = spawnSidecar(where.data, where.projects, where.keychain, {
      script: 'models',
      env: where.env,
      hold: (request, answer) => {
        if (holdPass && request.method === 'busy' && (request.params as { busy: boolean }).busy) {
          holdPass = false
          release = answer
          held.resolve()
          return
        }
        answer()
      },
    })
    await app.next()
    await app.call('auth.setKey', { provider: 'openai-codex', key: 'codex-key' })
    await app.call('settings.set', { model: OPUS })
    const { rev } = (await app.call('drafts.set', { key: 'new', text: 'a clip', attachments: [] })) as { rev: number }
    app.gate.installing = true
    await expect(app.call('chat.send', { key: 'new', rev, pair: {} })).rejects.toThrow('An update is installing.')
    app.gate.installing = false
    holdPass = true
    const retry = app.call('chat.send', { key: 'new', rev, pair: {} }) as Promise<{ project: Project }>
    await held.promise
    // The lead and the Astra switch change while the retry waits for its pass, after it found the Astra it could run.
    app.send({ kind: 'call', id: 900_001, method: 'settings.set', params: { model: FAUX_A, astra: false } })
    await Bun.sleep(500)
    release()
    const { project } = await retry
    expect(project).toMatchObject({ model: FAUX_A, helper: null })
    await answered(app, project.id, 'answered by faux-a')
    expect((await view(app, project.id)).turn).toMatchObject({ model: FAUX_A, helper: null })
    await app.quit()
  }, 30_000)

  test('counts each save of its roles, and the read, the event, and the reply that carry them carry the count', async () => {
    const where = scratch()
    const app = await start(where, 'models')
    const { rev } = (await app.call('drafts.set', { key: 'new', text: 'a clip', attachments: [] })) as { rev: number }
    const { project } = (await app.call('chat.send', { key: 'new', rev, pair: { lead: FAUX_A, helper: null } })) as { project: Project }
    expect(project.roles).toBe(1)
    await app.call('projects.setHelper', { project: project.id, model: FAUX_B })
    const heard = await app.until((event) => event.type === 'project' && (event.project as Project).roles === 2)
    expect(heard.project).toMatchObject({ helper: FAUX_B, roles: 2 })
    // A chat send runs its own pair and leaves the saved roles, and their count, alone.
    const { rev: next } = (await app.call('drafts.set', { key: project.id, text: 'a knob', attachments: [] })) as { rev: number }
    const sent = (await app.call('chat.send', { key: project.id, rev: next, pair: { lead: FAUX_A, helper: null } })) as { project: Project }
    expect(sent.project).toMatchObject({ helper: FAUX_B, roles: 2 })
    expect(await projectIn(app, project.id)).toMatchObject({ helper: FAUX_B, roles: 2 })
    await app.quit()
  }, 60_000)
})

// A send carries only the roles picked in the window whose save it had not heard back from, and runs every other role
// as the sidecar saved it when it takes the send. Saved roles a phone changed, or that a lost event or answer kept from
// the window, count even across a restart.
describe('a chat send runs its pending picks and the saved roles', () => {
  const rows = [false, true].flatMap((picked) =>
    [false, true].flatMap((changed) => [false, true].map((restart) => ({ picked, changed, restart }))),
  )
  test.each(rows)('picked $picked, saved roles changed elsewhere $changed, restart between $restart', async ({ picked, changed, restart }) => {
    const where = scratch()
    let app = await start(where, 'models')
    const id = await project(app, FAUX_A, FAUX_A)
    await answered(app, id, 'made')
    // A phone saves no helper, and the window never hears of it.
    if (changed) await app.call('projects.setHelper', { project: id, model: null })
    if (restart) {
      await app.quit()
      app = await start(where, 'models')
    }
    const { rev } = (await app.call('drafts.set', { key: id, text: 'which model?', attachments: [] })) as { rev: number }
    await app.call('chat.send', { key: id, rev, pair: picked ? { helper: FAUX_B } : {} })
    await answered(app, id, 'answered by faux-a')
    expect((await view(app, id)).turn).toMatchObject({ model: FAUX_A, helper: picked ? FAUX_B : changed ? null : FAUX_A })
    await app.quit()
  }, 60_000)
})

describe('a pair', () => {
  test('naming a model pi-ai cannot run is refused by the pickers and by a chat send, and leaves the saved roles and their count', async () => {
    const where = scratch()
    const app = await start(where, 'models')
    const id = await project(app, FAUX_A, FAUX_B)
    const before = await projectIn(app, id)
    const missing = { provider: 'faux', modelId: 'faux-z' }
    await expect(app.call('projects.setHelper', { project: id, model: missing })).rejects.toThrow('faux has no model faux-z')
    const { rev } = (await app.call('drafts.set', { key: id, text: 'which model?', attachments: [] })) as { rev: number }
    await expect(app.call('chat.send', { key: id, rev, pair: { helper: missing } })).rejects.toThrow('faux has no model faux-z')
    expect(await projectIn(app, id)).toEqual(before)
    await app.quit()
  }, 60_000)

  test('with no helper, the lead works alone and is not offered the helper tool', async () => {
    const where = scratch()
    const app = await start(where, 'models')
    const id = await project(app, FAUX_A, null)
    await app.sendDraft(id, 'which model?')
    await answered(app, id, 'answered by faux-a')
    expect(await app.call('agent.tools', { project: id })).toEqual(['read', 'write', 'edit', 'run', 'slice'])
    expect((await view(app, id)).turn).toMatchObject({ model: FAUX_A, helper: null, tools: ['read', 'write', 'edit', 'run', 'slice'] })
    await app.quit()
  }, 60_000)

  // `answered` waits for each answer and has its own cap. A sidecar start, two turns, the helper's turn, and its tool
  // process took over 5 s together beside CPU burners, so the test's limit only caps a hang.
  test('can hold the same model in both roles: the helper runs, and its answer reaches the lead', async () => {
    const where = scratch()
    const app = await start(where, 'helper')
    const id = await project(app, FAUX_A, FAUX_A)
    await app.sendDraft(id, 'go')
    await answered(app, id, 'parent saw: faux-a drew it')
    expect(readFileSync(join(where.projects, id, 'helper.txt'), 'utf8')).toBe('faux-a\n')
    expect((await view(app, id)).turn).toMatchObject({ model: FAUX_A, helper: FAUX_A })
    await app.quit()
  }, 60_000)

  test("runs the chat's own helper whatever the Settings Astra switch says, which picks only a new chat's default", async () => {
    const where = scratch()
    const app = await start(where, 'models')
    const id = await project(app, FAUX_A, FAUX_B)
    await app.call('settings.set', { astra: false })
    await app.sendDraft(id, 'which model?')
    await answered(app, id, 'answered by faux-a')
    expect((await view(app, id)).turn).toMatchObject({ model: FAUX_A, helper: FAUX_B })
    expect(await app.call('agent.tools', { project: id })).toContain('helper')
    await app.quit()
  }, 60_000)

  test('a start-screen send with the Astra switch off reads no ChatGPT login, so a slow Keychain never holds it', async () => {
    const where = scratch()
    // The ChatGPT login read never answers, as a Keychain that waits on the person.
    const app = spawnSidecar(where.data, where.projects, where.keychain, {
      script: 'models',
      env: where.env,
      hold: (request, answer) => {
        if (request.method === 'keychain.get' && (request.params as { account: string }).account === 'openai-codex') return
        answer()
      },
    })
    await app.next()
    await app.call('settings.set', { model: FAUX_A, astra: false })
    const sent = app.sendDraft('new', 'which model?')
    const result = await Promise.race([sent.then(() => 'sent'), Bun.sleep(10_000).then(() => 'held')])
    expect(result).toBe('sent')
    const { project: id } = await sent
    await answered(app, id, 'answered by faux-a')
    expect(await projectIn(app, id)).toMatchObject({ model: FAUX_A, helper: null })
    app.child.kill('SIGKILL')
  }, 30_000)

  test('is frozen for its turn: an edit and a crash before the helper runs leave the turn on its pair, and the next message takes the edit', async () => {
    const where = scratch()
    const first = await start(where, 'wait-then-helper')
    const id = await project(first, FAUX_A, FAUX_B)
    await first.sendDraft(id, 'go')
    await eventually("the turn's command has started", () => existsSync(join(where.projects, id, 'started')))
    await first.call('projects.setLead', { project: id, model: FAUX_B })
    await first.call('projects.setHelper', { project: id, model: FAUX_A })
    first.child.kill('SIGKILL')
    await first.child.exited

    writeFileSync(join(where.projects, id, 'go'), '')
    const second = await start(where, 'wait-then-helper')
    await answered(second, id, 'parent saw: faux-b drew it')
    expect((await view(second, id)).turn).toMatchObject({ model: FAUX_A, helper: FAUX_B })

    await second.sendDraft(id, 'go again')
    await answered(second, id, 'parent saw: faux-a drew it')
    const after = await view(second, id)
    expect(after.turn).toMatchObject({ model: FAUX_B, helper: FAUX_A })
    expect(answers(after.entries).at(-1)?.model).toEqual(FAUX_B)
    await second.quit()
  }, 120_000)
})

describe('the helper call', () => {
  test('gives the helper only the file tools and run, so it cannot hand the task on', async () => {
    const where = scratch()
    const app = await start(where, 'helper')
    const id = await project(app, FAUX_A, FAUX_B)
    await app.sendDraft(id, 'ask: Hand this on.')
    await app.until((event) => event.type === 'chat' && answers(event.entries as ChatEntry[]).some((entry) => entry.text.startsWith('parent saw: child saw:')), 30_000)
    const call = (await view(app, id)).entries.find((entry) => entry.kind === 'tool' && entry.name === 'helper')
    expect(call).toMatchObject({ failed: false, handoff: { helper: FAUX_B } })
    await app.quit()

    const store = await openStore(where)
    const child = call?.kind === 'tool' ? call.handoff?.conversation : undefined
    expect((await store.harness.snapshot(AgentDoc, child as ConversationId, BACKGROUND_CONTEXT))?.tools).toEqual(['read', 'write', 'edit', 'run'])
    await store.close()
  }, 60_000)

  test("that fails gives the lead the failure, and its handoff names the task that owns the helper's conversation", async () => {
    const where = scratch()
    const app = await start(where, 'helper')
    const id = await project(app, FAUX_A, FAUX_B)
    await app.sendDraft(id, 'ask: Fail.')
    await app.until((event) => event.type === 'chat' && answers(event.entries as ChatEntry[]).some((entry) => entry.text.startsWith('parent saw: Helper faux-b failed')), 30_000)
    const call = (await view(app, id)).entries.find((entry) => entry.kind === 'tool' && entry.name === 'helper')
    expect(call).toMatchObject({ failed: true, text: 'Helper faux-b failed (model_error: 400 invalid_request_error: the helper could not do this task).' })
    await app.quit()

    const handoff = call?.kind === 'tool' ? call.handoff : undefined
    const store = await openStore(where)
    const owned = await store.harness.commit((tx) => tx.scanConversations({ ownerTaskId: Number(handoff?.task) as TaskId }, 5), BACKGROUND_CONTEXT)
    expect(owned.items.map((conversation) => conversation.id)).toEqual([handoff?.conversation as ConversationId])
    await store.close()
  }, 60_000)
})

describe('a helper call that runs', () => {
  test('shows in the chat with its task, conversation, and helper, grows with each helper step, comes back on a reopen, and goes once it ends', async () => {
    const where = scratch()
    const app = await start(where, 'helper')
    const id = await project(app, FAUX_A, FAUX_B)
    const sentMs = Date.now()
    await app.sendDraft(id, `ask: ${STEPS}`)
    const at = async (steps: number) => {
      const event = await app.until((e) => e.type === 'chat' && e.project === id && (e.handoffs as HandoffProgress[])[0]?.steps === steps, 30_000)
      // The event matched only with a first handoff.
      const [progress] = event.handoffs as [HandoffProgress]
      return progress
    }
    const step = (script: string) => ({ name: 'run', args: { args: ['run', 'sh', '-c', script] } })

    const first = await at(1)
    expect(first).toMatchObject({ handoff: { helper: FAUX_B }, last: step('touch first; while [ ! -f next ]; do sleep 0.05; done') })
    expect(first.handoff.startedMs).toBeGreaterThanOrEqual(sentMs)
    writeFileSync(join(where.projects, id, 'next'), '')
    const second = await at(2)
    expect(second).toEqual({ ...first, steps: 2, last: step('touch second; while [ ! -f go ]; do sleep 0.05; done') })
    expect((await view(app, id)).handoffs).toEqual([second])

    writeFileSync(join(where.projects, id, 'go'), '')
    await answered(app, id, 'parent saw: waited')
    const ended = await view(app, id)
    expect(ended.handoffs).toEqual([])
    expect(ended.entries.find((entry) => entry.kind === 'tool' && entry.name === 'helper')).toMatchObject({ callId: first.callId, handoff: first.handoff })
    await app.quit()

    const store = await openStore(where)
    const owned = await store.harness.commit((tx) => tx.scanConversations({ ownerTaskId: Number(first.handoff.task) as TaskId }, 5), BACKGROUND_CONTEXT)
    expect(owned.items.map((conversation) => conversation.id)).toEqual([first.handoff.conversation as ConversationId])
    await store.close()
  }, 60_000)
  test("keeps a helper's steps coming when a read another helper woke before it began ends after it began", async () => {
    const where = scratch()
    const gate = mkdtempSync(join(tmpdir(), 'm3d-gate-'))
    const app = await start(where, 'two-helpers', { M3D_READ_GATE: gate })
    const id = await project(app, FAUX_A, FAUX_B)
    const folder = join(where.projects, id)
    const exists = (path: string, ms = 30_000) => eventually(`${path} appears`, () => existsSync(path), ms)
    const at = (file: string) => join(gate, file)
    const shows = (match: (handoffs: HandoffProgress[]) => boolean, ms?: number) =>
      app.until((e) => e.type === 'chat' && e.project === id && match(e.handoffs as HandoffProgress[]), ms)
    // Both helper calls wait as they start. The first one to read its turn goes on alone.
    writeFileSync(at('hold-turn'), '')
    await app.sendDraft(id, 'two at once')
    await exists(at('held-turn-2'))
    unlinkSync(at('hold-turn'))
    writeFileSync(at('release-turn-1'), '')
    const [first] = (await shows((handoffs) => handoffs[0]?.steps === 1)).handoffs as [HandoffProgress]
    // The helper that went on is the one whose first step ran, and the file that step makes says which task it has.
    await eventually('one helper has run its first step', () => existsSync(join(folder, 'first')) || existsSync(join(folder, 'firstB')), 30_000)
    const own = existsSync(join(folder, 'first')) ? { next: 'next', second: 'second', other: 'nextB' } : { next: 'nextB', second: 'secondB', other: 'next' }
    // Its next step wakes its own watch. Each read of that watch is held once it took its place in the order of reads,
    // and the last, which comes after the step's commits all landed, finds only this helper.
    writeFileSync(at('hold-waiting'), '')
    writeFileSync(join(folder, own.next), '')
    await exists(at('held-waiting-1'))
    await exists(join(folder, own.second))
    writeFileSync(at('release-waiting-1'), '')
    await exists(at('held-waiting-2'), 10_000)
    unlinkSync(at('hold-waiting'))
    // The other helper begins, and the lead's newer read follows it.
    writeFileSync(at('release-turn-2'), '')
    const other = (handoffs: HandoffProgress[]) => handoffs.find((h) => h.handoff.conversation !== first.handoff.conversation)
    await shows((handoffs) => other(handoffs)?.steps === 1)
    // The older read ends last. The other helper's next step still reaches the chat.
    writeFileSync(at('release-waiting-2'), '')
    await shows((handoffs) => handoffs.length === 1)
    writeFileSync(join(folder, own.other), '')
    await shows((handoffs) => other(handoffs)?.steps === 2, 10_000)
    writeFileSync(join(folder, 'go'), '')
    writeFileSync(join(folder, 'goB'), '')
    await answered(app, id, 'both waited')
    await app.quit()
  }, 150_000)

  test('stopped by the person ends as stopped, with its handoff, not as a failure', async () => {
    const where = scratch()
    const app = await start(where, 'helper')
    const id = await project(app, FAUX_A, FAUX_B)
    await app.sendDraft(id, `ask: ${STEPS}`)
    await app.until((e) => e.type === 'chat' && e.project === id && (e.handoffs as HandoffProgress[])[0]?.steps === 1, 30_000)
    await app.call('chat.stop', { project: id })
    const isResult = (entry: ChatEntry) => entry.kind === 'tool' && entry.name === 'helper'
    if (!(await view(app, id)).entries.some(isResult)) await app.until((e) => e.type === 'chat' && e.project === id && (e.entries as ChatEntry[]).some(isResult), 30_000)
    expect((await view(app, id)).entries.find(isResult)).toMatchObject({ failed: true, stopped: true, handoff: { helper: FAUX_B } })
    await app.quit()
  }, 60_000)
})

describe('chats from before pairs', () => {
  /** A store whose settings and one project are as an app before pairs left them. */
  async function before(where: Where, astra: boolean, model: ModelChoice | undefined, helper?: ModelChoice | null) {
    const old = await openStore(where)
    const ProjectsBeforePairs = defineDoc<{ projects: (Omit<Project, 'model' | 'helper' | 'roles' | 'engine'> & { model?: ModelChoice; helper?: ModelChoice | null })[] }>({
      kind: 'm3d.projects',
      version: 1,
      scope: 'conversation',
      history: 'latest',
      fork: 'initial',
      initial: () => ({ projects: [] }),
      checkpointWhen: () => true,
    })
    await old.setSettings({ astra, model: FAUX_A })
    await old.harness.commit(async (tx) => {
      const index = await tx.doc(ProjectsBeforePairs, old.root.id)
      index.projects.push({ id: 'old', conversation: 1, title: 'Old', createdMs: 0, ...(model === undefined ? {} : { model }), ...(helper === undefined ? {} : { helper }) })
    }, BACKGROUND_CONTEXT)
    await old.close()
  }

  test('an unfinished turn sent with Astra goes on after the update with Astra as its helper', async () => {
    const where = scratch()
    where.keychain.set('openai-codex', CODEX_KEY)
    const first = spawnSidecar(where.data, where.projects, where.keychain, { script: 'models', env: where.env, version: '1.0.0' })
    await first.next()
    // Opus has no sign-in here, so the turn waits for one.
    const { project: id } = await first.sendDraft('new', 'go')
    await first.until((event) => event.type === 'chat' && event.project === id && event.waiting !== null)
    const { conversation } = (await projectIn(first, id)) as Project
    await first.quit()

    // The turn as an app before pairs left it: Astra offered as the `astra` tool, and no helper recorded.
    const old = await openStore(where)
    const TurnBeforePairs = defineDoc<{ turn: Turn | null }>({
      kind: 'm3d.turn',
      version: 1,
      scope: 'conversation',
      history: 'latest',
      fork: 'initial',
      initial: () => ({ turn: null }),
      checkpointWhen: () => true,
    })
    await old.harness.commit(async (tx) => {
      const { turn } = await tx.doc(TurnBeforePairs, conversation as ConversationId)
      if (turn === null) throw new Error('the turn is missing')
      delete turn.helper
      turn.tools = turn.tools.map((name) => (name === 'helper' ? 'astra' : name))
      const agent = await tx.doc(AgentDoc, conversation as ConversationId)
      agent.tools = (agent.tools as string[]).map((name) => (name === 'helper' ? 'astra' : name))
    }, BACKGROUND_CONTEXT)
    await old.close()

    const second = spawnSidecar(where.data, where.projects, where.keychain, { script: 'models', env: where.env, version: '2.0.0' })
    await second.next()
    expect((await view(second, id)).waiting).toMatchObject({ fix: 'Go on' })
    await second.call('chat.retry', { project: id })
    expect((await view(second, id)).turn).toMatchObject({ model: OPUS, helper: ASTRA, tools: ['read', 'write', 'edit', 'run', 'slice', 'helper'] })
    expect(await second.call('agent.tools', { project: id })).toContain('helper')
    await second.quit()
  }, 60_000)

  test('from before each chat had its own helper control, keep only the helper the Astra switch let them run', async () => {
    for (const [astra, runs] of [
      [true, ASTRA],
      [false, null],
    ] as const) {
      const where = scratch()
      await before(where, astra, FAUX_A, ASTRA)
      const app = spawnSidecar(where.data, where.projects)
      await app.next()
      expect(await projectIn(app, 'old')).toMatchObject({ model: FAUX_A, helper: runs, roles: 0 })
      await app.quit()
    }
  })

  test('carry on with the lead they ran on and the helper the Astra setting gave them', async () => {
    for (const [astra, model, carried] of [
      [true, undefined, { model: FAUX_A, helper: ASTRA }],
      [false, FAUX_B, { model: FAUX_B, helper: null }],
    ] as const) {
      const where = scratch()
      await before(where, astra, model)
      const app = spawnSidecar(where.data, where.projects)
      await app.next()
      // Roles saved before they had revisions start at 0, and the first save of them makes 1.
      expect(await projectIn(app, 'old')).toMatchObject({ ...carried, roles: 0 })
      await app.call('projects.setHelper', { project: 'old', model: null })
      expect(await projectIn(app, 'old')).toMatchObject({ helper: null, roles: 1 })
      await app.quit()
    }
  })
})

describe('the catalog', () => {
  /** What `setup.check` names for the project's models: their sign-ins and replacements, not the build tools. */
  const needs = async (app: App, id: string) =>
    ((await app.call('setup.check', { project: id })) as Need[]).filter((need) => need.kind === 'model' || need.kind === 'login')
  /** The roles `setup.check` names as retired in this chat. */
  const retiredRoles = async (app: App, id: string) =>
    ((await app.call('setup.check', { project: id })) as Need[]).flatMap((need) => (need.kind === 'model' && need.retired !== undefined ? [need.retired.role] : []))

  test("offers a family's newest version, while a chat saved on an older one keeps it until its provider retires it", async () => {
    const where = scratch()
    where.keychain.set('openai-codex', CODEX_KEY)
    const first = await start(where, 'models')
    expect(((await first.call('models.list')) as ModelChoice[]).map((m) => m.modelId)).toEqual(['gpt-6.3-sol', newestHelper.modelId])
    const id = await project(first, SOL_6_1, null)
    await first.sendDraft(id, 'which model?')
    await answered(first, id, 'answered by gpt-6.1-sol')
    await first.quit()

    // The provider removes 6.1: the next turn waits, naming the lead and its replacement.
    const second = await start(where, 'models', { M3D_RETIRED: 'gpt-6.1-sol' })
    await second.sendDraft(id, 'and now?')
    const waiting = await second.until((event) => event.type === 'chat' && event.project === id && (event.waiting as { retired?: unknown } | null)?.retired !== undefined)
    expect(waiting.waiting).toEqual({
      kind: 'error',
      detail: 'GPT 6.1 Sol, the lead model, was retired by its provider.',
      fix: 'Try again',
      retired: { role: 'lead', model: SOL_6_1, replacement: SOL_6_3 },
    })
    const fix = 'GPT 6.1 Sol, the lead model, was retired. Choose GPT 6.3 Sol or another lead model.'
    expect(await needs(second, id)).toContainEqual({ kind: 'model', fix, retired: { role: 'lead', model: SOL_6_1, replacement: SOL_6_3 } })
    expect(((await second.call('models.list')) as ModelChoice[]).map((m) => m.modelId)).toEqual(['gpt-6.3-sol', newestHelper.modelId])
    await expect(second.call('chat.retry', { project: id })).rejects.toThrow(fix)

    await second.call('projects.setLead', { project: id, model: SOL_6_3 })
    await second.call('chat.retry', { project: id })
    await answered(second, id, 'answered by gpt-6.3-sol')
    const after = await view(second, id)
    expect(after.turn?.model).toEqual(SOL_6_3)
    // Each answer keeps the model it ran on.
    expect(answers(after.entries).map((entry) => entry.model.modelId)).toEqual(['gpt-6.1-sol', 'gpt-6.1-sol', 'gpt-6.3-sol'])
    await second.quit()
  }, 60_000)

  test('a retired helper fails its call, then holds the next message until the person replaces it or turns it off', async () => {
    const where = scratch()
    where.keychain.set('openai-codex', CODEX_KEY)
    const app = await start(where, 'helper', { M3D_RETIRED: 'gpt-6.1-sol' })
    const id = await project(app, FAUX_A, SOL_6_1)
    await app.sendDraft(id, 'go')
    await answered(app, id, 'parent saw: GPT 6.1 Sol, the helper model, was retired by its provider.')

    const fix = 'GPT 6.1 Sol, the helper model, was retired. Choose GPT 6.3 Sol or turn the helper off.'
    expect(await needs(app, id)).toContainEqual({ kind: 'model', fix, retired: { role: 'helper', model: SOL_6_1, replacement: SOL_6_3 } })
    const { rev } = (await app.call('drafts.set', { key: id, text: 'once more', attachments: [] })) as { rev: number }
    await expect(app.call('chat.send', { key: id, rev })).rejects.toThrow(fix)

    // The removal holds this chat only: the list still offers every family, and another chat on 6.1 sends.
    const other = await project(app, FAUX_A, SOL_6_1)
    expect(await retiredRoles(app, other)).toEqual([])
    expect(((await app.call('models.list')) as ModelChoice[]).map((m) => m.modelId)).toEqual(['gpt-6.3-sol', newestHelper.modelId])

    await app.call('projects.setHelper', { project: id, model: null })
    await app.call('chat.send', { key: id, rev })
    expect((await view(app, id)).turn).toMatchObject({ model: FAUX_A, helper: null })
    await app.quit()
  }, 60_000)

  test('lets a chat go on with the same version once the person chooses it again, as after a misread removal', async () => {
    const where = scratch()
    where.keychain.set('openai-codex', CODEX_KEY)
    const app = await start(where, 'helper', { M3D_RETIRED: 'gpt-6.1-sol' })
    const id = await project(app, FAUX_A, SOL_6_1)
    await app.sendDraft(id, 'go')
    await answered(app, id, 'parent saw: GPT 6.1 Sol, the helper model, was retired by its provider.')
    expect(await retiredRoles(app, id)).toEqual(['helper'])
    await app.call('projects.setHelper', { project: id, model: SOL_6_1 })
    expect(await retiredRoles(app, id)).toEqual([])
    await app.quit()
  }, 60_000)

  test('names the replacement from the catalog the app runs now, not the one that saw the removal', async () => {
    const where = scratch()
    const before = await openStore(where)
    await before.setSettings({ model: OPUS })
    const rev = await before.setDraft('new', { text: 'a clip', attachments: [] })
    const { project } = await before.startProject(rev, undefined, null, 'manifold')
    await before.harness.commit((tx) => before.retire(tx, project.id, 'lead', OPUS), BACKGROUND_CONTEXT)
    expect(await before.retiredFor(project.id)).toEqual([{ role: 'lead', model: OPUS, replacement: null }])
    await before.close()

    const newer: Catalog = {
      ...CATALOG,
      families: CATALOG.families.map((family) =>
        family.name === 'Opus' ? { ...family, versions: [{ modelId: 'future-lead', name: 'Next Opus' }, ...family.versions] } : family,
      ),
    }
    const after = await openStore(where, newer)
    expect(await after.retiredFor(project.id)).toEqual([{ role: 'lead', model: OPUS, replacement: { provider: 'anthropic', modelId: 'future-lead' } }])
    await after.close()
  })

  test('names the way out of a retired role whose family has no version left to replace it', async () => {
    const store = await openStore(scratch())
    expect(store.retiredFix({ role: 'helper', model: SOL_6_1, replacement: null })).toBe(
      'GPT 6.1 Sol, the helper model, was retired. Choose another helper model or turn the helper off.',
    )
    expect(store.retiredFix({ role: 'lead', model: SOL_6_1, replacement: null })).toBe('GPT 6.1 Sol, the lead model, was retired. Choose another lead model.')
    await store.close()
  })

  test('a missing sign-in and a provider that is busy for a moment are not a retirement', async () => {
    const where = scratch()
    const app = await start(where, 'models', { M3D_FLAKY: '1' })
    await app.call('settings.set', { model: SOL_6_3 })
    const { project: unsigned } = await app.sendDraft('new', 'which model?')
    const waiting = await app.until((event) => event.type === 'chat' && event.project === unsigned && event.waiting !== null)
    expect(waiting.waiting).toMatchObject({ kind: 'login', provider: 'openai-codex' })
    expect((await needs(app, unsigned)).map((need) => need.kind)).toEqual(['login'])

    // Once signed in, the first request finds the provider overloaded, which Pi retries by itself.
    await app.call('auth.setKey', { provider: 'openai-codex', key: 'codex-key' })
    await answered(app, unsigned, 'answered by gpt-6.3-sol')
    expect(await needs(app, unsigned)).toEqual([])
    expect((await view(app, unsigned)).waiting).toBeNull()
    await app.quit()
  }, 60_000)
})
