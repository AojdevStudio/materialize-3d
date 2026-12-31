import { expect, test } from 'bun:test'
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from '@earendil-works/pi-ai'
import { createRegistry } from '@earendil-works/pi-durable'
import { agentExtension, agentTools, NoProjectFolder, ProjectEnv } from '../src/agent'
import { Busy } from '../src/busy'
import { Chats } from '../src/chat'
import { Engines } from '../src/engines'
import { Host } from '../src/host'
import { inferenceModels, KeychainCredentials } from '../src/inference'
import { sizeNote } from '../src/rebuild'
import { Store } from '../src/store'
import { eventually, spawnSidecar } from './sidecar'

const opening = { id: 'opening', label: 'Opening', path: ['hook', 'gap.mm'], unit: 'mm', min: 20, max: 60, step: 0.1, points: [[0, 0, 0], [36, 0, 0]] }
const manifest = { version: 1, sizes: [opening] }
const params = { hook: { 'gap.mm': 36, thickness: 4 } }

function design() {
  const root = mkdtempSync(join(tmpdir(), 'sizes-'))
  const data = join(root, 'state')
  const projects = join(root, 'projects')
  const project = 'hook'
  const folder = join(projects, project)
  mkdirSync(join(folder, '.m3d'), { recursive: true })
  writeFileSync(join(folder, '.m3d/project.json'), JSON.stringify({ title: 'Hook' }))
  mkdirSync(join(folder, 'build'))
  writeFileSync(join(folder, 'build/model.py'), '')
  writeFileSync(join(folder, 'params.json'), JSON.stringify(params))
  return { data, projects, project, folder, root }
}

test('sizes.get reads nested numbers, ignores unknown extra keys, keeps in-range off-step values usable, and declines invalid or linked inputs with clear reasons', async () => {
  const { data, projects, project, folder, root } = design()
  const app = spawnSidecar(data, projects)
  const get = () => app.call('sizes.get', { project })
  const file = join(folder, 'sizes.json')
  try {
    expect(await get()).toEqual({ sizes: [], reason: 'This design has no adjustable sizes.' })
    writeFileSync(file, '{')
    expect(await get()).toEqual({ sizes: [], reason: 'The sizes could not be read from sizes.json and params.json.' })
    for (const [bad, reason] of [
      [{ version: 2, sizes: [opening] }, 'The size definitions in sizes.json are invalid.'],
      [{ sizes: [opening, { ...opening, id: 'other' }] }, 'Each size needs its own number and a valid range and step.'],
      [{ sizes: [opening, { ...opening, path: ['hook', 'thickness'] }] }, 'Each size needs its own number and a valid range and step.'],
      [{ sizes: [{ ...opening, min: 37 }] }, 'Each size needs its own number and a valid range and step.'],
      [{ sizes: [{ ...opening, step: 0 }] }, 'The size definitions in sizes.json are invalid.'],
      [{ sizes: [{ ...opening, points: [[1, 2]] }] }, 'The size definitions in sizes.json are invalid.'],
      [{ sizes: [{ ...opening, unit: 'inch' }] }, 'The size definitions in sizes.json are invalid.'],
    ] as const) {
      writeFileSync(file, JSON.stringify({ ...manifest, ...bad }))
      expect(await get()).toEqual({ sizes: [], reason })
    }
    // Prototype-polluting keys are refused even when present as own keys in params.json.
    writeFileSync(join(folder, 'params.json'), '{"__proto__": 36}')
    writeFileSync(file, JSON.stringify({ version: 1, sizes: [{ ...opening, path: ['__proto__'], points: undefined }] }))
    expect(await get()).toEqual({ sizes: [], reason: 'The sizes could not be read from sizes.json and params.json.' })

    // Extra keys on root or size entries are ignored rather than rejecting sizes.json or leaking onto Size.
    writeFileSync(join(folder, 'params.json'), JSON.stringify({ hook: { 'gap.mm': 36, thickness: 2.4 } }))
    writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        note: 'extra root field',
        sizes: [
          { ...opening, description: 'Inner gap', command: 'echo ignored' },
          { id: 'wall', label: 'Wall', path: ['hook', 'thickness'], unit: 'mm', min: 1.5, max: 5, step: 0.5 },
        ],
      }),
    )
    expect(await get()).toEqual({
      sizes: [
        { ...opening, value: 36 },
        { id: 'wall', label: 'Wall', path: ['hook', 'thickness'], unit: 'mm', min: 1.5, max: 5, step: 0.5, value: 2.4 },
      ],
    })

    writeFileSync(join(folder, 'params.json'), JSON.stringify({ hook: { 'gap.mm': 'TBD' } }))
    expect(await get()).toEqual({ sizes: [], reason: 'The sizes could not be read from sizes.json and params.json.' })
    writeFileSync(join(root, 'outside'), JSON.stringify(params))
    unlinkSync(join(folder, 'params.json'))
    symlinkSync(join(root, 'outside'), join(folder, 'params.json'))
    expect(await get()).toEqual({ sizes: [], reason: 'The sizes could not be read from sizes.json and params.json.' })
  } finally {
    await app.quit()
  }
}, 30_000)

