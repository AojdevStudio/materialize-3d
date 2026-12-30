/**
 * What a file in a project is, by its path in the project (`rel`, with `/` between folders): the person's or the
 * agent's, how the window shows it, and whether it is a part or a print file. The sidecar's folder summary, the
 * desktop window, and the phone all read these rules, so the sidebar's counts and what the window shows cannot split.
 * This file imports only the protocol and the window's extension lists, so the window and the phone can share it.
 */
import EXTENSIONS from '../../src/studio/extensions.json'
import { REFS_DIR } from './protocol'

/**
 * How the window shows a file, by its extension. The lists are in `src/studio/extensions.json`, which a test in
 * `src-tauri/src/studio/files.rs` holds Rust's served content types to.
 */
const KINDS = ['html', 'model', 'image', 'text'] as const satisfies readonly (keyof typeof EXTENSIONS)[]
export type FileKind = (typeof KINDS)[number] | 'other'

/** Media types for every model extension in `src/studio/extensions.json`, matching Rust's file server. */
const MODEL_MEDIA_TYPES: Record<string, string> = {
  stl: 'model/stl',
  '3mf': 'model/3mf',
  glb: 'model/gltf-binary',
  gltf: 'model/gltf+json',
}

/** A file's extension in lower case, without its dot. Empty when its name has none, as for `Makefile`, `stl`, or `.env`. */
export function extensionOf(rel: string): string {
  const name = rel.slice(rel.lastIndexOf('/') + 1)
  const dot = name.lastIndexOf('.')
  return dot <= 0 ? '' : name.slice(dot + 1).toLowerCase()
}

export function fileKind(rel: string): FileKind {
  const ext = extensionOf(rel)
  return KINDS.find((kind) => EXTENSIONS[kind].includes(ext)) ?? 'other'
}

export function modelMediaType(rel: string): string | undefined {
  return fileKind(rel) === 'model' ? MODEL_MEDIA_TYPES[extensionOf(rel)] : undefined
}

/** The sidecar saves the person's attachments in the top `refs/` folder. Every other file in a project is the agent's. */
export const isAgentFile = (rel: string) => !rel.startsWith(`${REFS_DIR}/`)

/**
 * Whether a file is a part: a model file the agent made, of a kind the window shows as a model. The desktop asks about
 * usage data once any project holds one.
 */
export const isPart = (rel: string) => isAgentFile(rel) && fileKind(rel) === 'model'

/**
 * Whether a file is a print file: a 3MF the agent made. The sidebar's count, the print files bar, and the Files tab all
 * read this one rule.
 */
export const isPrintFile = (rel: string) => isAgentFile(rel) && extensionOf(rel) === '3mf'
