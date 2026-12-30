/** Run by temp-folder.test.ts in a `bun test` of its own: both tests leave a folder behind, and the second one fails. */
import { test } from 'bun:test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const leave = () => mkdtempSync(join(tmpdir(), 'm3d-left-'))

test('leaves a temp folder', () => {
  leave()
})

test('fails after it leaves one', () => {
  leave()
  throw new Error('meant to fail')
})