// Only the external uv binary is replaced. Run the saved build in the directory and environment the sidecar supplies.
function jig(script: string) {
  const where = design()
  const { root, folder } = where
  writeFileSync(
    join(root, 'uv'),
    `#!/bin/sh
if [ "$2" = sh ]; then shift; exec "$@"; fi
case "$*" in
  'run --with manifold3d --with numpy --with pillow python build/model.py') ;;
  'run --with manifold3d --with numpy --with pillow python build/guide.py') ;;
  *) exit 10 ;;
esac
[ -z "$M3D_SECRET" ] && [ -n "$M3D_OPERATION_ID" ] || exit 11
exec sh "$9"
`,
    { mode: 0o755 },
  )
  writeFileSync(join(folder, 'sizes.json'), JSON.stringify(manifest))
  writeFileSync(join(folder, 'build/model.py'), script)
  writeFileSync(join(folder, 'hook.stl'), 'before')
  writeFileSync(join(folder, 'old.3mf'), 'print file')
  const env = { PATH: `${root}:${process.env.PATH}`, M3D_SECRET: 'private' }
  const start = (script?: string) => spawnSidecar(where.data, where.projects, new Map(), { env, ...(script ? { script } : {}) })
  return { ...where, start }
}

const checked = 'echo "hook  WT yes  NM ok"; echo "check ok: 1 parts, no unplanned overlap above 1e-6 mm3"'
const change = { project: 'hook', values: { opening: 38 } }

