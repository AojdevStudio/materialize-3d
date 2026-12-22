import { describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { createModels, InMemoryCredentialStore } from '@earendil-works/pi-ai'
import { createRegistry, defineDoc } from '@earendil-works/pi-durable'
import fc from 'fast-check'
import { atLeast } from '../src/blender/found'
import { installBlenderMcp } from '../src/blender/install'
import { type AppState, type ChatEntry, type ChatView, ENGINES, FLAGS, type Engine, type ModelChoice, type Need, type Project } from '../src/protocol'
import { EngineChanged, Store } from '../src/store'
import { workflowFor } from '../src/engines'
import { spawnSidecar } from './sidecar'

/** The scripted lead, which answers with the engine whose workflow it received (`test/fixtures/scripted-sidecar.ts`). */
const FAUX = { provider: 'faux', modelId: 'faux-a' }

/** The first answer in a chat: the scripted lead's word for the workflow it received. */
async function answered(app: ReturnType<typeof spawnSidecar>, project: string): Promise<string | undefined> {
  const isAnswer = (entry: ChatEntry) => entry.kind === 'assistant'
  const event = await app.until((e) => e.type === 'chat' && e.project === project && (e.entries as ChatEntry[]).some(isAnswer), 30_000)
  const answer = (event.entries as ChatEntry[]).find(isAnswer)
  return answer?.kind === 'assistant' ? answer.text : undefined
}

/** Puts a stub `blender` in `dir`, which runs `first` before it prints its version, and gives the PATH that finds it first. */
function stubBlender(dir: string, first = ''): { PATH: string } {
  const blender = join(dir, 'blender')
  writeFileSync(blender, `#!/bin/sh\n${first}\necho 'Blender 5.2.3'\n`)
  chmodSync(blender, 0o755)
  return { PATH: `${dir}:${process.env.PATH}` }
}

const open = (dir: string) =>
  Store.open({
    dataDir: join(dir, 'state'),
    projectsDir: join(dir, 'projects'),
    models: createModels({ credentials: new InMemoryCredentialStore() }),
    registry: createRegistry(),
    env: () => {
      throw new Error('no conversation runs here')
    },
  })

/** A project as any version of the app may have stored it: from before pairs, before engines, or on an engine. */
type Stored = { id: string; conversation: number; title: string; createdMs: number; model?: ModelChoice; helper?: ModelChoice | null; roles?: number; engine?: Engine }

const StoredProjects = defineDoc<{ projects: Stored[] }>({
  kind: 'm3d.projects',
  version: 1,
  scope: 'conversation',
  history: 'latest',
  fork: 'initial',
  initial: () => ({ projects: [] }),
  checkpointWhen: () => true,
})

const choice = fc.record({ provider: fc.constantFrom('anthropic', 'openai-codex'), modelId: fc.string({ minLength: 1, maxLength: 12 }) })
const stored = fc.record(
  {
    title: fc.string({ maxLength: 20 }),
    createdMs: fc.nat(),
    model: choice,
    helper: fc.option(choice, { nil: null }),
    roles: fc.nat({ max: 50 }),
    engine: fc.constantFrom(...ENGINES),
  },
  { requiredKeys: ['title', 'createdMs'] },
)

test('every stored chat reads back with an engine: its own, or manifold for a chat from before engines', async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(stored, { maxLength: 6 }), async (projects) => {
      const dir = mkdtempSync(join(tmpdir(), 'm3d-engine-'))
      try {
        const before = await open(dir)
        const written: Stored[] = projects.map((project, i) => ({ ...project, id: `p${i}`, conversation: i + 1 }))
        await before.harness.commit(async (tx) => {
          ;(await tx.doc(StoredProjects, before.root.id)).projects.push(...written)
        }, BACKGROUND_CONTEXT)
        await before.close()

        const after = await open(dir)
        const read = await after.projects()
        await after.close()
        expect(read.map((project) => [project.id, project.engine])).toEqual(written.map((project) => [project.id, project.engine ?? 'manifold']))
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }),
    { numRuns: 200 },
  )
}, 120_000)

