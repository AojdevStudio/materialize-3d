import { expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { fauxAssistantMessage, fauxProvider, fauxText } from '@earendil-works/pi-ai'
import { createRegistry } from '@earendil-works/pi-durable'
import { agentExtension, agentTools, NoProjectFolder, ProjectEnv, versionsJail } from '../src/agent'
import { Busy } from '../src/busy'
import { Chats } from '../src/chat'
import { Engines } from '../src/engines'
import { Host } from '../src/host'
import { inferenceModels, KeychainCredentials } from '../src/inference'
import { Store } from '../src/store'
import { eventually } from './sidecar'

const opening = { id: 'opening', label: 'Opening', path: ['opening'], unit: 'mm' as const, min: 20, max: 60, step: 1 }
const manifest = { version: 1, sizes: [opening] }

test('a size change never saved is a version before the next message lets the agent rewrite the part', async () => {
  const root = mkdtempSync(join(tmpdir(), 'review-g-chat-'))
  const data = join(root, 'state')
  const projects = join(root, 'projects')
  const project = 'hook'
  const folder = join(projects, project)
  mkdirSync(join(folder, '.m3d'), { recursive: true })
  mkdirSync(join(folder, 'build'), { recursive: true })
  writeFileSync(join(folder, '.m3d/project.json'), JSON.stringify({ title: 'Hook' }))
  writeFileSync(join(folder, 'params.json'), JSON.stringify({ opening: 36 }))
  writeFileSync(join(folder, 'sizes.json'), JSON.stringify(manifest))
  writeFileSync(join(folder, 'build/model.py'), 'pass\n')
  writeFileSync(join(folder, 'hook.stl'), 'INITIAL-36')

  const host = new Host(() => {})
  ;(host as unknown as { request: (method: string) => Promise<unknown> }).request = async (method) =>
    method === 'keychain.get' ? { secret: null } : null
  const credentials = new KeychainCredentials(host, async () => {})
  const models = inferenceModels(credentials)
  let turnNum = 0
  const faux = fauxProvider({ provider: 'faux', models: [{ id: 'faux-a' }] })
  faux.setResponses(
    Array.from({ length: 6 }, () => () => {
      turnNum++
      if (turnNum === 1) return fauxAssistantMessage(fauxText('Your hook is ready.'))
      writeFileSync(join(folder, 'params.json'), JSON.stringify({ opening: 50 }))
      writeFileSync(join(folder, 'hook.stl'), 'AGENT-50')
      writeFileSync(join(folder, 'build/model.py'), 'print("50")\n')
      return fauxAssistantMessage(fauxText('Widened to 50 mm.'))
    }),
  )
  models.setProvider(faux.provider)
  const registry = createRegistry()
  let store!: Store
  let chats!: Chats
  const tools = agentTools({
    host,
    projectOf: async (c) => store.projectOf(c),
    signedIn: async () => {},
    loginSaves: async () => 0,
    printer: async () => store.printer(),
    helperOf: async (c) => chats.helperOf(c),
    retired: async () => {},
  })
  const extension = agentExtension(tools)
  registry.install(extension)
  const engines = new Engines(tools, { folder: root, own: null })

  try {
    store = await Store.open({
      dataDir: data,
      projectsDir: projects,
      models,
      registry,
      env: ({ cwd }) => {
        if (cwd === undefined) throw new NoProjectFolder()
        return new ProjectEnv({ cwd })
      },
    })
    const busy = new Busy(host)
    chats = new Chats({ store, models, extension, engines, version: '1.0.0', busy, emit: () => {} })
    await store.importLegacy([{ id: project, title: 'Hook', createdMs: 0, entries: [] }])
    await chats.setRoles(project, { lead: { provider: 'faux', modelId: 'faux-a' } })
    await busy.watch(store.harness)
    await chats.reconcile()

    const rev1 = await store.setDraft(project, { text: 'Make a 36 mm hook', attachments: [] })
    await chats.send(project, rev1, undefined, 'manifold')
    await eventually('turn 1 idle', async () => !(await chats.open(project)).running, 10_000)

    writeFileSync(join(folder, 'params.json'), JSON.stringify({ opening: 38 }))
    writeFileSync(join(folder, 'hook.stl'), 'LOCAL-38')
    writeFileSync(join(folder, '.m3d/resized'), '')
    const unsaved = await chats.listVersions(project)
    expect(unsaved.unsaved).toBe(true)
    expect(readFileSync(join(folder, 'hook.stl'), 'utf8')).toBe('LOCAL-38')

    const rev2 = await store.setDraft(project, { text: 'Add a fillet', attachments: [] })
    await chats.send(project, rev2, undefined, 'manifold')
    await eventually('turn 2 idle', async () => !(await chats.open(project)).running, 10_000)
    const after2 = await chats.listVersions(project)
    const recovered = after2.versions.some((v) => {
      const p = join(folder, `.m3d/versions/v${v.number}/files/hook.stl`)
      return existsSync(p) && readFileSync(p, 'utf8') === 'LOCAL-38'
    })
    expect(recovered).toBe(true)
    expect(after2.versions.map((v) => v.source)).toEqual(['initial', 'sizes', 'turn'])

    const restored = await chats.restoreVersion(project, 1)
    expect(restored.ok).toBe(true)
    expect((await chats.listVersions(project)).current).toBe(1)

    busy.close()
    await chats.close()
    await store.close()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}, 45_000)

test('what a stopped turn left is a version before the next message', async () => {
  const root = mkdtempSync(join(tmpdir(), 'review-g-stop-'))
  const data = join(root, 'state')
  const projects = join(root, 'projects')
  const project = 'hook'
  const folder = join(projects, project)
  const releaseFlag = join(root, 'release')
  mkdirSync(join(folder, '.m3d'), { recursive: true })
  mkdirSync(join(folder, 'build'), { recursive: true })
  writeFileSync(join(folder, '.m3d/project.json'), JSON.stringify({ title: 'Hook' }))
  writeFileSync(join(folder, 'params.json'), JSON.stringify({ opening: 36 }))
  writeFileSync(join(folder, 'sizes.json'), JSON.stringify(manifest))
  writeFileSync(join(folder, 'build/model.py'), 'pass\n')
  writeFileSync(join(folder, 'hook.stl'), 'INITIAL-36')

  const host = new Host(() => {})
  ;(host as unknown as { request: (method: string) => Promise<unknown> }).request = async (method) =>
    method === 'keychain.get' ? { secret: null } : null
  const credentials = new KeychainCredentials(host, async () => {})
  const models = inferenceModels(credentials)
  let turnNum = 0
  const faux = fauxProvider({ provider: 'faux', models: [{ id: 'faux-a' }] })
  faux.setResponses(
    Array.from({ length: 6 }, () => async () => {
      turnNum++
      if (turnNum === 1) return fauxAssistantMessage(fauxText('Your hook is ready.'))
      writeFileSync(join(folder, 'hook.stl'), 'HALF-CHANGED')
      writeFileSync(join(folder, 'params.json'), JSON.stringify({ opening: 41 }))
      const started = Date.now()
      while (!existsSync(releaseFlag) && Date.now() - started < 8_000) await Bun.sleep(40)
      return fauxAssistantMessage(fauxText('Stopped or finished.'))
    }),
  )
  models.setProvider(faux.provider)
  const registry = createRegistry()
  let store!: Store
  let chats!: Chats
  const tools = agentTools({
    host,
    projectOf: async (c) => store.projectOf(c),
    signedIn: async () => {},
    loginSaves: async () => 0,
    printer: async () => store.printer(),
    helperOf: async (c) => chats.helperOf(c),
    retired: async () => {},
  })
  const extension = agentExtension(tools)
  registry.install(extension)
  const engines = new Engines(tools, { folder: root, own: null })

  try {
    store = await Store.open({
      dataDir: data,
      projectsDir: projects,
      models,
      registry,
      env: ({ cwd }) => {
        if (cwd === undefined) throw new NoProjectFolder()
        return new ProjectEnv({ cwd })
      },
    })
    const busy = new Busy(host)
    chats = new Chats({ store, models, extension, engines, version: '1.0.0', busy, emit: () => {} })
    await store.importLegacy([{ id: project, title: 'Hook', createdMs: 0, entries: [] }])
    await chats.setRoles(project, { lead: { provider: 'faux', modelId: 'faux-a' } })
    await busy.watch(store.harness)
    await chats.reconcile()

    const rev1 = await store.setDraft(project, { text: 'Make a 36 mm hook', attachments: [] })
    await chats.send(project, rev1, undefined, 'manifold')
    await eventually('turn 1 idle', async () => !(await chats.open(project)).running, 10_000)
    expect((await chats.listVersions(project)).versions).toHaveLength(1)

    const rev2 = await store.setDraft(project, { text: 'Make it taller', attachments: [] })
    await chats.send(project, rev2, undefined, 'manifold')
    await eventually('half change landed', async () => readFileSync(join(folder, 'hook.stl'), 'utf8') === 'HALF-CHANGED', 10_000)
    await chats.stop(project)
    writeFileSync(releaseFlag, '')
    await eventually('stopped idle', async () => !(await chats.open(project)).running, 10_000)
    expect((await chats.listVersions(project)).unsaved).toBe(true)
    const rev3 = await store.setDraft(project, { text: 'Start over', attachments: [] })
    await chats.send(project, rev3, undefined, 'manifold')
    const view = await chats.listVersions(project)
    const kept = view.versions.map((v) => readFileSync(join(folder, `.m3d/versions/v${v.number}/files/hook.stl`), 'utf8'))
    expect(kept).toContain('HALF-CHANGED')

    busy.close()
    await chats.close()
    await store.close()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}, 30_000)

test('the agent cannot reach or change a saved version', async () => {
  const folder = realpathSync.native(mkdtempSync(join(tmpdir(), 'versions-jail-')))
  try {
    const saved = join(folder, '.m3d/versions/blobs/a')
    mkdirSync(join(folder, '.m3d/versions/blobs'), { recursive: true })
    mkdirSync(join(folder, '.m3d/ops'))
    writeFileSync(saved, 'SAVED', { mode: 0o444 })
    const env = new ProjectEnv({ cwd: folder })
    for (const path of ['.m3d/versions/blobs/a', '.m3d/versions', '.M3D/Versions/new', 'build/../.m3d/versions/x']) {
      expect(await env.absolutePath(path, BACKGROUND_CONTEXT)).toMatchObject({ ok: false })
    }
    for (const path of ['.m3d/m3d.py', 'hook.stl', '.m3d/versions-notes']) {
      expect(await env.absolutePath(path, BACKGROUND_CONTEXT)).toMatchObject({ ok: true })
    }
    if (process.platform !== 'darwin') return
    const script = 'chmod 644 .m3d/versions/blobs/a; echo BAD > .m3d/versions/blobs/a; rm -rf .m3d/versions; mv .m3d gone; echo ok > .m3d/ops/log; echo ok > hook.stl'
    Bun.spawnSync([...versionsJail(folder), '/bin/sh', '-c', script], { cwd: folder })
    expect(readFileSync(saved, 'utf8')).toBe('SAVED')
    expect(readFileSync(join(folder, '.m3d/ops/log'), 'utf8')).toBe('ok\n')
    expect(readFileSync(join(folder, 'hook.stl'), 'utf8')).toBe('ok\n')
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})

test('a message refused while the first turn builds saves nothing half built', async () => {
  const root = mkdtempSync(join(tmpdir(), 'review-g-running-initial-'))
  const data = join(root, 'state')
  const projects = join(root, 'projects')
  const project = 'hook'
  const folder = join(projects, project)
  const releaseFlag = join(root, 'release')
  mkdirSync(join(folder, '.m3d'), { recursive: true })
  mkdirSync(join(folder, 'build'), { recursive: true })
  writeFileSync(join(folder, '.m3d/project.json'), JSON.stringify({ title: 'Hook' }))
  writeFileSync(join(folder, 'params.json'), JSON.stringify({ opening: 36 }))
  writeFileSync(join(folder, 'sizes.json'), JSON.stringify(manifest))
  writeFileSync(join(folder, 'build/model.py'), 'pass\n')

  const host = new Host(() => {})
  ;(host as unknown as { request: (method: string) => Promise<unknown> }).request = async (method) =>
    method === 'keychain.get' ? { secret: null } : null
  const credentials = new KeychainCredentials(host, async () => {})
  const models = inferenceModels(credentials)
  const faux = fauxProvider({ provider: 'faux', models: [{ id: 'faux-a' }] })
  faux.setResponses([async () => {
    writeFileSync(join(folder, 'hook.stl'), 'HALF-BUILT')
    writeFileSync(join(folder, 'params.json'), JSON.stringify({ opening: 41 }))
    const started = Date.now()
    while (!existsSync(releaseFlag) && Date.now() - started < 8_000) await Bun.sleep(40)
    return fauxAssistantMessage(fauxText('Finished.'))
  }])
  models.setProvider(faux.provider)
  const registry = createRegistry()
  let store!: Store
  let chats!: Chats
  const tools = agentTools({
    host,
    projectOf: async (c) => store.projectOf(c),
    signedIn: async () => {},
    loginSaves: async () => 0,
    printer: async () => store.printer(),
    helperOf: async (c) => chats.helperOf(c),
    retired: async () => {},
  })
  const extension = agentExtension(tools)
  registry.install(extension)
  const engines = new Engines(tools, { folder: root, own: null })
  try {
    store = await Store.open({
      dataDir: data,
      projectsDir: projects,
      models,
      registry,
      env: ({ cwd }) => {
        if (cwd === undefined) throw new NoProjectFolder()
        return new ProjectEnv({ cwd })
      },
    })
    const busy = new Busy(host)
    chats = new Chats({ store, models, extension, engines, version: '1.0.0', busy, emit: () => {} })
    await store.importLegacy([{ id: project, title: 'Hook', createdMs: 0, entries: [] }])
    await chats.setRoles(project, { lead: { provider: 'faux', modelId: 'faux-a' } })
    await busy.watch(store.harness)
    await chats.reconcile()

    const rev1 = await store.setDraft(project, { text: 'Make a hook', attachments: [] })
    await chats.send(project, rev1, undefined, 'manifold')
    await eventually('half-built mesh landed', async () => existsSync(join(folder, 'hook.stl')), 10_000)
    expect((await chats.listVersions(project)).versions).toHaveLength(0)

    const rev2 = await store.setDraft(project, { text: 'This must wait', attachments: [] })
    let refusal = ''
    try {
      await chats.send(project, rev2, undefined, 'manifold')
    } catch (error) {
      refusal = error instanceof Error ? error.message : String(error)
    }
    const view = await chats.listVersions(project)
    expect(refusal).toContain('still working')
    expect(view.versions).toEqual([])

    writeFileSync(releaseFlag, '')
    await eventually('turn idle', async () => !(await chats.open(project)).running, 10_000)
    busy.close()
    await chats.close()
    await store.close()
  } finally {
    writeFileSync(releaseFlag, '')
    rmSync(root, { recursive: true, force: true })
  }
}, 30_000)