test('only a checked rebuild changes the design, reports real failure reasons, and sends the agent note once after commit', async () => {
  const { start, folder, projects } = jig(`cp params.json hook.stl; ${checked}`)
  const app = start()
  const build = join(folder, 'build/model.py')
  const read = (name: string) => readFileSync(join(folder, name), 'utf8')
  try {
    for (const [values, reason] of [
      [{}, 'Choose a different size first.'],
      [{ wrong: 38 }, 'This size is no longer adjustable. Open the sizes again.'],
      [{ opening: 19 }, 'Choose Opening between 20 and 60 mm in steps of 0.1 mm.'],
      [{ opening: 60.1 }, 'Choose Opening between 20 and 60 mm in steps of 0.1 mm.'],
      [{ opening: 38.01 }, 'Choose Opening between 20 and 60 mm in steps of 0.1 mm.'],
      [{ opening: 36 }, 'Choose a different size first.'],
    ] as const) {
      expect(await app.call('sizes.apply', { project: 'hook', values })).toEqual({ ok: false, reason })
    }
    for (const [script, reason] of [
      ['echo "FAIL hook is too thin"; echo broken > hook.stl; exit 1', 'FAIL hook is too thin'],
      ['echo broken > hook.stl; exit 1', 'The model script failed. The design is unchanged.'],
      [checked, 'The build did not produce a model.'],
      ['echo unchecked > hook.stl', 'The script did not confirm that the parts passed their checks.'],
      [`echo {} > params.json; echo changed > hook.stl; ${checked}`, 'The build changed its inputs.'],
      [`echo '{' > sizes.json; echo changed > hook.stl; ${checked}`, 'The build produced invalid size definitions.'],
    ] as const) {
      writeFileSync(build, script)
      expect(await app.call('sizes.apply', change)).toEqual({ ok: false, reason })
      expect(read('params.json')).toBe(JSON.stringify(params))
      expect(read('hook.stl')).toBe('before')
    }

    writeFileSync(build, `cp params.json hook.stl; echo replaced > old.3mf; ${checked}`)
    app.gate.installing = true
    expect(await app.call('sizes.apply', change)).toEqual({ ok: false, reason: 'An update is installing.' })
    expect(read('hook.stl')).toBe('before')
    app.gate.installing = false
    expect(await app.call('sizes.apply', change)).toMatchObject({
      ok: true,
      files: [{ rel: 'hook.stl' }],
      stale: ['print'],
      checks: [expect.stringContaining('WT yes'), expect.stringContaining('check ok')],
    })
    expect(JSON.parse(read('hook.stl'))).toEqual({ hook: { 'gap.mm': 38, thickness: 4 } })
    expect(read('old.3mf')).toBe('print file')
    expect(app.gate.requests.slice(-2)).toEqual([true, false])
  } finally {
    await app.quit()
  }

  // Note persists across a failed send, goes out once on a committed send, and never shows an empty list.
  const again = start('attachments')
  try {
    expect(await again.call('sizes.get', { project: 'hook' })).toMatchObject({ sizes: [{ value: 38 }] })
    await again.call('projects.setLead', { project: 'hook', model: { provider: 'faux', modelId: 'faux-a' } })
    again.gate.installing = true
    await expect(again.sendDraft('hook', 'Blocked send')).rejects.toThrow('An update is installing.')
    expect(existsSync(join(folder, '.m3d/resized'))).toBe(true)
    expect(await again.call('sizes.get', { project: 'hook' })).toMatchObject({ resized: true })
    again.gate.installing = false

    await again.sendDraft('hook', 'First turn after resize')
    await again.until((event) => event.type === 'chat' && JSON.stringify(event.entries).includes('opening=38 mm'))
    expect(existsSync(join(folder, '.m3d/resized'))).toBe(false)
    expect(await again.call('sizes.get', { project: 'hook' })).not.toHaveProperty('resized')

    // A second turn must not repeat the resize note.
    await again.sendDraft('hook', 'Second turn after resize')
    const second = await again.until(
      (event) =>
        event.type === 'chat' &&
        Array.isArray(event.entries) &&
        event.entries.some((entry: { kind?: string; text?: string }) => entry.kind === 'assistant' && entry.text?.includes('Second turn after resize')),
    )
    const reply = (second.entries as { kind: string; text?: string }[]).find((entry) => entry.kind === 'assistant' && entry.text?.includes('Second turn after resize'))
    expect(reply?.text?.split(' || ').at(-1)).toBe('Second turn after resize')

    // Missing sizes.json with marker present produces a clean sentence without an empty trailing list.
    writeFileSync(join(folder, '.m3d/resized'), '')
    unlinkSync(join(folder, 'sizes.json'))
    const note = sizeNote(projects, {
      id: 'hook',
      conversation: 1,
      title: 'Hook',
      createdMs: 0,
      model: { provider: 'faux', modelId: 'faux-a' },
      helper: null,
      roles: 0,
      engine: 'manifold',
    })
    expect(note).toBe('\n\n(The person adjusted sizes locally. Read params.json before editing. Keep its current values unless asked to change them.)')
  } finally {
    await again.quit()
  }
}, 45_000)