test('a Blender version passes the minimum exactly when its numbers are not below it, compared in order', () => {
  const version = fc.array(fc.nat({ max: 12 }), { minLength: 1, maxLength: 3 })
  fc.assert(
    fc.property(version, version, (found, least) => {
      const width = Math.max(found.length, least.length)
      const pad = (parts: number[]) => Array.from({ length: width }, (_, i) => parts[i] ?? 0)
      const [a, b] = [pad(found), pad(least)]
      const first = a.findIndex((part, i) => part !== b[i])
      const expected = first === -1 || a[first]! > b[first]!
      expect(atLeast(found.join('.'), least.join('.'))).toBe(expected)
    }),
    { numRuns: 500 },
  )
  expect(atLeast('5.2.3 LTS'.split(' ')[0]!, '4.2')).toBe(true)
  expect(atLeast('not-a-version', '4.2')).toBe(false)
})

test('a sidecar without the Blender server names its fix, and a start screen send on Blender makes no project and keeps the draft', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'm3d-engine-off-'))
  // No server or bridge beside the bun that runs this sidecar, so the Blender engine is off. The stub Blender answers at
  // once, so how long this machine's own takes to start cannot change the first fix between the check and the send.
  const app = spawnSidecar(join(dir, 'state'), join(dir, 'projects'), new Map(), { script: 'workflow', env: stubBlender(dir) })
  try {
    await app.next()
    const needs = (await app.call('setup.check', { engine: 'blender' })) as Need[]
    expect(needs.map((need) => need.kind)).toEqual(expect.arrayContaining(['blender-server', 'blender-bridge']))
    expect((await app.call('setup.check', {})) as Need[]).not.toContainEqual(expect.objectContaining({ kind: 'blender-server' }))

    const { rev } = (await app.call('drafts.set', { key: 'new', text: 'A vase', attachments: [] })) as { rev: number }
    // The refusal says the engine's first fix, the one the toolchain check names.
    const first = needs.find((need) => need.kind.startsWith('blender'))!
    await expect(app.call('chat.send', { key: 'new', rev, engine: 'blender' })).rejects.toThrow(first.fix)
    const state = (await app.call('state.get')) as AppState
    expect(state.projects).toEqual([])
    expect(state.drafts.new?.text).toBe('A vase')
    // The same revision still goes out on manifold, as a chat on that engine.
    const { project } = (await app.call('chat.send', { key: 'new', rev, engine: 'manifold', pair: { lead: FAUX } })) as { project: Project }
    expect(project.engine).toBe('manifold')
    // Its turn runs the manifold engine's own workflow: the turn records it, and the model received it.
    const { turn } = (await app.call('chat.open', { project: project.id })) as ChatView
    expect([turn?.engine, turn?.instructions]).toEqual(['manifold', workflowFor('manifold').version])
    expect(await answered(app, project.id)).toBe('manifold')
  } finally {
    await app.quit()
    rmSync(dir, { recursive: true, force: true })
  }
}, 60_000)

test('a Blender slow on its first start is found, so the check and the send after it name the same first fix', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'm3d-engine-slow-'))
  // Its first start takes longer than a command line tool's check may, and none after.
  const env = stubBlender(dir, `[ -e '${dir}/started' ] || { : >'${dir}/started'; sleep 6; }`)
  const app = spawnSidecar(join(dir, 'state'), join(dir, 'projects'), new Map(), { script: 'workflow', env })
  try {
    await app.next()
    const needs = (await app.call('setup.check', { engine: 'blender' })) as Need[]
    const { rev } = (await app.call('drafts.set', { key: 'new', text: 'A vase', attachments: [] })) as { rev: number }
    const first = needs.find((need) => need.kind.startsWith('blender'))!
    await expect(app.call('chat.send', { key: 'new', rev, engine: 'blender' })).rejects.toThrow(first.fix)
    expect(needs.map((need) => need.kind)).not.toContain('blender')
  } finally {
    await app.quit()
    rmSync(dir, { recursive: true, force: true })
  }
}, 60_000)

