/**
 * Puts the pinned rust-blender-mcp server and bridge into a folder of their own, each file checked against its sha256.
 * It never touches a Blender's own config or extensions. Run as a script for this machine or a test:
 *
 *   bun sidecar/src/blender/install.ts <folder outside the repo>
 */
import { chmodSync, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { BLENDER_MCP_VERSION, type Pinned, PINS, platform } from './pins'

/** Where an installed server and its bridge are. */
export interface BlenderMcp {
  /** The `rust-blender-mcp` executable. */
  server: string
  /** The folder Blender imports `bmcp_bridge` from. */
  bridgeDir: string
}

const sha256 = async (path: string) => new Bun.CryptoHasher('sha256').update(await Bun.file(path).arrayBuffer()).digest('hex')

/** The pinned file at `path`, downloaded first when it is not there. A file with another sha256 is refused. */
async function fetchPinned(pin: Pinned, path: string) {
  if (!existsSync(path)) {
    const response = await fetch(pin.url)
    if (!response.ok) throw new Error(`downloading ${pin.url} failed: HTTP ${response.status}`)
    await Bun.write(`${path}.part`, response)
    renameSync(`${path}.part`, path)
  }
  const got = await sha256(path)
  if (got !== pin.sha256) {
    rmSync(path)
    throw new Error(`${pin.url} has sha256 ${got}, not the pinned ${pin.sha256}`)
  }
}

/** Installs the pinned build into `folder`, or checks the one already there, and says where it is. */
export async function installBlenderMcp(folder: string): Promise<BlenderMcp> {
  const where = platform()
  if (where === null) throw new Error(`rust-blender-mcp is not pinned for ${process.platform}-${process.arch}`)
  const pins = PINS[where]
  const root = join(folder, `v${BLENDER_MCP_VERSION}`)
  const downloads = join(root, 'download')
  mkdirSync(downloads, { recursive: true })

  const tarball = join(downloads, `${pins.server.folder}.tar.gz`)
  await fetchPinned(pins.server, tarball)
  const server = join(root, pins.server.folder, 'rust-blender-mcp')
  if (!existsSync(server)) {
    const untar = Bun.spawnSync(['tar', 'xzf', tarball, '-C', root], { stderr: 'pipe' })
    if (untar.exitCode !== 0) throw new Error(`unpacking ${tarball} failed: ${untar.stderr.toString()}`)
    chmodSync(server, 0o755)
  }

  // Blender imports the bridge by its module name, so it sits alone in its folder under that name.
  const bridgeDir = join(root, 'bridge')
  mkdirSync(bridgeDir, { recursive: true })
  await fetchPinned(pins.bridge, join(bridgeDir, 'bmcp_bridge.so'))
  return { server, bridgeDir }
}

if (import.meta.main) {
  const folder = process.argv[2]
  if (folder === undefined) throw new Error('usage: bun sidecar/src/blender/install.ts <folder outside the repo>')
  console.log(JSON.stringify(await installBlenderMcp(folder)))
}