test('stale previews are dropped case-insensitively, guides and drawings are tracked honestly, and build/guide.py runs in the stage', async () => {
  const { start, folder } = jig(`echo after-38 > hook.stl; ${checked}`)
  unlinkSync(join(folder, 'old.3mf'))
  writeFileSync(join(folder, 'build/Preview.png'), 'OLD-PREVIEW-36')
  writeFileSync(join(folder, 'guide.html'), 'GUIDE-36')
  writeFileSync(join(folder, 'drawing.html'), 'DRAWING-36')
  const app = start()
  try {
    // Neither preview, guide, nor drawing regenerated: preview dropped, guide and drawing kept and marked stale, no print file so no 'print'.
    expect(await app.call('sizes.apply', change)).toMatchObject({ ok: true, stale: ['guide', 'drawing'] })
    expect(existsSync(join(folder, 'build/preview.png'))).toBe(false)
    expect(existsSync(join(folder, 'build/Preview.png'))).toBe(false)
    expect(readFileSync(join(folder, 'guide.html'), 'utf8')).toBe('GUIDE-36')
    expect(readFileSync(join(folder, 'drawing.html'), 'utf8')).toBe('DRAWING-36')

    // Case-only collision on preview plus build/guide.py regenerating guide.html and model.py regenerating drawing.html.
    writeFileSync(join(folder, 'build/Preview.png'), 'OLD-PREVIEW-38')
    writeFileSync(join(folder, 'build/model.py'), `echo after-40 > hook.stl; echo NEW-PREVIEW-40 > build/preview.png; echo DRAWING-40 > drawing.html; ${checked}`)
    writeFileSync(join(folder, 'build/guide.py'), '[ -f .m3d/guide-template.html ] || exit 2; echo GUIDE-40 > guide.html')
    expect(await app.call('sizes.apply', { project: 'hook', values: { opening: 40 } })).toMatchObject({ ok: true, stale: [] })
    expect(readFileSync(join(folder, 'build/preview.png'), 'utf8').trim()).toBe('NEW-PREVIEW-40')
    expect(readFileSync(join(folder, 'guide.html'), 'utf8').trim()).toBe('GUIDE-40')
    expect(readFileSync(join(folder, 'drawing.html'), 'utf8').trim()).toBe('DRAWING-40')

    // When build/guide.py fails, the size change still stands, the old guide stays, and only 'guide' is stale. The
    // checked part is the one published, whatever that script did to its copy.
    writeFileSync(join(folder, 'build/model.py'), `echo after-42 > hook.stl; echo DRAWING-42 > drawing.html; ${checked}`)
    writeFileSync(join(folder, 'build/guide.py'), 'echo UNCHECKED > hook.stl; echo BROKEN > guide.html; exit 1')
    expect(await app.call('sizes.apply', { project: 'hook', values: { opening: 42 } })).toMatchObject({ ok: true, stale: ['guide'] })
    expect(readFileSync(join(folder, 'hook.stl'), 'utf8').trim()).toBe('after-42')
    expect(readFileSync(join(folder, 'guide.html'), 'utf8').trim()).toBe('GUIDE-40')
    expect(readFileSync(join(folder, 'drawing.html'), 'utf8').trim()).toBe('DRAWING-42')
  } finally {
    await app.quit()
  }
}, 45_000)

