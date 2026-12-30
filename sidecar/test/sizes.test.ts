import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSidecar } from './sidecar'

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
