import { describe, expect, it, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, rmSync, watch, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { createModels, InMemoryCredentialStore } from '@earendil-works/pi-ai'
import { createRegistry, defineDoc } from '@earendil-works/pi-durable'
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node'
import { registerStorageConformance } from '@earendil-works/pi-durable/testing'
import { type AppState, EXIT, type Settings, type Setup } from '../src/protocol'
import { Store } from '../src/store'
import { spawnSidecar } from './sidecar'

function scratch() {
  const dir = mkdtempSync(join(tmpdir(), 'm3d-store-'))
  return { data: join(dir, 'state'), projects: join(dir, 'projects') }
}

// Pi's own storage conformance suite, against the SQLite adapter `Store.open` uses, on this runtime.
registerStorageConformance({ describe, expect, it }, 'the store on Bun SQLite', async (use) => {
  const dir = mkdtempSync(join(tmpdir(), 'm3d-conformance-'))
  const storage = await openNodeSqliteStorage(join(dir, 'store.sqlite'))
  try {
    await use(storage)
  } finally {
    await storage.close(BACKGROUND_CONTEXT)
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('one writer', () => {
  test('a second sidecar on the same store is refused, and a crashed owner frees it', async () => {
    const { data, projects } = scratch()
    // Store.open creates the database only after taking ownership. Start the contender then,
    // so its startup overlaps the owner's migrations. Ready also suffices if the OS coalesces events.
    mkdirSync(data)
    const locked = Promise.withResolvers<void>()
    const watcher = watch(data, () => {
      if (existsSync(join(data, 'store.sqlite'))) locked.resolve()
    })
    const first = spawnSidecar(data, projects)
    const ready = first.next()
    await Promise.race([locked.promise, ready]).finally(() => watcher.close())
    const second = spawnSidecar(data, projects)
    expect(await ready).toMatchObject({ kind: 'event', event: { type: 'ready' } })
    expect(await second.child.exited).toBe(EXIT.storeInUse)
    expect(await second.stderr()).toContain('Another copy of Materialize 3D owns the store.')

    first.child.kill('SIGKILL')
    await first.child.exited
    const third = spawnSidecar(data, projects)
    expect(await third.next()).toMatchObject({ kind: 'event', event: { type: 'ready' } })
    expect(await third.quit()).toBe(EXIT.done)
  })
})

const P2S = { machine: 'Bambu Lab P2S 0.4 nozzle', process: '0.20mm Standard @BBL P2S', filament: 'Bambu PETG Basic @BBL P2S 0.4 nozzle' }
const A1_MINI = { machine: 'Bambu Lab A1 mini 0.4 nozzle', process: '0.20mm Standard @BBL A1M', filament: 'Bambu PLA Basic @BBL A1M', plate: 'Supertack Plate' }

/** A sidecar whose Rust refuses the printer `Bambu Lab Z9`, as a Bambu Studio without that preset does. `checked` holds each printer it was asked about. */
function withPrinterCheck(data: string, projects: string) {
  const checked: unknown[] = []
  const app = spawnSidecar(data, projects, new Map(), {
    rust: {
      'printer.check': (printer) => {
        checked.push(printer)
        if ((printer as { machine: string }).machine.includes('Z9')) throw new Error('machine preset not found in BBL.json: "Bambu Lab Z9 0.4 nozzle"')
        return null
      },
    },
  })
  return { app, checked }
}

const printerOf = async (app: ReturnType<typeof spawnSidecar>) => ((await app.call('state.get')) as { settings: { printer: unknown } }).settings.printer

describe('app state', () => {
  test('setup progress, settings, projects, and drafts survive a quit and a crash', async () => {
    const { data, projects } = scratch()
    const app = spawnSidecar(data, projects)
    await app.next()
    await app.call('setup.set', { step: 'printer', done: false })
    await app.call('settings.set', { model: { provider: 'openai-codex', modelId: 'gpt-6-astra' } })
    const project = { id: (await app.sendDraft('new', 'A wall mount for my dock\nfrom a photo')).project }
    await app.call('drafts.set', { key: project.id, text: 'Make it 2 mm thicker', attachments: ['/Users/me/dock.jpg'] })
    const before = await app.call('state.get')
    expect(before).toMatchObject({
      setup: { step: 'printer', done: false },
      settings: { model: { provider: 'openai-codex', modelId: 'gpt-6-astra' }, thinking: 'high' },
      projects: [{ id: project.id, title: 'A wall mount for my dock' }],
      drafts: { [project.id]: { text: 'Make it 2 mm thicker', attachments: ['/Users/me/dock.jpg'] } },
    })
    expect(existsSync(join(projects, project.id))).toBe(true)
    expect(await app.quit()).toBe(EXIT.done)

    const reopened = spawnSidecar(data, projects)
    await reopened.next()
    expect(await reopened.call('state.get')).toEqual(before)
    await reopened.call('setup.set', { step: 'ready', done: true })
    reopened.child.kill('SIGKILL')
    await reopened.child.exited

    const afterCrash = spawnSidecar(data, projects)
    await afterCrash.next()
    expect(await afterCrash.call('state.get')).toEqual({ ...(before as object), setup: { step: 'ready', done: true } })
    await afterCrash.quit()
  }, 30_000)

  test('a printer is saved once Rust can slice for it, and survives a restart', async () => {
    const { data, projects } = scratch()
    const { app, checked } = withPrinterCheck(data, projects)
    await app.next()
    expect(await printerOf(app)).toEqual(P2S)

    expect(await app.call('printer.set', A1_MINI)).toMatchObject({ settings: { printer: A1_MINI } })
    expect(checked).toEqual([A1_MINI])
    expect(await app.quit()).toBe(EXIT.done)
    const reopened = spawnSidecar(data, projects)
    await reopened.next()
    expect(await printerOf(reopened)).toEqual(A1_MINI)
    await reopened.quit()
  })

  test('a printer Rust refuses is not saved, and one the pipe cannot parse never reaches Rust', async () => {
    const { data, projects } = scratch()
    const { app, checked } = withPrinterCheck(data, projects)
    await app.next()
    await app.call('printer.set', A1_MINI)

    await expect(app.call('printer.set', { ...P2S, machine: 'Bambu Lab Z9 0.4 nozzle' })).rejects.toThrow('machine preset not found in BBL.json: "Bambu Lab Z9 0.4 nozzle"')
    expect(checked).toHaveLength(2)
    await expect(app.call('printer.set', { ...P2S, plate: 'Glass Plate' })).rejects.toThrow('bad params for printer.set')
    await expect(app.call('printer.set', { machine: P2S.machine, process: P2S.process })).rejects.toThrow('bad params for printer.set')
    await expect(app.call('settings.set', { printer: P2S })).rejects.toThrow('bad params for settings.set')
    expect(checked).toHaveLength(2)
    expect(await printerOf(app)).toEqual(A1_MINI)
    await app.quit()
  })

  test('a printer set with no plate takes the saved plate away', async () => {
    const { data, projects } = scratch()
    const { app } = withPrinterCheck(data, projects)
    await app.next()
    await app.call('printer.set', A1_MINI)
    await app.call('printer.set', P2S)
    expect(await printerOf(app)).toEqual(P2S)
    await app.quit()
  })

  test('the app state is read at one point in the store, never half before and half after a commit', async () => {
    const { data, projects } = scratch()
    const app = spawnSidecar(data, projects)
    await app.next()
    for (let round = 0; round < 5; round++) {
      const { rev } = (await app.call('drafts.set', { key: 'new', text: `Knob ${round}`, attachments: [] })) as { rev: number }
      // The read goes out right behind the send, whose first commit makes the project and moves the draft, without
      // waiting for it.
      app.send({ kind: 'call', id: 1000 + round, method: 'chat.send', params: { key: 'new', rev } })
      app.send({ kind: 'call', id: 2000 + round, method: 'state.get', params: {} })
      const replies = new Map<number, unknown>()
      while (replies.size < 2) {
        const message = await app.next()
        if (message?.kind === 'reply') replies.set(message.id as number, message.value)
      }
      const { id } = (replies.get(1000 + round) as { project: { id: string } }).project
      const state = replies.get(2000 + round) as { projects: { id: string }[]; drafts: Record<string, { text: string }> }
      const made = state.projects.some((p) => p.id === id)
      // Before that commit: no project, the draft on the start screen. After it: the project holds the draft until the
      // message goes out, and the start screen holds none.
      expect(made ? state.drafts.new : state.drafts.new?.text).toEqual(made ? undefined : `Knob ${round}`)
      if (made) expect([undefined, `Knob ${round}`]).toContain(state.drafts[id]?.text)
      else expect(state.drafts[id]).toBeUndefined()
    }
    await app.quit()
  }, 30_000)

  test('a project whose folder cannot be made is not made at all, and the start screen keeps its draft', async () => {
    const { data, projects } = scratch()
    // A file where the projects folder goes, so no project folder can be made.
    writeFileSync(projects, '')
    const app = spawnSidecar(data, projects)
    await app.next()
    await expect(app.sendDraft('new', 'A knob')).rejects.toThrow()
    expect(await app.call('state.get')).toMatchObject({ projects: [], drafts: { new: { text: 'A knob', attachments: [] } } })
    await app.quit()
  })

  test('a new project never takes the folder of one already on disk', async () => {
    const { data, projects } = scratch()
    const app = spawnSidecar(data, projects)
    await app.next()
    const first = await app.sendDraft('new', 'A knob')
    // A folder the store does not list, such as one an older app made, under the id the next project would take.
    mkdirSync(join(projects, `${first.project}-2`), { recursive: true })
    const second = await app.sendDraft('new', 'A knob')
    expect(second.project).toBe(`${first.project}-3`)
    await app.quit()
  })

  test('a store from v0.3.0 counts as set up and still opens in v0.3.0, and a new store starts setup at Welcome', async () => {
    const before = scratch()
    const open = () =>
      Store.open({
        dataDir: before.data,
        projectsDir: before.projects,
        models: createModels({ credentials: new InMemoryCredentialStore() }),
        registry: createRegistry(),
        env: () => {
          throw new Error('no conversation runs here')
        },
      })
    // v0.3.0 wrote this document on every state read and never changed it.
    const SetupBeforeSetup = defineDoc<Setup>({
      kind: 'm3d.setup',
      version: 1,
      scope: 'conversation',
      history: 'latest',
      fork: 'initial',
      initial: () => ({ step: 'welcome', done: false }),
      checkpointWhen: () => true,
    })
    const readAsV030 = async () => {
      const store = await open()
      const setup = await store.harness.commit(async (tx) => ({ ...(await tx.doc(SetupBeforeSetup, store.root.id)) }), BACKGROUND_CONTEXT)
      await store.close()
      return setup
    }
    expect(await readAsV030()).toEqual({ step: 'welcome', done: false })

    const updated = spawnSidecar(before.data, before.projects)
    await updated.next()
    expect(((await updated.call('state.get')) as { setup: Setup }).setup.done).toBe(true)
    await updated.quit()
    expect(await readAsV030()).toEqual({ step: 'welcome', done: false })

    const fresh = scratch()
    const app = spawnSidecar(fresh.data, fresh.projects)
    await app.next()
    expect(((await app.call('state.get')) as { setup: Setup }).setup).toEqual({ step: 'welcome', done: false })
    await app.quit()
  })

  test('settings saved before the Astra setting keep Astra on', async () => {
    const { data, projects } = scratch()
    const old = await Store.open({
      dataDir: data,
      projectsDir: projects,
      models: createModels({ credentials: new InMemoryCredentialStore() }),
      registry: createRegistry(),
      env: () => {
        throw new Error('no conversation runs here')
      },
    })
    // The settings document as the app writes it, read as a version before the Astra setting.
    const SettingsBeforeAstra = defineDoc<Partial<Settings>>({
      kind: 'm3d.settings',
      version: 1,
      scope: 'conversation',
      history: 'latest',
      fork: 'initial',
      initial: () => ({}),
      checkpointWhen: () => true,
    })
    await old.setSettings({})
    await old.harness.commit(async (tx) => {
      delete (await tx.doc(SettingsBeforeAstra, old.root.id)).astra
    }, BACKGROUND_CONTEXT)
    await old.close()

    const app = spawnSidecar(data, projects)
    await app.next()
    expect(((await app.call('state.get')) as AppState).settings.astra).toBe(true)
    await app.quit()
  })

  test('a draft saved before drafts had revisions gets one at start, so its send takes it away', async () => {
    const { data, projects } = scratch()
    const old = await Store.open({
      dataDir: data,
      projectsDir: projects,
      models: createModels({ credentials: new InMemoryCredentialStore() }),
      registry: createRegistry(),
      env: () => {
        throw new Error('no conversation runs here')
      },
    })
    // The drafts document as a store from before revisions holds it.
    const DraftsBeforeRevisions = defineDoc<{ drafts: Record<string, { text: string; attachments: string[] }> }>({
      kind: 'm3d.drafts',
      version: 1,
      scope: 'conversation',
      history: 'latest',
      fork: 'initial',
      initial: () => ({ drafts: {} }),
      checkpointWhen: () => true,
    })
    await old.harness.commit(async (tx) => {
      ;(await tx.doc(DraftsBeforeRevisions, old.root.id)).drafts.new = { text: 'A knob', attachments: [] }
    }, BACKGROUND_CONTEXT)
    await old.close()

    const app = spawnSidecar(data, projects)
    await app.next()
    const { drafts } = (await app.call('state.get')) as { drafts: Record<string, { text: string; attachments: string[]; rev?: number }> }
    expect(drafts.new).toEqual({ text: 'A knob', attachments: [], rev: expect.any(Number) })
    await app.call('chat.send', { key: 'new', rev: drafts.new?.rev })
    expect(((await app.call('state.get')) as { drafts: object }).drafts).toEqual({})
    await app.quit()
  })

  test('a store an earlier version left without seq and madeFor still saves drafts and makes projects', async () => {
    const { data, projects } = scratch()
    const old = await Store.open({
      dataDir: data,
      projectsDir: projects,
      models: createModels({ credentials: new InMemoryCredentialStore() }),
      registry: createRegistry(),
      env: () => {
        throw new Error('no conversation runs here')
      },
    })
    // The documents as an earlier version left them before its first draft save and its first start screen send.
    const ProjectsBefore = defineDoc<{ projects: never[]; madeFor?: Record<string, never> }>({
      kind: 'm3d.projects',
      version: 1,
      scope: 'conversation',
      history: 'latest',
      fork: 'initial',
      initial: () => ({ projects: [] }),
      checkpointWhen: () => true,
    })
    const DraftsBefore = defineDoc<{ drafts: Record<string, never>; seq?: number }>({
      kind: 'm3d.drafts',
      version: 1,
      scope: 'conversation',
      history: 'latest',
      fork: 'initial',
      initial: () => ({ drafts: {} }),
      checkpointWhen: () => true,
    })
    await old.harness.commit(async (tx) => {
      delete (await tx.doc(ProjectsBefore, old.root.id)).madeFor
      delete (await tx.doc(DraftsBefore, old.root.id)).seq
    }, BACKGROUND_CONTEXT)
    await old.close()

    const app = spawnSidecar(data, projects)
    await app.next()
    const { project } = await app.sendDraft('new', 'A knob')
    expect(((await app.call('state.get')) as AppState).projects.map((p) => p.id)).toEqual([project])
    await app.quit()
  })
})