test('glTF models, read-only folders, symlinks in skipped folders, off-step unchanged sizes, and measurement point rules all work', async () => {
  const { start, folder, projects } = jig(`echo after-38-stl > hook.stl; echo after-38-gltf > hook.gltf; ${checked}`)
  unlinkSync(join(folder, 'old.3mf'))
  writeFileSync(join(folder, 'hook.gltf'), 'before-36-gltf')
  mkdirSync(join(folder, 'readonly'))
  writeFileSync(join(folder, 'readonly/note.txt'), 'hi')
  chmodSync(join(folder, 'readonly'), 0o555)
  mkdirSync(join(folder, 'venv/bin'), { recursive: true })
  symlinkSync('/usr/bin/env', join(folder, 'venv/bin/python'))
  const wall = { id: 'wall', label: 'Wall', path: ['hook', 'thickness'], unit: 'mm', min: 1.5, max: 8, step: 0.5, points: [[18, 0, 4], [22, 0, 4]] }
  writeFileSync(join(folder, 'params.json'), JSON.stringify({ hook: { 'gap.mm': 36, thickness: 2.4 } }))
  writeFileSync(join(folder, 'sizes.json'), JSON.stringify({ version: 1, sizes: [opening, wall] }))
  const app = start()
  try {
    // 1. sizes.json not rewritten -> drop ALL points (including unchanged off-step size 'wall'), preserve readonly dir and venv symlink, rebuild .gltf.
    const first = (await app.call('sizes.apply', { project: 'hook', values: { opening: 38, wall: 2.4 } })) as {
      ok: boolean
      sizes: { id: string; value: number; points?: unknown }[]
      files: { rel: string }[]
      stale: string[]
    }
    expect(first.ok).toBe(true)
    expect(first.files.map((file) => file.rel).sort()).toEqual(['hook.gltf', 'hook.stl'])
    expect(first.stale).toEqual([])
    expect(first.sizes.map(({ id, value, points }) => ({ id, value, points }))).toEqual([
      { id: 'opening', value: 38, points: undefined },
      { id: 'wall', value: 2.4, points: undefined },
    ])
    expect(readFileSync(join(folder, 'hook.gltf'), 'utf8').trim()).toBe('after-38-gltf')
    expect(readlinkSync(join(folder, 'venv/bin/python'))).toBe('/usr/bin/env')
    expect(readdirSync(projects)).toEqual(['hook'])

    // 2. sizes.json rewritten with points within 0.05 mm tolerance (kept) and beyond 0.05 mm (dropped).
    const diagWithin = [[0, 0, 0], [28.284, 28.284, 0]] // dist ~ 39.9996 mm vs 40 mm
    const wallFar = [[0, 0, 0], [2.6, 0, 0]] // dist 2.6 vs 2.5 (> 0.05 mm)
    const rewritten = {
      version: 1,
      sizes: [
        { ...opening, points: diagWithin },
        { ...wall, points: wallFar },
      ],
    }
    writeFileSync(
      join(folder, 'build/model.py'),
      `echo after-40-stl > hook.stl; echo after-40-gltf > hook.gltf; cat <<'EOF' > sizes.json\n${JSON.stringify(rewritten)}\nEOF\n${checked}`,
    )
    const second = (await app.call('sizes.apply', { project: 'hook', values: { opening: 40, wall: 2.5 } })) as {
      ok: boolean
      sizes: { id: string; value: number; points?: unknown }[]
    }
    expect(second.ok).toBe(true)
    expect(second.sizes.find((s) => s.id === 'opening')?.points).toEqual(diagWithin)
    expect(second.sizes.find((s) => s.id === 'wall')?.points).toBeUndefined()

    // 3. A symlink outside skipped folders is still refused with its real reason.
    symlinkSync('/usr/bin/env', join(folder, 'bad-link'))
    expect(await app.call('sizes.apply', { project: 'hook', values: { opening: 42 } })).toEqual({
      ok: false,
      reason: 'The design contains a link or a special file.',
    })
  } finally {
    await app.quit()
    try {
      chmodSync(join(folder, 'readonly'), 0o755)
    } catch {}
  }
}, 45_000)

async function heldBuild() {
  const where = jig('')
  const started = join(where.root, 'started')
  writeFileSync(join(where.folder, 'build/model.py'), `echo staged > hook.stl; touch "${started}"; exec sleep 120`)
  const app = where.start('models')
  await app.call('projects.setLead', { project: 'hook', model: { provider: 'faux', modelId: 'faux-a' } })
  app.send({ kind: 'call', id: 101, method: 'sizes.apply', params: change })
  await eventually('the staged model is being built', () => existsSync(started))
  return { ...where, app }
}

test('a running rebuild excludes a second one and chat sends, a stop releases the project, and a running chat excludes a rebuild', async () => {
  const { folder, app } = await heldBuild()
  const project = 'hook'
  try {
    expect(await app.call('sizes.apply', change)).toEqual({ ok: false, reason: 'This design is busy. Try again when it finishes.' })
    await expect(app.sendDraft(project, 'wait')).rejects.toThrow('Wait for the size change to finish.')
    await app.call('chat.stop', { project })
    let message = await app.next()
    while (message?.kind === 'event') message = await app.next()
    expect(message).toMatchObject({ id: 101, value: { ok: false, reason: 'The rebuild stopped.' } })
    expect(readFileSync(join(folder, 'hook.stl'), 'utf8')).toBe('before')
    expect(readFileSync(join(folder, 'params.json'), 'utf8')).toBe(JSON.stringify(params))
    await app.sendDraft(project, 'wait')
    await eventually('the chat tool is running', () => existsSync(join(folder, 'started')))
    expect(await app.call('sizes.apply', change)).toEqual({ ok: false, reason: 'Finish the current chat turn before changing sizes.' })
    writeFileSync(join(folder, 'go'), '')
    await app.until((event) => event.type === 'chat' && JSON.stringify(event.entries).includes('answered by faux-a'))
  } finally {
    await app.quit()
  }
}, 60_000)

