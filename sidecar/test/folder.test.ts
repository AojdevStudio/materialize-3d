import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { isPart, isPrintFile, modelMediaType } from '../src/fileKinds'
import { chatFolder, folderSummary, modelFiles, openModelFile, openPhoto } from '../src/folder'
import EXTENSIONS from '../../src/studio/extensions.json'

let dir: string

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'm3d-summary-'))
})

afterAll(() => {
  rmSync(dir, { recursive: true, force: true })
})

/** Writes a file in the project, last changed at `seconds` since 1970. */
function put(project: string, rel: string, seconds: number) {
  const path = join(dir, 'projects', project, rel)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, '')
  utimesSync(path, seconds, seconds)
}

test('a part is any model file the desktop shows, outside refs/', () => {
  for (const ext of EXTENSIONS.model) {
    expect(isPart(`parts/arm.${ext.toUpperCase()}`)).toBe(true)
    expect(isPart(`refs/theirs.${ext}`)).toBe(false)
    expect(isPart(ext)).toBe(false)
    expect(modelMediaType(`parts/arm.${ext}`)).toBeString()
  }
})

test('a print file is a 3MF outside the top refs/ folder only', () => {
  expect(isPrintFile('print/A.3MF')).toBe(true)
  expect(isPrintFile('refs-2/a.3mf')).toBe(true)
  expect(isPrintFile('build/refs/a.3mf')).toBe(true)
  expect(isPrintFile('refs/a.3mf')).toBe(false)
  expect(isPrintFile('.3mf')).toBe(false)
  expect(isPrintFile('a.3mf.bak')).toBe(false)
})

describe('folderSummary', () => {
  test('counts .3mf files and model files outside the top refs/ folder, and skips hidden and tool folders entirely', () => {
    const project = '2026-11-17-clip'
    put(project, 'clip.3mf', 1_000)
    put(project, 'print/clip-b.3MF', 2_000)
    put(project, 'clip.stl', 2_500)
    put(project, 'clip.gltf', 2_550)
    put(project, 'refs/theirs.stl', 2_600)
    put(project, 'sub/refs/kept.3mf', 3_000)
    put(project, 'notes.txt', 4_000)
    put(project, 'refs/deep/theirs.3mf', 4_500)
    put(project, 'refs/theirs.3mf', 5_000)
    for (const skipped of ['.m3d/chat.3mf', '.hidden.3mf', '__pycache__/a.3mf', 'node_modules/b.3mf', 'venv/c.3mf', 'print/.cache/d.3mf']) {
      put(project, skipped, 9_000)
    }
    expect(folderSummary(join(dir, 'projects', project))).toEqual({ printFiles: 3, parts: 5, newestMs: 5_000_000 })
  })

  test('a folder not made yet is empty', () => {
    expect(folderSummary(join(dir, 'projects', '2026-11-17-not-made'))).toEqual({ printFiles: 0, parts: 0, newestMs: 0 })
  })
})

describe('model files', () => {
  /** A chat folder with model files, other files, links, and app records in it, under its own projects folder. */
  function chatWithFiles() {
    const root = mkdtempSync(join(dir, 'models-'))
    const projects = join(root, 'projects')
    const id = '2026-11-24-bracket'
    const folder = join(projects, id)
    mkdirSync(join(folder, 'print'), { recursive: true })
    mkdirSync(join(folder, '.m3d'))
    writeFileSync(join(folder, 'part.STL'), 'solid part')
    utimesSync(join(folder, 'part.STL'), 1_000, 1_000)
    writeFileSync(join(folder, 'scene.gltf'), '{"asset":{"version":"2.0"}}')
    utimesSync(join(folder, 'scene.gltf'), 1_500, 1_500)
    writeFileSync(join(folder, 'print', 'plate.3mf'), 'PK3mf')
    writeFileSync(join(folder, 'notes.txt'), 'not a model')
    writeFileSync(join(folder, '.m3d', 'hidden.stl'), 'the app records')
    writeFileSync(join(projects, 'escape.stl'), 'outside the chat')
    writeFileSync(join(root, 'outside.stl'), 'outside the projects')
    symlinkSync(join(root, 'outside.stl'), join(folder, 'linked.stl'))
    // Links that stay in the chat but name a model: one to the app records, one to a file that is not a model.
    symlinkSync(join(folder, '.m3d', 'hidden.stl'), join(folder, 'records.stl'))
    symlinkSync(join(folder, 'notes.txt'), join(folder, 'notes.glb'))
    const real = chatFolder(projects, id)
    if (typeof real === 'string') throw new Error(`the chat folder is ${real}`)
    return { root, projects, id, folder, real }
  }

  const read = async (folder: { real: string }, rel: string) => {
    const file = openModelFile(folder, rel)
    return file === undefined ? undefined : { type: file.type, text: await new Response(file.bytes).text() }
  }

  test('lists only real model files, newest first, and reads each with its type', async () => {
    const { real } = chatWithFiles()
    const files = modelFiles(real)
    expect(files.map((file) => file.rel)).toEqual(['print/plate.3mf', 'scene.gltf', 'part.STL'])
    expect(files[2]).toEqual({ rel: 'part.STL', size: 'solid part'.length, modifiedMs: 1_000_000 })
    expect(await read(real, 'print/plate.3mf')).toEqual({ type: 'model/3mf', text: 'PK3mf' })
    expect(await read(real, 'scene.gltf')).toEqual({ type: 'model/gltf+json', text: '{"asset":{"version":"2.0"}}' })
    expect(await read(real, 'part.STL')).toEqual({ type: 'model/stl', text: 'solid part' })
  })

  test('reads no file outside the chat, through a link, in the app records, or that is not a model', async () => {
    const { real } = chatWithFiles()
    for (const rel of ['../escape.stl', '../../outside.stl', 'linked.stl', 'records.stl', 'notes.glb', '.m3d/hidden.stl', 'notes.txt', 'missing.stl', 'print']) {
      expect([rel, await read(real, rel)]).toEqual([rel, undefined])
    }
  })

  test('a chat folder is unmade before the agent makes it, and refused once it is a link', () => {
    const { root, projects, id, folder } = chatWithFiles()
    expect(chatFolder(projects, '2026-11-24-not-made')).toBe('unmade')
    renameSync(folder, join(root, 'moved'))
    symlinkSync(join(root, 'moved'), folder)
    expect(chatFolder(projects, id)).toBe('link')
  })
})

test('a photo of any raster kind a chat can list is served, and a drawing that can hold a script is not', () => {
  const root = join(dir, 'photos')
  mkdirSync(join(root, '2026-12-25-photos'), { recursive: true })
  const folder = chatFolder(root, '2026-12-25-photos')
  if (typeof folder === 'string') throw new Error(folder)
  const served = (name: string) => {
    writeFileSync(join(folder.real, name), 'x')
    const photo = openPhoto(folder, name)
    void photo?.bytes.cancel()
    return photo?.type
  }
  expect(['a.png', 'a.JPG', 'a.webp', 'a.heic', 'a.bmp', 'a.tif', 'a.tiff'].map(served)).toEqual(['image/png', 'image/jpeg', 'image/webp', 'image/heic', 'image/bmp', 'image/tiff', 'image/tiff'])
  expect(served('a.svg')).toBeUndefined()
})
