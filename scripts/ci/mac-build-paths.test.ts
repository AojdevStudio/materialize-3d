import { expect, test } from 'bun:test'
import { join } from 'node:path'
import { $ } from 'bun'
import { macReason } from './mac-build-paths'

// The Mac job skips a pull request that touches none of macPaths. Code that checks the platform (in Bun or
// in the browser) or a Mac folder runs its Mac path only on a Mac. A harness name in the sidecar shows up only in the Mac job's scan
// of the app bundle. So a change to either must start the Mac job.
test('every window and sidecar file that checks the platform or names the e2e harness starts the macOS build', async () => {
  const root = join(import.meta.dir, '../..')
  // Every tracked file, not only code: the sidecar embeds text files such as workflow.md. -z keeps names unquoted.
  const tracked = (await $`git ls-files -z src sidecar`.cwd(root).text()).split('\0').filter((file) => file !== '')
  const platformFiles: string[] = []
  for (const file of tracked) {
    if (/process\.platform|darwin|os\.platform|platform\(\)|TAURI_ENV|\/Applications\/|Library\/|M3D_E2E|navigator\.(userAgent|platform|userAgentData)/.test(await Bun.file(join(root, file)).text())) platformFiles.push(file)
  }
  expect(platformFiles.length).toBeGreaterThan(0)
  expect(platformFiles.filter((file) => macReason([file]) === undefined)).toEqual([])
})

// macOS file systems ignore case, Linux ones do not. Paths that differ only in case pass every Linux check,
// then collide on a Mac: an import such as './sidebar' finds Sidebar.tsx instead of sidebar.ts (ba8a7bd),
// two folders merge, or the checkout loses a file. The Mac job would catch it only if the change touched a
// listed path, so Linux rejects every such pair here, by full path, by folder, and by module name.
test('no two tracked paths, folders, or module names differ only in case', async () => {
  const root = join(import.meta.dir, '../..')
  const tracked = (await $`git ls-files -z`.cwd(root).text()).split('\0').filter((file) => file !== '')
  const folders = [...new Set(tracked.flatMap((file) => file.split('/').slice(0, -1).map((_, i, parts) => parts.slice(0, i + 1).join('/'))))]
  const moduleNames = [...new Set(tracked.map((file) => file.replace(/\.(d\.ts|[cm]?[jt]sx?)$/, '')))]
  const clashes = (names: string[]) =>
    [...Map.groupBy(names, (name) => name.toLowerCase()).values()].filter((group) => group.length > 1)
  // A folder is a module name too: './reviewCard' can mean reviewCard/index.ts or ReviewCard.tsx.
  expect([...clashes(tracked), ...clashes([...new Set([...folders, ...moduleNames])])]).toEqual([])
})