test('a crash during a build leaves the live design intact and startup sweeps only orphaned .m3d-rebuild-* folders', async () => {
  const { app, start, folder, projects } = await heldBuild()
  mkdirSync(join(projects, '.keep-user-dir'))
  // A person's folder with a like name is not this app's to remove.
  mkdirSync(join(projects, '.m3d-rebuild-backup'))
  writeFileSync(join(projects, '.m3d-rebuild-backup/keep-me.stl'), 'mine')
  symlinkSync(folder, join(projects, '.m3d-rebuild-symlink1'))
  app.child.kill('SIGKILL')
  await app.child.exited
  expect(readdirSync(projects).some((name) => /^\.m3d-rebuild-(?!symlink1|backup)/.test(name))).toBe(true)
  const again = start()
  try {
    expect(await again.call('sizes.get', { project: 'hook' })).toMatchObject({ sizes: [{ value: 36 }] })
    expect(readdirSync(projects).sort()).toEqual(['.keep-user-dir', '.m3d-rebuild-backup', '.m3d-rebuild-symlink1', 'hook'])
    expect(readFileSync(join(projects, '.m3d-rebuild-backup/keep-me.stl'), 'utf8')).toBe('mine')
    expect(lstatSync(join(projects, '.m3d-rebuild-symlink1')).isSymbolicLink()).toBe(true)
    expect(readFileSync(join(folder, 'hook.stl'), 'utf8')).toBe('before')
    writeFileSync(join(folder, 'build/model.py'), `echo new > hook.stl; ${checked}`)
    expect(await again.call('sizes.apply', change)).toMatchObject({ ok: true })
    expect(await again.call('sizes.get', { project: 'hook' })).toMatchObject({ sizes: [{ value: 38 }] })
    expect(readFileSync(join(folder, 'hook.stl'), 'utf8')).toBe('new\n')
  } finally {
    await again.quit()
  }
}, 45_000)

test('a quit cancels a running rebuild promptly, leaves original files untouched, and cleans up its staging folder', async () => {
  const { app, folder, projects } = await heldBuild()
  const started = performance.now()
  expect(await app.quit()).toBe(0)
  expect(performance.now() - started).toBeLessThan(4_000)
  expect(readFileSync(join(folder, 'hook.stl'), 'utf8')).toBe('before')
  expect(readFileSync(join(folder, 'params.json'), 'utf8')).toBe(JSON.stringify(params))
  expect(readdirSync(projects)).toEqual(['hook'])
}, 30_000)

test('fractional sizes update together in one rebuild', async () => {
  const { folder, start } = jig(`cp params.json hook.stl; ${checked}`)
  const wall = { id: 'wall', label: 'Wall', path: ['hook', 'thickness'], min: 2, max: 6, step: 0.1, unit: 'mm' }
  writeFileSync(join(folder, 'sizes.json'), JSON.stringify({ version: 1, sizes: [opening, wall] }))
  const app = start()
  try {
    expect(await app.call('sizes.apply', { project: 'hook', values: { opening: 38.1, wall: 4.3 } })).toMatchObject({ ok: true })
    for (const file of ['hook.stl', 'params.json']) {
      expect(JSON.parse(readFileSync(join(folder, file), 'utf8'))).toEqual({ hook: { 'gap.mm': 38.1, thickness: 4.3 } })
    }
  } finally {
    await app.quit()
  }
}, 30_000)

test('an edit made outside the app during the build wins over the stale copy', async () => {
  const { folder, root, start } = jig('')
  const edit = JSON.stringify({ hook: { 'gap.mm': 40, thickness: 5 } })
  writeFileSync(
    join(folder, 'build/model.py'),
    `echo new > hook.stl
touch "${root}/building"
while [ ! -f "${root}/ready" ]; do sleep 0.05; done
${checked}`,
  )
  const app = start()
  try {
    const pending = app.call('sizes.apply', change)
    await eventually('the script has read its inputs', () => existsSync(join(root, 'building')))
    writeFileSync(join(folder, 'params.json'), edit)
    writeFileSync(join(root, 'ready'), '')
    expect(await pending).toEqual({ ok: false, reason: 'The design changed during the build. Open the sizes again.' })
    expect(readFileSync(join(folder, 'params.json'), 'utf8')).toBe(edit)
    expect(readFileSync(join(folder, 'hook.stl'), 'utf8')).toBe('before')
  } finally {
    writeFileSync(join(root, 'ready'), '')
    await app.quit()
  }
}, 45_000)

