import { expect, test } from 'bun:test'
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readObserve, type ObserveLine } from '../src/observe'

test('a read sees complete observer lines while the next line is still being appended', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bakeoff-observer-'))
  const path = join(dir, 'observe.jsonl')
  const first: ObserveLine = { t: 'read', began: 0, at: 1 }
  const next: ObserveLine = { t: 'end', callId: 'a', operation: 'a', name: 'file', isError: false, meshes: { 'café.stl': 'hash' }, at: 2 }
  const bytes = Buffer.from(`${JSON.stringify(next)}\n`)
  try {
    for (let cut = 0; cut < bytes.length; cut++) {
      writeFileSync(path, `${JSON.stringify(first)}\n`)
      appendFileSync(path, bytes.subarray(0, cut))
      expect(readObserve(path)).toEqual([first])
      appendFileSync(path, bytes.subarray(cut))
      expect(readObserve(path)).toEqual([first, next])
    }
    appendFileSync(path, '{"t":\n')
    expect(() => readObserve(path)).toThrow()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
