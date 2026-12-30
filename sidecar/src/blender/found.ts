/**
 * What the Blender engine finds on this machine: the person's Blender, and the app's own copies of the pinned server
 * and bridge. Nothing here installs anything, and nothing touches the person's Blender config.
 */
import { existsSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import type { BlenderMcp } from './install'
import { PINS, platform } from './pins'

/** The bridge's file name: the module name Blender imports it by. */
const BRIDGE = 'bmcp_bridge.so'

/** The Blender the engine starts: `blender` on the PATH, else on macOS Blender.app in an Applications folder. */
export function findBlender(): string | null {
  // Passed, as `Bun.which` alone reads the PATH the process started with.
  const onPath = Bun.which('blender', { PATH: process.env.PATH ?? '' })
  if (onPath !== null) return onPath
  if (process.platform !== 'darwin') return null
  const apps = ['/Applications', join(homedir(), 'Applications')].map((folder) => join(folder, 'Blender.app', 'Contents', 'MacOS', 'Blender'))
  return apps.find((path) => existsSync(path)) ?? null
}

/** Whether Blender version `found`, such as `5.2.3`, is `least`, such as `4.2`, or newer. */
export function atLeast(found: string, least: string): boolean {
  const have = found.split('.').map(Number)
  const want = least.split('.').map(Number)
  for (let i = 0; i < want.length; i++) {
    const a = have[i] ?? 0
    const b = want[i] ?? 0
    if (Number.isNaN(a)) return false
    if (a !== b) return a > b
  }
  return true
}

/** The sha256 of the regular file at `path`, or null when there is none or it cannot be read. */
async function sha256(path: string): Promise<string | null> {
  try {
    if (!statSync(path).isFile()) return null
    return new Bun.CryptoHasher('sha256').update(await Bun.file(path).arrayBuffer()).digest('hex')
  } catch {
    // A file that is gone or unreadable is the same need as a changed one: the Blender engine waits on its fix.
    return null
  }
}

/**
 * Whether `path` ships inside the signed app this sidecar runs from: it sits beside the sidecar in the app's
 * `Contents/MacOS`, and the app's signature, which seals every file it holds, verifies. macOS only.
 */
function sealedInApp(path: string): boolean {
  const macos = dirname(process.execPath)
  const app = dirname(dirname(macos))
  if (dirname(path) !== macos || basename(dirname(macos)) !== 'Contents' || !app.endsWith('.app')) return false
  return Bun.spawnSync(['codesign', '--verify', '--strict', app]).exitCode === 0
}

/**
 * The server and bridge the app ships in `folder`, each found only when it is the pinned file. In the app the folder is
 * the sidecar's own, where the bundle puts both beside it. A file has its pinned sha256, or on macOS, where the release
 * signs every file it ships and so changes its bytes, it is sealed in this app's own signature. The release build
 * checked each file's sha256 before it signed it.
 */
export async function bundledMcp(folder: string): Promise<{ server: string | null; bridge: string | null }> {
  const where = platform()
  if (where === null) return { server: null, bridge: null }
  const pins = PINS[where]
  const checked = async (path: string, want: string) => {
    const got = await sha256(path)
    if (got === null) return null
    if (got === want) return path
    return process.platform === 'darwin' && sealedInApp(path) ? path : null
  }
  const [server, bridge] = await Promise.all([checked(join(folder, 'rust-blender-mcp'), pins.server.binary), checked(join(folder, BRIDGE), pins.bridge.sha256)])
  return { server, bridge }
}

/** The server and bridge in `folder` as the adapter runs them, or null unless both are the pinned files. */
export async function blenderMcpIn(folder: string): Promise<BlenderMcp | null> {
  const { server, bridge } = await bundledMcp(folder)
  return server === null || bridge === null ? null : { server, bridgeDir: folder }
}