test('a partial export cannot leave one old part among the new ones', async () => {
  const { folder, start } = jig(`echo new > hook.stl; ${checked}`)
  writeFileSync(join(folder, 'plate.stl'), 'old plate')
  const app = start()
  try {
    expect(await app.call('sizes.apply', change)).toEqual({ ok: false, reason: 'The script did not rebuild every model. The design is unchanged.' })
    expect(readFileSync(join(folder, 'hook.stl'), 'utf8')).toBe('before')
    expect(readFileSync(join(folder, 'plate.stl'), 'utf8')).toBe('old plate')
    expect(readFileSync(join(folder, 'params.json'), 'utf8')).toBe(JSON.stringify(params))
  } finally {
    await app.quit()
  }
}, 30_000)

test('reconcile settles an outdated turn before any rebuild runs, and retry from window or phone refuses during a rebuild', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sizes-reconcile-'))
  const data = join(root, 'state')
  const projects = join(root, 'projects')
  const project = 'hook'
  const folder = join(projects, project)
  mkdirSync(join(folder, '.m3d'), { recursive: true })
  mkdirSync(join(folder, 'build'))
  writeFileSync(join(folder, '.m3d/project.json'), JSON.stringify({ title: 'Hook' }))
  writeFileSync(join(folder, 'params.json'), JSON.stringify({ hook: { 'gap.mm': 36 } }))
  writeFileSync(join(folder, 'sizes.json'), JSON.stringify(manifest))
  writeFileSync(join(folder, 'hook.stl'), 'before-36')
  writeFileSync(
    join(folder, 'build/model.py'),
    `touch "${root}/rebuilding"; while [ ! -f "${root}/release-rebuild" ]; do sleep 0.05; done; echo after-38 > hook.stl; ${checked}`,
  )
  writeFileSync(
    join(root, 'uv'),
    `#!/bin/sh
if [ "$2" = sh ]; then shift; exec "$@"; fi
exec sh build/model.py
`,
    { mode: 0o755 },
  )
  const savedPath = process.env.PATH
  process.env.PATH = `${root}:${savedPath}`

  function makeRuntime(version: string) {
    const host = new Host(() => {})
    ;(host as unknown as { request: (method: string) => Promise<unknown> }).request = async (method) => (method === 'keychain.get' ? { secret: null } : null)
    const credentials = new KeychainCredentials(host, async () => {})
    const models = inferenceModels(credentials)
    const faux = fauxProvider({ provider: 'faux', models: [{ id: 'faux-a' }] })
    faux.setResponses(
      Array.from({ length: 20 }, () => (ctx) => {
        const results = ctx.messages.filter((m) => m.role === 'toolResult')
        if (results.length < 2) {
          return fauxAssistantMessage(
            fauxToolCall('run', {
              args: ['run', 'sh', '-c', `touch "${root}/chat-tool-running"; while [ ! -f "${root}/release-chat" ]; do sleep 0.05; done`],
            }),
            { stopReason: 'toolUse' },
          )
        }
        return fauxAssistantMessage(fauxText('done'))
      }),
    )
    models.setProvider(faux.provider)
    const registry = createRegistry()
    let storeRef!: Store
    let chatsRef!: Chats
    const tools = agentTools({
      host,
      projectOf: async (c) => storeRef.projectOf(c),
      signedIn: async () => {},
      loginSaves: async () => 0,
      printer: async () => storeRef.printer(),
      helperOf: async (c) => chatsRef.helperOf(c),
      retired: async () => {},
    })
    const extension = agentExtension(tools)
    registry.install(extension)
    const engines = new Engines(tools, { folder: root, own: null })
    return {
      async open() {
        const store = await Store.open({
          dataDir: data,
          projectsDir: projects,
          models,
          registry,
          env: ({ cwd }) => {
            if (cwd === undefined) throw new NoProjectFolder()
            return new ProjectEnv({ cwd })
          },
        })
        storeRef = store
        const busy = new Busy(host)
        const chats = new Chats({ store, models, extension, engines, version, busy, emit: () => {} })
        chatsRef = chats
        return { store, busy, chats }
      },
    }
  }

  try {
    const r1 = await makeRuntime('1.0.0').open()
    await r1.store.importLegacy([{ id: project, title: 'Hook', createdMs: 0, entries: [] }])
    await r1.chats.setRoles(project, { lead: { provider: 'faux', modelId: 'faux-a' } })
    await r1.busy.watch(r1.store.harness)
    // A stop also ends a size change that still waits for startup, so it cannot run once startup is done.
    const waiting = r1.chats.applySizes(project, { opening: 38 })
    await r1.chats.stop(project)
    expect(await waiting).toEqual({ ok: false, reason: 'The rebuild stopped.' })
    await r1.chats.reconcile()
    expect(existsSync(join(root, 'rebuilding'))).toBe(false)
    const rev = await r1.store.setDraft(project, { text: 'work on hook', attachments: [] })
    await r1.chats.send(project, rev, undefined, 'manifold')
    await eventually('v1 chat tool started', () => existsSync(join(root, 'chat-tool-running')), 5_000)
    r1.busy.close()
    await r1.chats.close()
    await r1.store.close()
    rmSync(join(root, 'chat-tool-running'))

    // Reopen on v2: trigger applySizes between conversation.abort and #outdated inside reconcile().
    const r2 = await makeRuntime('2.0.0').open()
    await r2.busy.watch(r2.store.harness)
    const proto = Object.getPrototypeOf(r2.store.root) as { abort: (...args: unknown[]) => Promise<unknown> }
    const origAbort = proto.abort
    let applyPromise: Promise<unknown> | undefined
    proto.abort = async function (...args: unknown[]) {
      const res = await Reflect.apply(origAbort, this, args)
      applyPromise = r2.chats.applySizes(project, { opening: 38 })
      await Bun.sleep(150)
      expect(existsSync(join(root, 'rebuilding'))).toBe(false)
      return res
    }
    try {
      await r2.chats.reconcile()
    } finally {
      proto.abort = origAbort
    }
    expect(await applyPromise).toEqual({ ok: false, reason: 'Finish the current chat turn before changing sizes.' })
    expect(existsSync(join(root, 'rebuilding'))).toBe(false)

    // Finish the outdated turn so the project becomes idle, then verify retry from window and phone refuses during an active rebuild.
    writeFileSync(join(root, 'release-chat'), '')
    expect(await r2.chats.retry(project)).toBe('started')
    await eventually('v2 turn finished', async () => !(await r2.chats.open(project)).running, 10_000)
    const phone = await r2.store.addDevice('Phone', '00'.repeat(32))
    const activeRebuild = r2.chats.applySizes(project, { opening: 38 })
    await eventually('rebuild active', () => existsSync(join(root, 'rebuilding')), 5_000)
    expect(await r2.chats.retry(project)).toBe('stale')
    expect(await r2.chats.retry(project, { device: phone.id, work: 'any' })).toBe('stale')
    writeFileSync(join(root, 'release-rebuild'), '')
    expect(await activeRebuild).toMatchObject({ ok: true })
    r2.busy.close()
    await r2.chats.close()
    await r2.store.close()
  } finally {
    process.env.PATH = savedPath
    writeFileSync(join(root, 'release-rebuild'), '')
    writeFileSync(join(root, 'release-chat'), '')
    rmSync(root, { recursive: true, force: true })
  }
}, 45_000)

test('a build script that writes to the live design by its path cannot damage it', async () => {
  const { folder, start } = jig('')
  const app = start()
  const live = () => ['hook.stl', 'params.json', 'old.3mf'].map((name) => readFileSync(join(folder, name), 'utf8'))
  const before = live()
  try {
    for (const target of [folder, '../../hook']) {
      writeFileSync(join(folder, 'build/model.py'), `echo ruined > "${target}/hook.stl"; echo {} > "${target}/params.json"; rm -f "${target}/old.3mf"; exit 1`)
      const answer = await app.call('sizes.apply', change)
      if (process.platform === 'darwin') {
        expect(answer).toEqual({ ok: false, reason: 'The model script failed. The design is unchanged.' })
        expect(live()).toEqual(before)
      } else {
        // No jail here, so the answer must at least not call the design unchanged.
        expect(answer).toEqual({ ok: false, reason: 'The design changed during the build. Open the sizes again.' })
        writeFileSync(join(folder, 'hook.stl'), before[0]!)
        writeFileSync(join(folder, 'params.json'), before[1]!)
        writeFileSync(join(folder, 'old.3mf'), before[2]!)
      }
    }
  } finally {
    await app.quit()
  }
}, 30_000)