test('a start screen send an update refused goes out on the engine picked since, not the one its first try made the chat on', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'm3d-engine-retry-'))
  // No server or bridge beside the bun that runs this sidecar, so the Blender engine is off.
  const app = spawnSidecar(join(dir, 'state'), join(dir, 'projects'), new Map(), { script: 'workflow' })
  try {
    await app.next()
    const fix = ((await app.call('setup.check', { engine: 'blender' })) as Need[]).find((need) => need.kind.startsWith('blender'))!.fix
    const { rev } = (await app.call('drafts.set', { key: 'new', text: 'A vase', attachments: [] })) as { rev: number }
    // The first try, on manifold, makes its chat, and the update gate refuses its message.
    app.gate.installing = true
    await expect(app.call('chat.send', { key: 'new', rev, engine: 'manifold', pair: { lead: FAUX } })).rejects.toThrow('An update is installing.')
    app.gate.installing = false
    const [made] = ((await app.call('state.get')) as AppState).projects
    expect(made?.engine).toBe('manifold')
    // The retry carries Blender, picked since. It is checked for Blender, which this machine cannot run, and sends nothing.
    await expect(app.call('chat.send', { key: 'new', rev, engine: 'blender', pair: { lead: FAUX } })).rejects.toThrow(fix)
    const { entries } = (await app.call('chat.open', { project: made!.id })) as ChatView
    expect(entries.filter((entry) => entry.kind === 'user')).toEqual([])
    // Picked back, the same revision goes out on manifold, in the chat its first try made.
    const { project } = (await app.call('chat.send', { key: 'new', rev, engine: 'manifold', pair: { lead: FAUX } })) as { project: Project }
    expect([project.id, project.engine]).toEqual([made!.id, 'manifold'])
    expect(await answered(app, project.id)).toBe('manifold')
  } finally {
    await app.quit()
    rmSync(dir, { recursive: true, force: true })
  }
}, 60_000)

test("a send's commit runs the engine its project builds with, and only a start screen send before the chat's first message changes it", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'm3d-engine-commit-'))
  const store = await open(dir)
  try {
    // Every engine a project was made on, every engine a send read, and every kind of send: in a chat, and from the
    // start screen before and after the chat's first message.
    for (const made of ENGINES) {
      for (const read of ENGINES) {
        for (const kind of ['chat', 'start, first', 'start, later'] as const) {
          const rev = await store.setDraft('new', { text: `${made} ${read} ${kind}`, attachments: [] })
          const { project } = await store.startProject(rev, FAUX, null, made)
          const newChat = kind === 'chat' ? undefined : { astra: null, first: kind === 'start, first' }
          const sent = store.harness.commit((tx) => store.send(tx, project.id, project.id, rev, { lead: FAUX, helper: null }, read, newChat), BACKGROUND_CONTEXT)
          const goes = kind === 'start, first' || read === made
          if (goes) await sent
          else await expect(sent).rejects.toBeInstanceOf(EngineChanged)
          const after = await store.project(project.id)
          expect([kind, made, read, after.engine]).toEqual([kind, made, read, goes ? read : made])
          // A refused send keeps its draft.
          expect([kind, made, read, (await store.state()).drafts[project.id] !== undefined]).toEqual([kind, made, read, !goes])
        }
      }
    }
  } finally {
    await store.close()
    rmSync(dir, { recursive: true, force: true })
  }
}, 60_000)

const blender = process.env.M3D_TEST_BLENDER

