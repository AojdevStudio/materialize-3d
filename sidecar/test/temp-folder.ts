/**
 * Preloaded into every `bun test` run here (bunfig.toml). The run gets a temp folder of its own, which the tests and the
 * sidecars they start use through TMPDIR, and which is removed after the last test, so no test has to clean up what it
 * puts there. A run that is killed never gets that far, so each run also removes the folders of this user's runs that
 * have ended.
 */
import { afterAll } from 'bun:test'
import { lstatSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** Whether a process with this pid runs. Signal 0 checks without sending anything. */
function runs(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH'
  }
}

const outer = tmpdir()
for (const name of readdirSync(outer)) {
  const pid = Number(/^m3d-run-(\d+)-/.exec(name)?.[1])
  if (!pid || runs(pid)) continue
  const left = join(outer, name)
  // A shared temp folder holds other users' runs too, and another run may remove this one first.
  if (lstatSync(left, { throwIfNoEntry: false })?.uid === process.getuid?.()) rmSync(left, { recursive: true, force: true })
}

// The name stays short, as every path a test makes starts with it.
const folder = mkdtempSync(join(outer, `m3d-run-${process.pid}-`))
process.env.TMPDIR = folder
afterAll(() => rmSync(folder, { recursive: true, force: true }))
