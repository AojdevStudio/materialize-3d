/**
 * Puts the pinned rust-blender-mcp server and bridge into a folder of their own, each file checked against its sha256.
 * It never touches a Blender's own config or extensions. Run as a script for this machine or a test:
 *
 *   bun sidecar/src/blender/install.ts <folder outside the repo>
 *
 * Each install builds in a private folder and is published with one rename, so two installs at once never share a
 * file. An install already in place is used only when every file in it has its pinned sha256, and one that does not is
 * never deleted: the install fails and names it.
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { BLENDER_MCP_VERSION, type Pinned, PINS, platform } from './pins'

/** Where an installed server and its bridge are. */
export interface BlenderMcp {
  /** The `rust-blender-mcp` executable. */
  server: string
  /** The folder Blender imports `bmcp_bridge` from: the server's own. */
  bridgeDir: string
}

const sha256 = async (path: string) => new Bun.CryptoHasher('sha256').update(await Bun.file(path).arrayBuffer()).digest('hex')

/** Whether `path` is there and has the sha256 `want`. */
const holds = async (path: string, want: string) => existsSync(path) && (await sha256(path)) === want

/** Downloads a pinned file to `path`, and refuses it unless it has its sha256. */
async function download(pin: Pinned, path: string) {
  const response = await fetch(pin.url)
  if (!response.ok) throw new Error(`downloading ${pin.url} failed: HTTP ${response.status}`)
  await Bun.write(path, response)
  const got = await sha256(path)
  if (got !== pin.sha256) throw new Error(`${pin.url} has sha256 ${got}, not the pinned ${pin.sha256}`)
}

/** Installs the pinned build into `folder`, or checks the one already there, and says where it is. */
export async function installBlenderMcp(folder: string): Promise<BlenderMcp> {
  const where = platform()
  if (where === null) throw new Error(`rust-blender-mcp is not pinned for ${process.platform}-${process.arch}`)
  const pins = PINS[where]
  // Absolute, as the server and Blender run from the project folder, not from here.
  const root = join(resolve(folder), `v${BLENDER_MCP_VERSION}`)
  // Blender imports the bridge by its module name. It sits beside the server, where the server's background render
  // workers look for it, so they load this checked file and never fetch one of their own.
  const installed = { server: join(root, 'rust-blender-mcp'), bridgeDir: root }
  const sound = async () => (await holds(installed.server, pins.server.binary)) && (await holds(join(root, 'bmcp_bridge.so'), pins.bridge.sha256))
  // A cache restored without its modes keeps the pinned bytes but can lose the execute bit.
  const ready = () => {
    if ((statSync(installed.server).mode & 0o111) === 0) chmodSync(installed.server, 0o755)
    return installed
  }
  if (await sound()) return ready()

  mkdirSync(folder, { recursive: true })
  const stage = mkdtempSync(join(folder, `.v${BLENDER_MCP_VERSION}-`))
  try {
    const built = join(stage, 'built')
    mkdirSync(built)
    const tarball = join(stage, 'server.tar.gz')
    await download(pins.server, tarball)
    const untar = Bun.spawnSync(['tar', 'xzf', tarball, '-C', stage], { stderr: 'pipe' })
    if (untar.exitCode !== 0) throw new Error(`unpacking ${pins.server.url} failed: ${untar.stderr.toString()}`)
    renameSync(join(stage, pins.server.folder, 'rust-blender-mcp'), join(built, 'rust-blender-mcp'))
    if (!(await holds(join(built, 'rust-blender-mcp'), pins.server.binary))) throw new Error(`the server in ${pins.server.url} is not the pinned binary`)
    await download(pins.bridge, join(built, 'bmcp_bridge.so'))
    try {
      renameSync(built, root)
    } catch (error) {
      // Another install published first. Its files must be the pinned ones too.
      if (!['ENOTEMPTY', 'EEXIST'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
    }
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
  if (!(await sound())) throw new Error(`${root} holds files that are not the pinned rust-blender-mcp ${BLENDER_MCP_VERSION}: delete that folder and install again`)
  return ready()
}

if (import.meta.main) {
  const folder = process.argv[2]
  if (folder === undefined) throw new Error('usage: bun sidecar/src/blender/install.ts <folder outside the repo>')
  console.log(JSON.stringify(await installBlenderMcp(folder)))
}
