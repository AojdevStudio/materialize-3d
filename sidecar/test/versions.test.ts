import { expect, test } from 'bun:test'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from '@earendil-works/pi-ai'
import { createRegistry } from '@earendil-works/pi-durable'
import { agentExtension, agentTools, NoProjectFolder, ProjectEnv } from '../src/agent'
import { Busy } from '../src/busy'
import { Chats } from '../src/chat'
import { Engines } from '../src/engines'
import { folderSummary, modelFiles } from '../src/folder'
import { Host } from '../src/host'
import { inferenceModels, KeychainCredentials } from '../src/inference'
import type { Project, RestoreVersionResult, SaveVersionResult, VersionsView } from '../src/protocol'
import { Store } from '../src/store'
import {
  isVersionFile,
  labelFromPrompt,
  labelFromSizeChanges,
  readVersions,
  restoreNote,
  restoreVersion,
  saveVersion,
  sweepVersions,
} from '../src/versions'
import { eventually, spawnSidecar } from './sidecar'

const opening = { id: 'opening', label: 'Opening', path: ['opening'], unit: 'mm' as const, min: 20, max: 60, step: 1 }
const manifest = { version: 1, sizes: [opening] }

function makeProject(id = 'hook'): Project {
  return {
    id,
    conversation: 1,
    title: 'Headphone hook',
    createdMs: 1000,
    model: { provider: 'faux', modelId: 'faux-a' },
    helper: null,
    roles: 0,
    engine: 'manifold',
  }
}

function setupDesign() {
  const root = mkdtempSync(join(tmpdir(), 'versions-'))
  const data = join(root, 'state')
  const projects = join(root, 'projects')
  const project = 'hook'
  const folder = join(projects, project)
  mkdirSync(join(folder, '.m3d'), { recursive: true })
  mkdirSync(join(folder, 'build'), { recursive: true })
  mkdirSync(join(folder, 'refs'), { recursive: true })
  mkdirSync(join(folder, 'print'), { recursive: true })
  writeFileSync(join(folder, '.m3d/project.json'), JSON.stringify({ title: 'Headphone hook' }))
  writeFileSync(join(folder, 'refs/photo.png'), 'USER-REFERENCE-PHOTO')
  writeFileSync(join(folder, 'params.json'), JSON.stringify({ opening: 36 }, null, 2) + '\n')
  writeFileSync(join(folder, 'sizes.json'), JSON.stringify(manifest))
  writeFileSync(join(folder, 'build/model.py'), 'print("v1")\n')
  writeFileSync(join(folder, 'build/preview.png'), Buffer.from('89504e470d0a1a0a0000000d', 'hex'))
  writeFileSync(join(folder, 'guide.html'), '<h1>Guide 36 mm</h1>')
  writeFileSync(join(folder, 'drawing.html'), '<h1>Drawing 36 mm</h1>')
  writeFileSync(join(folder, 'hook.stl'), 'STL-36-MM')
  writeFileSync(join(folder, 'print/hook.3mf'), '3MF-36-MM')
  // Set explicit timestamps: hook.stl at T=1000s, print/hook.3mf at T=1005s (up to date for v1).
  utimesSync(join(folder, 'hook.stl'), 1_700_000_000, 1_700_000_000)
  utimesSync(join(folder, 'print/hook.3mf'), 1_700_000_005, 1_700_000_005)
  utimesSync(join(folder, 'guide.html'), 1_700_000_003, 1_700_000_003)
  return { root, data, projects, project, folder }
}

