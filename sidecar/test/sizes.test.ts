import { expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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

test('sizes.get reads the current nested number and declines missing, broken, ambiguous or linked inputs', async () => {
  const { data, projects, project, folder, root } = design()
  const app = spawnSidecar(data, projects)
  const get = () => app.call('sizes.get', { project })
  const file = join(folder, 'sizes.json')
  const none = { sizes: [], reason: expect.any(String) }
  try {
    expect(await get()).toMatchObject(none)
    writeFileSync(file, '{')
    expect(await get()).toMatchObject(none)
    for (const bad of [
      { version: 2, sizes: [opening] },
      { sizes: [opening, { ...opening, id: 'other' }] },
      { sizes: [opening, { ...opening, path: ['hook', 'thickness'] }] },
      ...[{ min: 37 }, { step: 0 }, { path: ['__proto__'] }, { points: [[1, 2]] }, { unit: 'inch' }, { command: 'no' }].map((change) => ({ sizes: [{ ...opening, ...change }] })),
    ]) {
      writeFileSync(file, JSON.stringify({ ...manifest, ...bad }))
      expect(await get()).toMatchObject(none)
    }
    writeFileSync(file, JSON.stringify(manifest))
    expect(await get()).toEqual({ sizes: [{ ...opening, value: 36 }] })
    writeFileSync(join(folder, 'params.json'), JSON.stringify({ hook: { 'gap.mm': 'TBD' } }))
    expect(await get()).toMatchObject(none)
    writeFileSync(join(root, 'outside'), JSON.stringify(params))
    unlinkSync(join(folder, 'params.json'))
    symlinkSync(join(root, 'outside'), join(folder, 'params.json'))
    expect(await get()).toMatchObject(none)
  } finally {
    await app.quit()
  }
}, 30_000)

// Only the external uv binary is replaced. Run the saved build in the directory and environment the sidecar supplies.
function jig(script: string) {
  const where = design()
  const { root, folder } = where
  writeFileSync(join(root, 'uv'), `#!/bin/sh
if [ "$2" = sh ]; then shift; exec "$@"; fi
[ "$*" = 'run --with manifold3d --with numpy --with pillow python build/model.py' ] || exit 10
[ -z "$M3D_SECRET" ] && [ -n "$M3D_OPERATION_ID" ] || exit 11
exec sh build/model.py
`, { mode: 0o755 })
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

test('only a checked rebuild changes the design and the next chat sees the new number after a restart', async () => {
  const { start, folder } = jig(`cp params.json hook.stl; ${checked}`)
  const app = start()
  const build = join(folder, 'build/model.py')
  const read = (name: string) => readFileSync(join(folder, name), 'utf8')
  const refused = { ok: false, reason: expect.any(String) }
  try {
    for (const values of [{}, { wrong: 38 }, { opening: 19 }, { opening: 60.1 }, { opening: 38.01 }, { opening: 36 }]) {
      expect(await app.call('sizes.apply', { project: 'hook', values })).toMatchObject(refused)
    }
    for (const script of ['echo broken > hook.stl; exit 1', checked, 'echo unchecked > hook.stl', `echo {} > params.json; echo changed > hook.stl; ${checked}`]) {
      writeFileSync(build, script)
      expect(await app.call('sizes.apply', change)).toMatchObject(refused)
      expect(read('params.json')).toBe(JSON.stringify(params))
      expect(read('hook.stl')).toBe('before')
    }
    writeFileSync(build, `cp params.json hook.stl; echo replaced > old.3mf; ${checked}`)
    app.gate.installing = true
    expect(await app.call('sizes.apply', change)).toMatchObject(refused)
    expect(read('hook.stl')).toBe('before')
    app.gate.installing = false
    expect(await app.call('sizes.apply', change)).toMatchObject({
      ok: true, files: [{ rel: 'hook.stl' }], printStale: true, checks: [expect.stringContaining('WT yes'), expect.stringContaining('check ok')],
    })
    expect(JSON.parse(read('hook.stl'))).toEqual({ hook: { 'gap.mm': 38, thickness: 4 } })
    expect(read('old.3mf')).toBe('print file')
    expect(app.gate.requests.slice(-2)).toEqual([true, false])
  } finally {
    await app.quit()
  }
  const again = start('attachments')
  try {
    expect(await again.call('sizes.get', { project: 'hook' })).toMatchObject({ sizes: [{ value: 38 }] })
    await again.call('projects.setLead', { project: 'hook', model: { provider: 'faux', modelId: 'faux-a' } })
    await again.sendDraft('hook', 'What changed?')
    await again.until((event) => event.type === 'chat' && JSON.stringify(event.entries).includes('opening=38 mm'))
  } finally {
    await again.quit()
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
    expect(await app.call('sizes.apply', change)).toMatchObject({ ok: false })
    await expect(app.sendDraft(project, 'wait')).rejects.toThrow('size change')
    await app.call('chat.stop', { project })
    let message = await app.next()
    while (message?.kind === 'event') message = await app.next()
    expect(message).toMatchObject({ id: 101, value: { ok: false, reason: expect.stringContaining('stopped') } })
    expect(readFileSync(join(folder, 'hook.stl'), 'utf8')).toBe('before')
    expect(readFileSync(join(folder, 'params.json'), 'utf8')).toBe(JSON.stringify(params))
    await app.sendDraft(project, 'wait')
    await eventually('the chat tool is running', () => existsSync(join(folder, 'started')))
    expect(await app.call('sizes.apply', change)).toMatchObject({ ok: false, reason: expect.stringContaining('chat') })
    writeFileSync(join(folder, 'go'), '')
    await app.until((event) => event.type === 'chat' && JSON.stringify(event.entries).includes('answered by faux-a'))
  } finally {
    await app.quit()
  }
}, 60_000)

test('a crash during a build leaves the old pair at its live path and a new sidecar can rebuild it', async () => {
  const { app, start, folder } = await heldBuild()
  app.child.kill('SIGKILL')
  await app.child.exited
  const again = start()
  try {
    expect(await again.call('sizes.get', { project: 'hook' })).toMatchObject({ sizes: [{ value: 36 }] })
    expect(readFileSync(join(folder, 'hook.stl'), 'utf8')).toBe('before')
    writeFileSync(join(folder, 'build/model.py'), `echo new > hook.stl; ${checked}`)
    expect(await again.call('sizes.apply', change)).toMatchObject({ ok: true })
    expect(await again.call('sizes.get', { project: 'hook' })).toMatchObject({ sizes: [{ value: 38 }] })
    expect(readFileSync(join(folder, 'hook.stl'), 'utf8')).toBe('new\n')
  } finally {
    await again.quit()
  }
}, 45_000)

test('an edit made outside the app during the build wins over the stale copy', async () => {
  const { folder, root, start } = jig('')
  const edit = JSON.stringify({ hook: { 'gap.mm': 40, thickness: 5 } })
  writeFileSync(join(folder, 'build/model.py'), `echo new > hook.stl
touch "${root}/building"
while [ ! -f "${root}/ready" ]; do sleep 0.05; done
${checked}`)
  const app = start()
  try {
    const pending = app.call('sizes.apply', change)
    await eventually('the script has read its inputs', () => existsSync(join(root, 'building')))
    writeFileSync(join(folder, 'params.json'), edit)
    writeFileSync(join(root, 'ready'), '')
    expect(await pending).toMatchObject({ ok: false })
    expect(readFileSync(join(folder, 'params.json'), 'utf8')).toBe(edit)
    expect(readFileSync(join(folder, 'hook.stl'), 'utf8')).toBe('before')
  } finally {
    writeFileSync(join(root, 'ready'), '')
    await app.quit()
  }
}, 45_000)

test('a quit waits for an accepted rebuild and keeps all its fractional sizes together', async () => {
  const { root, folder, start } = jig('')
  const wall = { id: 'wall', label: 'Wall', path: ['hook', 'thickness'], min: 2, max: 6, step: 0.1, unit: 'mm' }
  writeFileSync(join(folder, 'sizes.json'), JSON.stringify({ version: 1, sizes: [opening, wall] }))
  writeFileSync(join(folder, 'build/model.py'), `touch "${root}/building"
while [ ! -f "${root}/ready" ]; do sleep 0.05; done
cp params.json hook.stl
${checked}`)
  const app = start()
  app.send({ kind: 'call', id: 101, method: 'sizes.apply', params: { project: 'hook', values: { opening: 38.1, wall: 4.3 } } })
  await eventually('the build has started', () => existsSync(join(root, 'building')))
  const quit = app.quit()
  writeFileSync(join(root, 'ready'), '')
  expect(await quit).toBe(0)
  for (const file of ['hook.stl', 'params.json']) {
    expect(JSON.parse(readFileSync(join(folder, file), 'utf8'))).toEqual({ hook: { 'gap.mm': 38.1, thickness: 4.3 } })
  }
}, 45_000)

test('a partial export cannot leave one old part among the new ones', async () => {
  const { folder, start } = jig(`echo new > hook.stl; ${checked}`)
  writeFileSync(join(folder, 'plate.stl'), 'old plate')
  const app = start()
  try {
    expect(await app.call('sizes.apply', change)).toMatchObject({ ok: false })
    expect(readFileSync(join(folder, 'hook.stl'), 'utf8')).toBe('before')
    expect(readFileSync(join(folder, 'plate.stl'), 'utf8')).toBe('old plate')
    expect(readFileSync(join(folder, 'params.json'), 'utf8')).toBe(JSON.stringify(params))
  } finally {
    await app.quit()
  }
}, 30_000)
