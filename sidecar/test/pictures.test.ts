import { expect, test } from 'bun:test'
import { copyFileSync, mkdtempSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { copyAttachments } from '../src/pictures'

test('a send that finishes copying late leaves the picture its retry is reading in place', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'm3d-copy-'))
  try {
    const source = join(folder, 'shot.png')
    const part = join(folder, 'retry.part')
    const relative = 'refs/draft-2/shot.png'
    const target = join(folder, relative)
    writeFileSync(source, 'picture')
    copyFileSync(source, part)
    const sending = copyAttachments(folder, 2, [source])
    renameSync(part, target)
    const published = statSync(target).ino
    expect(await sending).toEqual([relative])
    expect(statSync(target).ino).toBe(published)
    expect(readdirSync(join(folder, 'refs/draft-2'))).toEqual(['shot.png'])
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})
