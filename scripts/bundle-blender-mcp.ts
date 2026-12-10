/**
 * Puts the pinned rust-blender-mcp server and its bridge where Tauri bundles them, beside the sidecar, for one target:
 *
 *   bun scripts/bundle-blender-mcp.ts <rust target triple> <src-tauri/binaries>
 *
 * Tauri ships each `bundle.externalBin` from `<name>-<triple>`, so this writes `rust-blender-mcp-<triple>` and
 * `bmcp_bridge.so-<triple>`. Every file is checked against its pin in `sidecar/src/blender/pins.ts`, the one source of
 * the pins. Downloads are kept in a cache folder outside the repo, and a cached file is used only while it still has
 * its sha256. Two builds at once never share a half-written file: each download and each copy is written under a name
 * of this run's own, checked, and published with one rename.
 */
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { BLENDER_MCP_VERSION, type Pinned, PINS, type Platform } from '../sidecar/src/blender/pins'

const PLATFORMS: Record<string, Platform> = {
  'x86_64-unknown-linux-gnu': 'linux-x64',
  'aarch64-unknown-linux-gnu': 'linux-arm64',
  'aarch64-apple-darwin': 'macos-arm64',
  'x86_64-apple-darwin': 'macos-x64',
}

const [triple, out] = process.argv.slice(2)
if (triple === undefined || out === undefined) throw new Error('usage: bun scripts/bundle-blender-mcp.ts <target triple> <binaries folder>')
const where = PLATFORMS[triple]
if (where === undefined) throw new Error(`rust-blender-mcp ${BLENDER_MCP_VERSION} is not pinned for ${triple}`)
const pins = PINS[where]

const sha256 = async (path: string) => new Bun.CryptoHasher('sha256').update(await Bun.file(path).arrayBuffer()).digest('hex')
const holds = async (path: string, want: string) => existsSync(path) && (await sha256(path)) === want

/** A name beside `path` that only this run writes. */
const own = (path: string) => `${path}.${process.pid}.${crypto.randomUUID()}`

/** The pinned file at `path` in the cache, downloaded first when it is missing or changed. */
async function cached(pin: Pinned, path: string): Promise<string> {
  if (await holds(path, pin.sha256)) return path
  const response = await fetch(pin.url)
  if (!response.ok) throw new Error(`downloading ${pin.url} failed: HTTP ${response.status}`)
  const part = own(path)
  try {
    await Bun.write(part, response)
    const got = await sha256(part)
    if (got !== pin.sha256) throw new Error(`${pin.url} has sha256 ${got}, not the pinned ${pin.sha256}`)
    renameSync(part, path)
  } finally {
    rmSync(part, { force: true })
  }
  return path
}

/** Copies `from` to `to` through a name of this run's own, so a reader of `to` sees the old file or the whole new one. */
function publish(from: string, to: string, mode: number) {
  const part = own(to)
  try {
    copyFileSync(from, part)
    chmodSync(part, mode)
    renameSync(part, to)
  } finally {
    rmSync(part, { force: true })
  }
}

const cache = join(process.env.XDG_CACHE_HOME ?? join(homedir(), '.cache'), 'materialize-3d', 'blender-mcp-bundle', `v${BLENDER_MCP_VERSION}`, where)
mkdirSync(cache, { recursive: true })
const tarball = await cached(pins.server, join(cache, 'server.tar.gz'))
const bridge = await cached(pins.bridge, join(cache, 'bmcp_bridge.so'))

// The server comes out of its tarball into a folder of this run's own, and only the pinned binary goes on.
const unpacked = mkdtempSync(join(cache, 'unpack-'))
try {
  const untar = Bun.spawnSync(['tar', 'xzf', tarball, '-C', unpacked], { stderr: 'pipe' })
  if (untar.exitCode !== 0) throw new Error(`unpacking ${pins.server.url} failed: ${untar.stderr.toString()}`)
  const server = join(unpacked, pins.server.folder, 'rust-blender-mcp')
  if (!(await holds(server, pins.server.binary))) throw new Error(`the server in ${pins.server.url} is not the pinned binary`)
  mkdirSync(out, { recursive: true })
  publish(server, join(out, `rust-blender-mcp-${triple}`), 0o755)
  publish(bridge, join(out, `bmcp_bridge.so-${triple}`), 0o644)
} finally {
  rmSync(unpacked, { recursive: true, force: true })
}
console.log(`bundle-blender-mcp: rust-blender-mcp ${BLENDER_MCP_VERSION} server and bridge for ${triple} in ${out}`)
