import { expect, test } from 'bun:test'
import { join } from 'node:path'
import { $ } from 'bun'
import { macReason } from './mac-build-paths'

// The Mac job skips a pull request that touches none of macPaths. Code that checks the platform runs its
// Mac path only on a Mac, so a change to it must start the Mac job.
test('every window and sidecar file that checks the platform starts the macOS build', async () => {
  const root = join(import.meta.dir, '../..')
  const tracked = (await $`git ls-files src sidecar`.cwd(root).text()).split('\n').filter((file) => /\.(ts|tsx|js|mjs)$/.test(file))
  const platformFiles: string[] = []
  for (const file of tracked) {
    if (/process\.platform|darwin|os\.platform|platform\(\)/.test(await Bun.file(join(root, file)).text())) platformFiles.push(file)
  }
  expect(platformFiles.length).toBeGreaterThan(0)
  expect(platformFiles.filter((file) => macReason([file]) === undefined)).toEqual([])
})
