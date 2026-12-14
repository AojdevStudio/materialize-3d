// Decides whether a pull request needs the macOS desktop build gate. The Linux job already runs the
// same typecheck, tests, and builds on every pull request. The Mac job adds only what differs on a Mac:
// Rust for macOS, the slice step with the Mac Bambu Studio, the app bundle, and the TypeScript that
// takes another path on a Mac. So it runs when a pull request touches one of the paths below, and a
// push to main always runs it. mac-build-paths.test.ts fails when TypeScript that checks the platform
// sits outside these paths.
//   bun scripts/ci/mac-build-paths.ts [<base> <head>]   (default HEAD^1 HEAD, the pull request's merge commit)
import { appendFile } from 'node:fs/promises'
import { $ } from 'bun'

export const macPaths = [
  '.github/**',
  'scripts/**',
  'src-tauri/**',
  'package.json',
  'bun.lock',
  'sidecar/package.json',
  'sidecar/bun.lock',
  'sidecar/entitlements.plist',
  // TypeScript that checks the platform, so its Mac path runs only on a Mac.
  'sidecar/src/chat.ts',
  'sidecar/src/blender/**',
  'sidecar/test/blender-engine.test.ts',
  'sidecar/test/engine.test.ts',
]

const globs = macPaths.map((path) => new Bun.Glob(path))

/** The first changed file the Mac job checks, or undefined when the Linux job covers every one. */
export const macReason = (changed: readonly string[]) => changed.find((file) => globs.some((glob) => glob.match(file)))

if (import.meta.main) {
  const [base = 'HEAD^1', head = 'HEAD'] = Bun.argv.slice(2)
  const changed = (await $`git diff --name-only ${base} ${head}`.text()).split('\n').filter((file) => file !== '')
  const reason = process.env.GITHUB_EVENT_NAME === 'push' ? 'a push to main' : macReason(changed)
  console.log(reason === undefined ? `No change needs the macOS build (${changed.length} files changed).` : `The macOS build runs for ${reason}.`)
  const output = process.env.GITHUB_OUTPUT
  if (output !== undefined) await appendFile(output, `needed=${reason !== undefined}\n`)
}
