/**
 * The one pinned build of rust-blender-mcp the Blender engine runs, and the files that make it up. The packaged app,
 * CI, and the tests read these pins, so a new version changes this file only.
 */

export const BLENDER_MCP_VERSION = '0.5.0'
export const BLENDER_MCP_COMMIT = '9feab48b0562fda7ccab701a8498ae91c248ac11'
const RELEASE = `https://github.com/EL4CTEO/rust-blender-mcp/releases/download/v${BLENDER_MCP_VERSION}`

/** The oldest Blender the bridge runs in. */
export const MIN_BLENDER = '4.2'

/** The platforms the app ships on, as the release names them. */
export type Platform = 'linux-x64' | 'linux-arm64' | 'macos-arm64' | 'macos-x64'

/** A file of the release and the sha256 it must have. */
export interface Pinned {
  url: string
  sha256: string
}

/**
 * Each platform's server, a tarball whose folder holds the `rust-blender-mcp` binary, with the binary's own sha256 so
 * the file that runs is checked too, and its bridge, the native module Blender imports. Only these two run: the
 * Blender extension of the release is never installed, because the adapter loads the bridge into a Blender it starts.
 */
export const PINS: Record<Platform, { server: Pinned & { folder: string; binary: string }; bridge: Pinned }> = {
  'linux-x64': {
    server: {
      url: `${RELEASE}/rust-blender-mcp-x86_64-unknown-linux-gnu.tar.gz`,
      sha256: '60c5b0db6eba8b153339986c5e570ae0a348584251c030d13b66a5ff3089219a',
      folder: 'rust-blender-mcp-x86_64-unknown-linux-gnu',
      binary: '615fcb08fb1812ec77e7310d2bee2b5a76b8b2e1129180675274583c2ab2a9dc',
    },
    bridge: { url: `${RELEASE}/bmcp_bridge-linux-x64.so`, sha256: '25f72d528172a0dcc30bb2db01ba0dbf9676bf88c47e21d717a284efe72aa034' },
  },
  'linux-arm64': {
    server: {
      url: `${RELEASE}/rust-blender-mcp-aarch64-unknown-linux-gnu.tar.gz`,
      sha256: '96f24eb8f273eff47372f642aea9a76efbfb894599492995cfe65fa4893622ca',
      folder: 'rust-blender-mcp-aarch64-unknown-linux-gnu',
      binary: 'd80d093e6d9ba1690f51274d58961da5df4d094ad691d1652205db130f309086',
    },
    bridge: { url: `${RELEASE}/bmcp_bridge-linux-arm64.so`, sha256: '6a3eff5250504781a5d82048eb5b4153ca61de156d244a21fcf5b815739ce24a' },
  },
  'macos-arm64': {
    server: {
      url: `${RELEASE}/rust-blender-mcp-aarch64-apple-darwin.tar.gz`,
      sha256: 'dc50f81592529e107ce3b0ad299a02774bfbd491a43502a4acf5ff27ae6b9fbb',
      folder: 'rust-blender-mcp-aarch64-apple-darwin',
      binary: '713d8cc822c5ebc00bed5963c382b7b3da2fe867358e9b64b00f00a18b4ee187',
    },
    bridge: { url: `${RELEASE}/bmcp_bridge-macos-arm64.so`, sha256: '9c28345cb6dc2ea788aea040895029ebbca76014aaf1f1add5aeff29c007a451' },
  },
  'macos-x64': {
    server: {
      url: `${RELEASE}/rust-blender-mcp-x86_64-apple-darwin.tar.gz`,
      sha256: '1df74deacfe45bc69122e7189aca92d5f2affa89bb71d9140da04fe6e6a0a7c4',
      folder: 'rust-blender-mcp-x86_64-apple-darwin',
      binary: 'f0031186a6779576fb42a6a173a391228744312c9efcf8a0b71841875475b78b',
    },
    bridge: { url: `${RELEASE}/bmcp_bridge-macos-x64.so`, sha256: '93b47a814b6bb75a53b6a037046e0f8fcc9f8e739cb23a9e41fdc135b1595907' },
  },
}

/**
 * The tools the pinned server lists, in its order. A server that lists others is not the pinned one, and the adapter
 * refuses it. `session` is left out of the agent's tools: the adapter owns the Blender each project runs.
 */
export const SERVER_TOOLS = [
  'animate',
  'assets',
  'bake',
  'batch',
  'exec',
  'file',
  'inspect',
  'look',
  'material',
  'measure',
  'mesh_edit',
  'modifier',
  'nodes',
  'object',
  'render',
  'scene',
  'session',
  'set',
  'stage',
  'undo',
  'uv',
] as const

export type ServerTool = (typeof SERVER_TOOLS)[number]

export const BLENDER_REBUILD_TOOL = 'rebuild'
/** The server's session control and downloads stay private to the adapter. */
export const BLENDER_AGENT_TOOLS: readonly (ServerTool | typeof BLENDER_REBUILD_TOOL)[] = [
  ...SERVER_TOOLS.filter((name) => name !== 'session' && name !== 'assets'),
  BLENDER_REBUILD_TOOL,
]

/** The platform this process runs on, or null where the app does not ship. */
export function platform(): Platform | null {
  if (process.platform === 'linux' && process.arch === 'x64') return 'linux-x64'
  if (process.platform === 'linux' && process.arch === 'arm64') return 'linux-arm64'
  if (process.platform === 'darwin') return process.arch === 'arm64' ? 'macos-arm64' : 'macos-x64'
  return null
}
