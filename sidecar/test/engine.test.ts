import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { createModels, InMemoryCredentialStore } from '@earendil-works/pi-ai'
import { createRegistry, defineDoc } from '@earendil-works/pi-durable'
import fc from 'fast-check'
import { atLeast } from '../src/blender/found'
import { type AppState, ENGINES, type Engine, type ModelChoice, type Need, type Project } from '../src/protocol'
import { Store } from '../src/store'
import { spawnSidecar } from './sidecar'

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
  // No server or bridge beside the bun that runs this sidecar, so the Blender engine is off.
  const app = spawnSidecar(join(dir, 'state'), join(dir, 'projects'))
  try {
    await app.next()
    const needs = (await app.call('setup.check', { engine: 'blender' })) as Need[]
    expect(needs.map((need) => need.kind)).toEqual(expect.arrayContaining(['blender-server', 'blender-bridge']))
    expect((await app.call('setup.check', {})) as Need[]).not.toContainEqual(expect.objectContaining({ kind: 'blender-server' }))

    const { rev } = (await app.call('drafts.set', { key: 'new', text: 'A vase', attachments: [] })) as { rev: number }
    await expect(app.call('chat.send', { key: 'new', rev, engine: 'blender' })).rejects.toThrow('The Blender engine is not ready')
    const state = (await app.call('state.get')) as AppState
    expect(state.projects).toEqual([])
    expect(state.drafts.new?.text).toBe('A vase')
    // The same revision still goes out on manifold, as a chat on that engine.
    const { project } = (await app.call('chat.send', { key: 'new', rev, engine: 'manifold' })) as { project: Project }
    expect(project.engine).toBe('manifold')
  } finally {
    await app.quit()
    rmSync(dir, { recursive: true, force: true })
  }
}, 60_000)
