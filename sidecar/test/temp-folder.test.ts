import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test("a test run leaves nothing in the temp folder, even when a test fails, and removes a killed run's folder", () => {
  const outer = mkdtempSync(join(tmpdir(), 'm3d-outer-'))
  const ended = Bun.spawnSync(['true']).pid
  const live = `m3d-run-${process.pid}-live`
  mkdirSync(join(outer, `m3d-run-${ended}-killed`))
  mkdirSync(join(outer, live))

  const run = Bun.spawnSync([process.execPath, 'test', './test/fixtures/leaves-temp.ts'], {
    cwd: `${import.meta.dir}/..`,
    env: { ...process.env, TMPDIR: outer },
    timeout: 60_000,
  })

  const report = run.stderr.toString()
  expect(report).toContain('1 pass')
  expect(report).toContain('1 fail')
  expect(readdirSync(outer)).toEqual([live])
}, 90_000)
