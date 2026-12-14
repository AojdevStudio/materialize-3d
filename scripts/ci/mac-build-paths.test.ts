import { expect, test } from 'bun:test'
import { join } from 'node:path'
import { $ } from 'bun'
import { macReason } from './mac-build-paths'

// The Mac job skips a pull request that touches none of macPaths. Code that checks the platform, or a Mac
// folder, runs its Mac path only on a Mac. A harness name in the sidecar shows up only in the Mac job's scan
// of the app bundle. So a change to either must start the Mac job.
test('every window and sidecar file that checks the platform or names the e2e harness starts the macOS build', async () => {
  const root = join(import.meta.dir, '../..')
  // Every tracked file, not only code: the sidecar embeds text files such as workflow.md. -z keeps names unquoted.
  const tracked = (await $`git ls-files -z src sidecar`.cwd(root).text()).split('\0').filter((file) => file !== '')
  const platformFiles: string[] = []
  for (const file of tracked) {
    if (/process\.platform|darwin|os\.platform|platform\(\)|TAURI_ENV|\/Applications\/|Library\/|M3D_E2E/.test(await Bun.file(join(root, file)).text())) platformFiles.push(file)
  }
  expect(platformFiles.length).toBeGreaterThan(0)
  expect(platformFiles.filter((file) => macReason([file]) === undefined)).toEqual([])
})
