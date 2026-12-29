import { expect, test } from 'bun:test'
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BAKEOFF_DIR, BAMBU_VERSION } from '../src/frozen'

test('a rescore is refused on a Bambu Studio other than the frozen one, before any record is rewritten', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rescore-'))
  const slicer = join(dir, 'slicer')
  writeFileSync(slicer, `#!/bin/sh\necho '{"ok":true,"studio":"02.09.02.65"}'\n`)
  chmodSync(slicer, 0o755)
  const records = join(dir, 'records')
  mkdirSync(records)
  const child = Bun.spawn(['bun', 'src/rescore.ts', '--records', records], {
    cwd: BAKEOFF_DIR,
    env: { ...process.env, BAKEOFF_SLICER: slicer, BAMBU_STUDIO_CLI: join(dir, 'studio') },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [errors, code] = await Promise.all([new Response(child.stderr).text(), child.exited])
  expect(errors).toContain(`Bambu Studio 02.09.02.65 is not ${BAMBU_VERSION}`)
  expect(code).not.toBe(0)
})