test('naming helpers use the person’s own words and changed sizes', () => {
  expect(labelFromPrompt('Make it wide enough for two pairs')).toBe('Make it wide enough for two pairs')
  expect(labelFromPrompt('  "A hook that screws under my desk and holds my headphones. The headband is about 30 mm wide."  ')).toBe(
    'A hook that screws under my desk…',
  )
  expect(
    labelFromSizeChanges(
      [{ id: 'opening', label: 'Opening', value: 36, unit: 'mm', path: ['opening'] }],
      [{ id: 'opening', label: 'Opening', value: 38, unit: 'mm', path: ['opening'] }],
    ),
  ).toBe('Opening, 36 to 38 mm')
  expect(
    labelFromSizeChanges(
      [
        { id: 'opening', label: 'Opening', value: 36, unit: 'mm', path: ['opening'] },
        { id: 'depth', label: 'Hook depth', value: 40, unit: 'mm', path: ['depth'] },
      ],
      [
        { id: 'opening', label: 'Opening', value: 38, unit: 'mm', path: ['opening'] },
        { id: 'depth', label: 'Hook depth', value: 44, unit: 'mm', path: ['depth'] },
      ],
    ),
  ).toBe('Opening 38 mm, Hook depth 44 mm')
})

test('saved versions exclude refs/, resist in-place overwrites on live files, deduplicate identical saves, and hide from folderSummary/modelFiles', () => {
  const { root, projects, folder } = setupDesign()
  const proj = makeProject()
  try {
    expect(isVersionFile('refs/photo.png')).toBe(false)
    expect(isVersionFile('.m3d/versions/v1/files/hook.stl')).toBe(false)
    expect(isVersionFile('hook.stl')).toBe(true)
    expect(isVersionFile('print/hook.3mf')).toBe(true)
    expect(isVersionFile('build/preview.png')).toBe(true)
    expect(isVersionFile('guide.html')).toBe(true)
    expect(isVersionFile('drawing.html')).toBe(true)
    expect(isVersionFile('params.json')).toBe(true)
    expect(isVersionFile('sizes.json')).toBe(true)
    expect(isVersionFile('helper.scad')).toBe(true)
    expect(isVersionFile('helper.py')).toBe(true)
    expect(isVersionFile('notes.txt')).toBe(false)

    const s1 = saveVersion(projects, proj, { source: 'turn', prompt: 'Under-desk hook for 36 mm headband' })
    expect(s1.ok).toBe(true)
    if (!s1.ok) return
    expect(s1.created).toBe(true)
    expect(s1.version.number).toBe(1)
    expect(s1.version.hasPrint).toBe(true)
    expect(s1.version.printOutdated).toBe(false)
    // refs/ is never copied into a saved version.
    expect(existsSync(join(folder, '.m3d/versions/v1/files/refs'))).toBe(false)
    expect(existsSync(join(folder, '.m3d/versions/v1/files/hook.stl'))).toBe(true)

    // Saving the exact same part twice makes no new version (even if mtime changes).
    utimesSync(join(folder, 'hook.stl'), 1_700_000_010, 1_700_000_010)
    const dup = saveVersion(projects, proj, { source: 'sizes' })
    expect(dup.ok).toBe(true)
    if (!dup.ok) return
    expect(dup.created).toBe(false)
    expect(dup.view.versions).toHaveLength(1)

    // A later write IN PLACE to the live file cannot mutate the saved version!
    const livePath = join(folder, 'hook.stl')
    const savedPath = join(folder, '.m3d/versions/v1/files/hook.stl')
    const liveIno = lstatSync(livePath).ino
    const savedIno = lstatSync(savedPath).ino
    expect(liveIno).not.toBe(savedIno)
    expect(lstatSync(savedPath).mode & 0o777).toBe(0o444)

    writeFileSync(livePath, 'OVERWRITTEN-IN-PLACE-50MM')
    expect(readFileSync(livePath, 'utf8')).toBe('OVERWRITTEN-IN-PLACE-50MM')
    expect(readFileSync(savedPath, 'utf8')).toBe('STL-36-MM')

    // folderSummary and modelFiles never count or list old versions inside .m3d/versions/.
    const summary = folderSummary(folder)
    expect(summary.parts).toBe(2) // hook.stl + print/hook.3mf
    expect(summary.printFiles).toBe(1)
    const models = modelFiles({ real: realpathSync.native(folder) })
    expect(models.map((m) => m.rel).sort()).toEqual(['hook.stl', 'print/hook.3mf'])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('going back saves unsaved live work first, keeps refs/, restores exact file times for madeBefore, and leaves a restore note', () => {
  const { root, projects, folder } = setupDesign()
  const proj = makeProject()
  try {
    // Save Version 1 (36 mm, valid print file: 3mf at +5s after stl).
    const v1 = saveVersion(projects, proj, { source: 'initial', prompt: '36 mm hook' })
    expect(v1.ok && v1.created).toBe(true)

    // Simulate a local edit to 38 mm without pressing Save (outdating print/hook.3mf by 30s), plus a new user ref photo.
    writeFileSync(join(folder, 'params.json'), JSON.stringify({ opening: 38 }, null, 2) + '\n')
    writeFileSync(join(folder, 'hook.stl'), 'STL-38-MM')
    utimesSync(join(folder, 'hook.stl'), 1_700_000_040, 1_700_000_040)
    writeFileSync(join(folder, 'refs/second-photo.png'), 'KEEP-ME')
    writeFileSync(join(folder, 'extra-v2.stl'), 'ONLY-IN-V2')
    utimesSync(join(folder, 'extra-v2.stl'), 1_700_000_040, 1_700_000_040)

    const beforeRestore = readVersions(projects, proj.id)
    expect(beforeRestore.unsaved).toBe(true)
    expect(beforeRestore.versions).toHaveLength(1)

    // Go back to Version 1: must first save the unsaved 38 mm work as Version 2, then restore Version 1!
    const back = restoreVersion(projects, proj, 1)
    expect(back.ok).toBe(true)
    if (!back.ok) return
    expect(back.savedBefore?.number).toBe(2)
    expect(back.restored.number).toBe(1)
    expect(back.view.current).toBe(1)
    expect(back.view.unsaved).toBe(false)
    expect(back.view.versions).toHaveLength(2)

    // Live files now match Version 1; extra-v2.stl is gone from live (kept in v2); refs/ are untouched!
    expect(readFileSync(join(folder, 'hook.stl'), 'utf8')).toBe('STL-36-MM')
    expect(JSON.parse(readFileSync(join(folder, 'params.json'), 'utf8'))).toEqual({ opening: 36 })
    expect(existsSync(join(folder, 'extra-v2.stl'))).toBe(false)
    expect(readFileSync(join(folder, 'refs/photo.png'), 'utf8')).toBe('USER-REFERENCE-PHOTO')
    expect(readFileSync(join(folder, 'refs/second-photo.png'), 'utf8')).toBe('KEEP-ME')

    // Restored live files are writable and on distinct inodes from saved blobs.
    expect(lstatSync(join(folder, 'hook.stl')).mode & 0o600).toBe(0o600)
    expect(lstatSync(join(folder, 'hook.stl')).ino).not.toBe(lstatSync(join(folder, '.m3d/versions/v1/files/hook.stl')).ino)

    // Print file rule (madeBefore): on v1, print/hook.3mf (1005) is NOT madeBefore hook.stl (1000).
    const v1StlMs = statSync(join(folder, 'hook.stl')).mtimeMs
    const v1PrintMs = statSync(join(folder, 'print/hook.3mf')).mtimeMs
    expect(v1PrintMs + 2_000 < v1StlMs).toBe(false)

    // Restore note is ready for the agent's next message.
    const note = restoreNote(projects, proj)
    expect(note).toContain('Version 1')
    expect(note).toContain('opening=36 mm')

    // Now go forward to Version 2 (the auto-saved 38 mm version): extra-v2.stl returns, and madeBefore IS true (print outdated)!
    const forward = restoreVersion(projects, proj, 2)
    expect(forward.ok).toBe(true)
    if (!forward.ok) return
    expect(forward.savedBefore).toBeUndefined()
    expect(readFileSync(join(folder, 'hook.stl'), 'utf8')).toBe('STL-38-MM')
    expect(readFileSync(join(folder, 'extra-v2.stl'), 'utf8')).toBe('ONLY-IN-V2')
    const v2StlMs = statSync(join(folder, 'hook.stl')).mtimeMs
    const v2PrintMs = statSync(join(folder, 'print/hook.3mf')).mtimeMs
    expect(v2PrintMs + 2_000 < v2StlMs).toBe(true)

    // Restoring Version 2 again when already on Version 2 is an idempotent no-op.
    const again = restoreVersion(projects, proj, 2)
    expect(again.ok).toBe(true)
    if (!again.ok) return
    expect(again.savedBefore).toBeUndefined()
    expect(again.view.versions).toHaveLength(2)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('crash recovery sweeps partial .tmp-* staging entries while keeping complete versions intact and recovering missing current.json', () => {
  const { root, projects, folder } = setupDesign()
  const proj = makeProject()
  try {
    const v1 = saveVersion(projects, proj, { source: 'initial' })
    expect(v1.ok).toBe(true)
    // Simulate a crash mid-save leaving .tmp-v-* and .tmp-blob-* and deleting current.json.
    const versionsRoot = join(folder, '.m3d/versions')
    mkdirSync(join(versionsRoot, '.tmp-v-crashed/files'), { recursive: true })
    writeFileSync(join(versionsRoot, '.tmp-v-crashed/files/hook.stl'), 'PARTIAL')
    writeFileSync(join(versionsRoot, '.tmp-blob-crashed'), 'PARTIAL-BLOB')
    rmSync(join(versionsRoot, 'current.json'))

    // Even before sweep, readers ignore .tmp-* and recover current=1 by fingerprint!
    const viewBeforeSweep = readVersions(projects, proj.id)
    expect(viewBeforeSweep.versions).toHaveLength(1)
    expect(viewBeforeSweep.current).toBe(1)
    expect(viewBeforeSweep.unsaved).toBe(false)

    // Startup sweep removes .tmp-* without touching v1 or blobs.
    sweepVersions(projects)
    expect(readdirSync(versionsRoot).some((name) => name.startsWith('.tmp-'))).toBe(false)
    expect(existsSync(join(versionsRoot, 'v1/manifest.json'))).toBe(true)
    expect(readFileSync(join(versionsRoot, 'v1/files/hook.stl'), 'utf8')).toBe('STL-36-MM')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('20 versions of a normal design deduplicate unchanged files and measure real disk cost', () => {
  const root = mkdtempSync(join(tmpdir(), 'versions-disk-'))
  const projects = join(root, 'projects')
  const folder = join(projects, 'hook')
  const proj = makeProject()
  try {
    mkdirSync(join(folder, '.m3d'), { recursive: true })
    mkdirSync(join(folder, 'build'), { recursive: true })
    // Realistic sizes: 120 KB STL, 80 KB 3MF, 45 KB guide.html, 25 KB preview.png, 4 KB model.py.
    const guide = Buffer.alloc(45 * 1024, 65)
    const modelPy = Buffer.alloc(4 * 1024, 66)
    const preview = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(25 * 1024, 67)])
    const print3mf = Buffer.alloc(80 * 1024, 68)
    writeFileSync(join(folder, 'guide.html'), guide)
    writeFileSync(join(folder, 'build/model.py'), modelPy)
    writeFileSync(join(folder, 'build/preview.png'), preview)
    writeFileSync(join(folder, 'print/hook.3mf').replace('/print/', '/'), print3mf)
    writeFileSync(join(folder, 'sizes.json'), JSON.stringify(manifest))

    for (let i = 1; i <= 20; i++) {
      const openingVal = 20 + i
      writeFileSync(join(folder, 'params.json'), JSON.stringify({ opening: openingVal }, null, 2) + '\n')
      // Each version changes hook.stl (120 KB unique bytes) and params.json; guide, 3mf, preview, model.py stay identical.
      const stl = Buffer.alloc(120 * 1024, i)
      writeFileSync(join(folder, 'hook.stl'), stl)
      const res = saveVersion(projects, proj, { source: 'sizes' })
      expect(res.ok && res.created).toBe(true)
    }

    const view = readVersions(projects, proj.id)
    expect(view.versions).toHaveLength(20)
    // Shared unchanged files (guide, model.py, preview, 3mf, sizes.json) must share single blob inodes across all 20 versions.
    const guideIno1 = lstatSync(join(folder, '.m3d/versions/v1/files/guide.html')).ino
    const guideIno20 = lstatSync(join(folder, '.m3d/versions/v20/files/guide.html')).ino
    expect(guideIno1).toBe(guideIno20)
    expect(lstatSync(join(folder, '.m3d/versions/v1/files/guide.html')).nlink).toBe(21) // 1 blob + 20 version links

    // Logical total of 20 naive copies would be ~20 * 274 KB = ~5.48 MB; deduplicated blobs are ~20*120 KB + 154 KB = ~2.55 MB.
    const blobsDir = join(folder, '.m3d/versions/blobs')
    const blobBytes = readdirSync(blobsDir).reduce((sum, name) => sum + lstatSync(join(blobsDir, name)).size, 0)
    const naiveBytes = 20 * (120 + 80 + 45 + 25 + 4) * 1024
    expect(blobBytes).toBeLessThan(naiveBytes * 0.55)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('sidecar turn end saves a version only when the part changed, names it from the prompt, skips talk-only turns, and delivers restore note once', async () => {
  const root = mkdtempSync(join(tmpdir(), 'versions-chat-'))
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
  const seenPrompts: string[] = []
  let turnNum = 0
  const faux = fauxProvider({ provider: 'faux', models: [{ id: 'faux-a' }] })
  faux.setResponses(
    Array.from({ length: 10 }, () => (ctx) => {
      const lastUser = [...ctx.messages].reverse().find((m) => m.role === 'user')
      const text =
        typeof lastUser?.content === 'string'
          ? lastUser.content
          : Array.isArray(lastUser?.content)
            ? lastUser.content.map((c) => (c.type === 'text' ? c.text : '')).join('')
            : ''
      if (!ctx.messages.some((m) => m.role === 'toolResult') || seenPrompts[seenPrompts.length - 1] !== text) {
        seenPrompts.push(text)
      }
      turnNum++
      if (turnNum === 1) {
        // Turn 1: talk-only (no files changed) -> must NOT create a new version.
        return fauxAssistantMessage(fauxText('Sure, I can help with that.'))
      }
      if (turnNum === 2) {
        // Turn 2: modifies hook.stl and params.json -> creates Version 2.
        writeFileSync(join(folder, 'params.json'), JSON.stringify({ opening: 50 }))
        writeFileSync(join(folder, 'hook.stl'), 'TURN2-50')
        return fauxAssistantMessage(fauxText('Widened the opening to 50 mm.'))
      }
      // Turn 3+: talk-only after restore -> verifies restore note was delivered once and cleared.
      return fauxAssistantMessage(fauxText('Got it, working from the restored design.'))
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
    const emitted: unknown[] = []
    chats = new Chats({ store, models, extension, engines, version: '1.0.0', busy, emit: (e) => emitted.push(e) })
    await store.importLegacy([{ id: project, title: 'Hook', createdMs: 0, entries: [] }])
    await chats.setRoles(project, { lead: { provider: 'faux', modelId: 'faux-a' } })
    await busy.watch(store.harness)
    await chats.reconcile()

    // Pre-feature design gets no versions at startup; gets Version 1 lazily on first listVersions!
    expect(existsSync(join(folder, '.m3d/versions'))).toBe(false)
    const vInit = await chats.listVersions(project)
    expect(vInit.versions).toHaveLength(1)
    expect(vInit.current).toBe(1)

    // Turn 1: talk-only -> still 1 version.
    const rev1 = await store.setDraft(project, { text: 'What filament should I use?', attachments: [] })
    await chats.send(project, rev1, undefined, 'manifold')
    await eventually('turn 1 idle', async () => !(await chats.open(project)).running, 10_000)
    expect((await chats.listVersions(project)).versions).toHaveLength(1)

    // Turn 2: modifies the part -> Version 2 named from the user's message with assistantEntryId!
    const rev2 = await store.setDraft(project, { text: 'Make it wide enough for two pairs', attachments: [] })
    await chats.send(project, rev2, undefined, 'manifold')
    await eventually('turn 2 idle', async () => !(await chats.open(project)).running, 10_000)
    const afterTurn2 = await chats.listVersions(project)
    expect(afterTurn2.versions).toHaveLength(2)
    expect(afterTurn2.current).toBe(2)
    expect(afterTurn2.versions[1]?.label).toBe('Make it wide enough for two pairs')
    expect(afterTurn2.versions[1]?.prompt).toBe('Make it wide enough for two pairs')
    expect(afterTurn2.versions[1]?.assistantEntryId).toBeGreaterThan(0)

    // Restore Version 1 via Chats.
    const restored = await chats.restoreVersion(project, 1)
    expect(restored.ok).toBe(true)
    expect(readFileSync(join(folder, 'hook.stl'), 'utf8')).toBe('INITIAL-36')

    // Turn 3: agent receives the restore note ONCE.
    const rev3 = await store.setDraft(project, { text: 'Add a fillet', attachments: [] })
    await chats.send(project, rev3, undefined, 'manifold')
    await eventually('turn 3 idle', async () => !(await chats.open(project)).running, 10_000)
    expect(seenPrompts.at(-1)).toContain('The person went back to Version 1')

    // Turn 4: restore note is NOT repeated.
    const rev4 = await store.setDraft(project, { text: 'Check the wall', attachments: [] })
    await chats.send(project, rev4, undefined, 'manifold')
    await eventually('turn 4 idle', async () => !(await chats.open(project)).running, 10_000)
    expect(seenPrompts.at(-1)).not.toContain('The person went back to Version')

    busy.close()
    await chats.close()
    await store.close()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}, 45_000)

test('versions.save and versions.restore refuse while a size rebuild or chat turn is active', async () => {
  const { root, data, projects, project, folder } = setupDesign()
  const started = join(root, 'started')
  writeFileSync(
    join(root, 'uv'),
    `#!/bin/sh
touch "${started}"
exec sleep 120
`,
    { mode: 0o755 },
  )
  const app = spawnSidecar(data, projects, new Map(), { env: { PATH: `${root}:${process.env.PATH}` } })
  try {
    // First list creates Version 1 lazily.
    const list1 = (await app.call('versions.list', { project })) as VersionsView
    expect(list1.versions).toHaveLength(1)

    // Start a blocking sizes.apply rebuild.
    app.send({ kind: 'call', id: 777, method: 'sizes.apply', params: { project, values: { opening: 38 } } })
    await eventually('rebuild started', () => existsSync(started), 10_000)

    const saveDuringRebuild = (await app.call('versions.save', { project, source: 'sizes' })) as SaveVersionResult
    expect(saveDuringRebuild).toEqual({ ok: false, reason: 'This design is busy. Try again when it finishes.' })

    const restoreDuringRebuild = (await app.call('versions.restore', { project, version: 1 })) as RestoreVersionResult
    expect(restoreDuringRebuild).toEqual({ ok: false, reason: 'This design is busy. Try again when it finishes.' })

    await app.call('chat.stop', { project })
    let msg = await app.next()
    while (msg?.kind === 'event') msg = await app.next()
    expect(msg).toMatchObject({ id: 777, value: { ok: false, reason: 'The rebuild stopped.' } })
  } finally {
    await app.quit()
    rmSync(root, { recursive: true, force: true })
  }
}, 45_000)
