import { chmodSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Puts a stub `blender` in `dir`, which runs `first` before it prints its version, and gives the PATH that finds it
 * first. A test that compares two checks of Blender uses it, as this machine's own may start slowly once and fast after.
 */
export function stubBlender(dir: string, first = ''): string {
  const blender = join(dir, 'blender')
  writeFileSync(blender, `#!/bin/sh\n${first}\necho 'Blender 5.2.3'\n`)
  chmodSync(blender, 0o755)
  return `${dir}:${process.env.PATH ?? ''}`
}
