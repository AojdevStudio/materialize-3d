import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { folderSummary } from '../../sidecar/src/folder'
import { fileKind } from '../../sidecar/src/fileKinds'
import { panelFiles } from '../studio/files'

let root = ''
afterEach(() => rmSync(root, { recursive: true, force: true }))

/** Makes a project folder that holds an empty file at each path, and returns the files as the window lists them. */
function project(rels: string[]) {
  root = mkdtempSync(join(tmpdir(), 'm3d-prints-'))
  for (const rel of rels) {
    mkdirSync(dirname(join(root, rel)), { recursive: true })
    writeFileSync(join(root, rel), '')
  }
  return rels.map((rel) => ({ rel, size: 0, modifiedMs: 0 }))
}

// The sidebar counts print files in the sidecar, and the print files bar counts them in the window. Both must skip refs/.
it('the sidebar and the print files bar count the same print files', () => {
  const listed = project(['a.3mf', 'print/b.3MF', 'print/c.3mf', 'refs/theirs.3mf', 'refs/draft-2/d.3mf', 'parts.stl', 'build/refs/e.3mf'])
  expect(panelFiles(listed).prints.length).toBe(folderSummary(root).printFiles)
  expect(folderSummary(root).printFiles).toBe(4)
})

// The sidecar counts a project's parts, so the desktop asks about usage data, and the window shows the same files as
// models. A file named only `stl` or `glb` has no extension, so it is neither.
it("the sidecar's parts are the agent's files the window shows as models", () => {
  const listed = project(['arm.stl', 'print/arm.3MF', 'Arm.GLB', 'scene.gltf', 'refs/theirs.stl', 'notes/stl', 'glb', 'notes.txt'])
  const models = listed.filter((f) => !f.rel.startsWith('refs/') && fileKind(f.rel) === 'model')
  expect(models.map((f) => f.rel)).toEqual(['arm.stl', 'print/arm.3MF', 'Arm.GLB', 'scene.gltf'])
  expect(folderSummary(root).parts).toBe(models.length)
})