// On macOS the app also finds Blender.app in an Applications folder, which no PATH can hide, so this runs on Linux.
describe.skipIf(blender === undefined || process.platform === 'darwin')('a send on the Blender engine, with the pinned server in place', () => {
  test('waits on Blender itself: a start send and a chat send are refused with the fix while Blender is gone, and keep their drafts', async () => {
    const mcp = await installBlenderMcp(process.env.M3D_TEST_BLENDER_MCP_DIR ?? join(homedir(), '.cache', 'materialize-3d', 'blender-mcp'))
    const dir = mkdtempSync(join(tmpdir(), 'm3d-engine-gone-'))
    const withBlender = [dirname(blender!), ...(process.env.PATH ?? '').split(':')].join(':')
    const withoutBlender = withBlender
      .split(':')
      .filter((folder) => folder !== '' && !existsSync(join(folder, 'blender')))
      .join(':')
    const open = (path: string) =>
      spawnSidecar(join(dir, 'state'), join(dir, 'projects'), new Map(), { script: 'workflow', env: { PATH: path }, args: [`--${FLAGS.blenderMcp}`, mcp.bridgeDir] })
    try {
      // With Blender, a start send on Blender makes its chat. Each sidecar quits even when an expectation fails.
      const first = open(withBlender)
      let made: number
      let project: Project
      try {
        await first.next()
        expect(((await first.call('setup.check', { engine: 'blender' })) as Need[]).filter((need) => need.kind.startsWith('blender'))).toEqual([])
        made = ((await first.call('drafts.set', { key: 'new', text: 'A vase', attachments: [] })) as { rev: number }).rev
        project = ((await first.call('chat.send', { key: 'new', rev: made, engine: 'blender', pair: { lead: FAUX } })) as { project: Project }).project
        expect(project.engine).toBe('blender')
        // Its turn runs the Blender engine's own workflow, which the model received, and offers Blender's tools.
        const { turn } = (await first.call('chat.open', { project: project.id })) as ChatView
        expect([turn?.engine, turn?.instructions]).toEqual(['blender', workflowFor('blender').version])
        expect(await answered(first, project.id)).toBe('blender')
        expect(workflowFor('blender').version).not.toBe(workflowFor('manifold').version)
        expect(turn?.tools).toEqual(expect.arrayContaining(['batch', 'measure', 'look', 'file']))
      } finally {
        await first.quit()
      }

      // Blender is gone. The server still lists its tools, so only Blender itself is missing.
      const second = open(withoutBlender)
      try {
        await second.next()
        const needs = (await second.call('setup.check', { engine: 'blender' })) as Need[]
        expect(needs.filter((need) => need.kind.startsWith('blender')).map((need) => need.kind)).toEqual(['blender'])
        const { rev: start } = (await second.call('drafts.set', { key: 'new', text: 'A figurine', attachments: [] })) as { rev: number }
        await expect(second.call('chat.send', { key: 'new', rev: start, engine: 'blender' })).rejects.toThrow('Blender not found')
        const { rev: reply } = (await second.call('drafts.set', { key: project.id, text: 'Taller', attachments: [] })) as { rev: number }
        await expect(second.call('chat.send', { key: project.id, rev: reply })).rejects.toThrow('Blender not found')
        const state = (await second.call('state.get')) as AppState
        expect(state.projects.map((p) => p.id)).toEqual([project.id])
        expect([state.drafts.new?.text, state.drafts[project.id]?.text]).toEqual(['A figurine', 'Taller'])
        // The message that already went out is a replay, and answers its chat.
        expect(((await second.call('chat.send', { key: 'new', rev: made, engine: 'blender' })) as { project: Project }).project.id).toBe(project.id)
      } finally {
        await second.quit()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 120_000)

  test('a start send an update refused on Blender goes out on Manifold, in the same chat, when its retry carries Manifold', async () => {
    const mcp = await installBlenderMcp(process.env.M3D_TEST_BLENDER_MCP_DIR ?? join(homedir(), '.cache', 'materialize-3d', 'blender-mcp'))
    const dir = mkdtempSync(join(tmpdir(), 'm3d-engine-repick-'))
    const path = [dirname(blender!), ...(process.env.PATH ?? '').split(':')].join(':')
    const app = spawnSidecar(join(dir, 'state'), join(dir, 'projects'), new Map(), { script: 'workflow', env: { PATH: path }, args: [`--${FLAGS.blenderMcp}`, mcp.bridgeDir] })
    try {
      await app.next()
      const { rev } = (await app.call('drafts.set', { key: 'new', text: 'A vase', attachments: [] })) as { rev: number }
      app.gate.installing = true
      await expect(app.call('chat.send', { key: 'new', rev, engine: 'blender', pair: { lead: FAUX } })).rejects.toThrow('An update is installing.')
      app.gate.installing = false
      const [made] = ((await app.call('state.get')) as AppState).projects
      expect(made?.engine).toBe('blender')
      const { project } = (await app.call('chat.send', { key: 'new', rev, engine: 'manifold', pair: { lead: FAUX } })) as { project: Project }
      expect([project.id, project.engine]).toEqual([made!.id, 'manifold'])
      const { turn } = (await app.call('chat.open', { project: project.id })) as ChatView
      expect([turn?.engine, turn?.instructions]).toEqual(['manifold', workflowFor('manifold').version])
      expect(await answered(app, project.id)).toBe('manifold')
    } finally {
      await app.quit()
      rmSync(dir, { recursive: true, force: true })
    }
  }, 120_000)
})
