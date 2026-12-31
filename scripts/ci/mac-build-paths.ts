// Decides whether a pull request needs the macOS desktop build gate. The Linux gate and CI cover
// the cross-platform typecheck, tests and builds on every pull request. The Mac job adds only what differs on a Mac:
// Rust for macOS, the slice step with the Mac Bambu Studio, the app bundle and its harness scan, and
// the TypeScript that takes another path on a Mac. So it runs when a pull request touches one of the
// paths below, and a push to main always runs it. mac-build-paths.test.ts fails when a window or sidecar
// file that checks the platform, or names the e2e harness, sits outside these paths, and when two tracked
// paths differ only in case, which only a Mac's file system would trip on.
//   bun scripts/ci/mac-build-paths.ts [<base> <head>]   (default HEAD^1 HEAD, the pull request's merge commit)
import { appendFile } from 'node:fs/promises'
import { changedFiles } from './changed-files'

export const macPaths = [
  '.github/**',
  'scripts/**',
  'src-tauri/**',
  'package.json',
  'bun.lock',
  'vite.config.ts',
  'sidecar/package.json',
  'sidecar/bun.lock',
  'sidecar/entitlements.plist',
  // Window and sidecar files that check the platform, name a Mac folder, or name the e2e harness
  // (mac-build-paths.test.ts). Paths that differ only in case are refused on Linux, so no path needs listing for that.
  'sidecar/src/agent.ts',
  'sidecar/src/chat.ts',
  'sidecar/src/rebuild.ts',
  'sidecar/src/mobile.ts',
  'sidecar/src/blender/**',
  'sidecar/test/blender-engine.test.ts',
  'sidecar/test/engine.test.ts',
  'sidecar/test/serve.test.ts',
  'sidecar/test/sizes.test.ts',
  'sidecar/test/versions-keep.test.ts',
  'src/lib/fileDialog.ts',
  'src/mobile/live.ts',
  'src/studio/TopBar.tsx',
  'src/studio/fileActions.tsx',
  'src/vite-env.d.ts',
]

const globs = macPaths.map((path) => new Bun.Glob(path))

/** The first changed file the Mac job checks, or undefined when the Linux job covers every one. */
export const macReason = (changed: readonly string[]) => changed.find((file) => globs.some((glob) => glob.match(file)))

if (import.meta.main) {
  const [base = 'HEAD^1', head = 'HEAD'] = Bun.argv.slice(2)
  const changed = await changedFiles(base, head)
  const event = process.env.GITHUB_EVENT_NAME
  const reason = event === 'schedule' ? 'the nightly run' : event === 'push' ? 'a push to main' : macReason(changed)
  console.log(reason === undefined ? `No change needs the macOS build (${changed.length} files changed).` : `The macOS build runs for ${reason}.`)
  const output = process.env.GITHUB_OUTPUT
  if (output !== undefined) await appendFile(output, `needed=${reason !== undefined}\n`)
}
