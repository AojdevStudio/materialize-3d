/** A project folder as the sidebar sees it, and the model files a paired phone can list and read in it. */
import { closeSync, constants, createReadStream, type Dirent, existsSync, fstatSync, lstatSync, openSync, readdirSync, readSync, realpathSync, statSync } from 'node:fs'
import { extname, join, sep } from 'node:path'
import { Readable } from 'node:stream'
import { isPart, isPrintFile } from './fileKinds'
import { type ModelFile, SKIPPED } from './protocol'

/** Whether the file list skips a folder or file of this name. Rust's file list skips the same names. */
export const skipped = (name: string) => name.startsWith('.') || SKIPPED.some((skip) => skip === name)

/** The model files a phone can list and read, by extension, with the content type each is sent as. */
const MODEL_TYPES: Record<string, string> = { '.stl': 'model/stl', '.3mf': 'model/3mf', '.glb': 'model/gltf-binary' }

/**
 * What a project's folder holds for the sidebar: how many print files (`isPrintFile`) and parts (`isPart`) it holds,
 * and when a file in it last changed. Folders the file list skips are skipped here too. A folder not made yet is empty.
 */
export function folderSummary(root: string): { printFiles: number; parts: number; newestMs: number; missingFolder?: true } {
  const summary = { printFiles: 0, parts: 0, newestMs: 0 }
  if (!existsSync(root)) return { ...summary, missingFolder: true }
  const walk = (dir: string, rel: string) => {
    let entries: Dirent[]
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch (error) {
      // The agent may remove a folder while it is read. A folder that is gone holds nothing to count.
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return
      throw error
    }
    for (const entry of entries) {
      if (skipped(entry.name)) continue
      const path = join(dir, entry.name)
      const entryRel = rel === '' ? entry.name : `${rel}/${entry.name}`
      if (entry.isDirectory()) walk(path, entryRel)
      else if (entry.isFile()) {
        // Likewise a file removed since the folder was read.
        const stat = statSync(path, { throwIfNoEntry: false })
        if (stat === undefined) continue
        summary.newestMs = Math.max(summary.newestMs, stat.mtimeMs)
        if (isPrintFile(entryRel)) summary.printFiles++
        if (isPart(entryRel)) summary.parts++
      }
    }
  }
  walk(root, '')
  return summary
}

/**
 * A chat's folder where it really is: `unmade` before the agent made it, and `link` when the folder is a link, which
 * is refused, so the files a phone lists and reads stay under the projects folder.
 */
export function chatFolder(projectsDir: string, id: string): { real: string } | 'unmade' | 'link' {
  const folder = join(projectsDir, id)
  if (!existsSync(folder)) return 'unmade'
  const real = join(realpathSync.native(projectsDir), id)
  return realpathSync.native(folder) === real ? { real } : 'link'
}

/** The model files in a chat's real folder, from `chatFolder`, newest first. Names the file list skips, and links, are left out. */
export function modelFiles(folder: { real: string }): ModelFile[] {
  const files: ModelFile[] = []
  // A folder is read, and a file measured, only while its real path is the one its name spells, so a folder swapped for
  // a link during the walk is passed over, not followed. One removed meanwhile is passed over too.
  const here = (path: string) => {
    try {
      return realpathSync.native(path) === path
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return false
      throw error
    }
  }
  const walk = (dir: string, rel: string) => {
    if (!here(dir)) return
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (skipped(entry.name)) continue
      const path = join(dir, entry.name)
      const name = rel === '' ? entry.name : `${rel}/${entry.name}`
      if (entry.isDirectory()) walk(path, name)
      else if (entry.isFile() && MODEL_TYPES[extname(entry.name).toLowerCase()] !== undefined) {
        const found = lstatSync(path, { throwIfNoEntry: false })
        if (found?.isFile() === true && here(path)) files.push({ rel: name, size: found.size, modifiedMs: found.mtimeMs })
      }
    }
  }
  walk(folder.real, '')
  return files.sort((a, b) => b.modifiedMs - a.modifiedMs)
}

/**
 * The bytes of one model file that `modelFiles` lists, by its `rel` in a chat's real folder, with its content type.
 * Undefined for anything else: a name the file list skips, a file that is not a model, one outside the folder, or one
 * reached through a link.
 */
export function openModelFile(folder: { real: string }, rel: string): { bytes: ReadableStream<Uint8Array>; type: string } | undefined {
  const type = MODEL_TYPES[extname(rel).toLowerCase()]
  return type === undefined ? undefined : openFile(folder, rel, type)
}

const PHOTO_TYPES: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.heic': 'image/heic', '.heif': 'image/heif', '.bmp': 'image/bmp', '.tif': 'image/tiff', '.tiff': 'image/tiff',
}

export function openPhoto(folder: { real: string }, rel: string) {
  const type = PHOTO_TYPES[extname(rel).toLowerCase()]
  return type === undefined ? undefined : openFile(folder, rel, type)
}

/** What a preview must be: the first bytes of every PNG, and far more than the 2000 pixel picture the helper draws needs. */
const PREVIEW = { starts: Buffer.from('89504e470d0a1a0a', 'hex'), most: 4 * 1024 * 1024 }

/** The picture the app's modeling helper drew of the design last (`render_preview` in `templates/m3d.py`). */
export function openPreview(folder: { real: string }) {
  return openFile(folder, 'build/preview.png', 'image/png', PREVIEW)
}

function openFile(folder: { real: string }, rel: string, type: string, only?: typeof PREVIEW) {
  if (rel.split('/').some(skipped)) return undefined
  const named = join(folder.real, rel)
  try {
    // The list leaves links out, so a read takes only a regular file inside the folder whose name spells its real path.
    // A `..` part is already a skipped name, so the inside check guards the same rule a second way, as `inside` in chat.ts does.
    if (!named.startsWith(`${folder.real}${sep}`) || realpathSync.native(named) !== named || !statSync(named).isFile()) return undefined
  } catch {
    return undefined
  }
  // The bytes stream from the file opened here, checked to be the one named, so a swap after the check serves
  // nothing, and a large model is never held in memory whole. The stream closes the file when it ends.
  // Opened without waiting, so a pipe put in the file's place cannot hold the sidecar before the check refuses it.
  let fd: number | undefined
  try {
    fd = openSync(named, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const opened = fstatSync(fd)
    const there = lstatSync(named)
    if (!opened.isFile() || opened.ino !== there.ino || opened.dev !== there.dev || realpathSync.native(named) !== named) return undefined
    if (only !== undefined) {
      const header = Buffer.alloc(only.starts.length)
      readSync(fd, header, 0, header.length, 0)
      if (opened.size > only.most || !header.equals(only.starts)) return undefined
    }
    const stream = createReadStream(named, { fd, start: 0, ...(only === undefined ? {} : { end: only.most - 1 }) })
    fd = undefined
    return { bytes: Readable.toWeb(stream) as ReadableStream<Uint8Array>, type }
  } catch {
    return undefined
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}
