/**
 * The sidecar's two entries, each compiled once per process the way scripts/build-sidecar.sh compiles the one the app
 * ships: one executable with bytecode, so a start neither transpiles nor parses the sidecar's code. Run from source,
 * every spawn did both, most of the CPU each start took (#384).
 *
 * Each process compiles into its own folder, named for its pid, under one folder per user, so a shared temp folder
 * never holds another user's executables here. `bun test` runs no exit handler, so each start also removes the folders
 * of this user's processes that have ended.
 */
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ROOT = join(tmpdir(), `m3d-sidecar-${process.getuid?.() ?? 'user'}`)
mkdirSync(ROOT, { recursive: true, mode: 0o700 })
// The name is predictable, so another user may have made it first and could swap the executables the tests run.
const root = lstatSync(ROOT)
if (!root.isDirectory() || root.uid !== process.getuid?.() || (root.mode & 0o077) !== 0)
  throw new Error(`${ROOT} must be a folder only this user can open`)

/** Whether a process with this pid still runs. Signal 0 checks without sending anything. */
function alive(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

for (const name of readdirSync(ROOT)) {
  const pid = Number(name.split('-')[0])
  if (Number.isInteger(pid) && !alive(pid)) rmSync(join(ROOT, name), { recursive: true, force: true })
}

const folder = mkdtempSync(join(ROOT, `${process.pid}-`))
process.on('exit', () => rmSync(folder, { recursive: true, force: true }))

/** Compiles `entry` as build-sidecar.sh does, for this machine, into `folder/name`. */
async function compile(entry: string, name: string) {
  const outfile = join(folder, name)
  const built = await Bun.build({ entrypoints: [entry], compile: { outfile }, bytecode: true, format: 'esm' })
  if (!built.success) throw new AggregateError(built.logs, `compiling ${entry} for the tests failed`)
  return outfile
}

const [main, scripted] = await Promise.all([
  compile(`${import.meta.dir}/../src/main.ts`, 'main'),
  compile(`${import.meta.dir}/fixtures/scripted-sidecar.ts`, 'scripted-sidecar'),
])

/** The executables to spawn: the app's sidecar, and the one that answers from a script in place of a model. */
export const ENTRY = { main, scripted }
