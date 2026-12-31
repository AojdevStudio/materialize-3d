/**
 * Saved versions of a project: immutable snapshots kept inside `.m3d/versions/` using content-addressed read-only
 * blobs (`COPYFILE_FICLONE` CoW clones from live files, then hard-linked into each `v<N>/files/`). A later write in
 * place to any live file touches a different inode and can never alter a saved version. Publishing a version is one
 * directory rename (`renameSync`), and going back uses the same private staging folder and atomic `exchange` swap as
 * local size rebuilds.
 */
import { createHash } from 'node:crypto'
import {
  chmodSync,
  constants,
  copyFileSync,
  type Dirent,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { VERSIONS_DIR } from './agent'
import { fileKind, isPart, isPrintFile } from './fileKinds'
import { chatFolder, skipped } from './folder'
import {
  META_DIR,
  type Project,
  REFS_DIR,
  type RestoreVersionResult,
  type SaveVersionResult,
  type VersionSizeValue,
  type VersionSource,
  type VersionSummary,
  type VersionsView,
} from './protocol'
import { exchange, OWNED, REBUILD_PREFIX, removeTree, wasResized } from './rebuild'
import { getSizes } from './sizes'

const BLOBS_DIR = 'blobs'
const CURRENT_FILE = 'current.json'
const RESTORED_FILE = join(META_DIR, 'restored')
const RESIZED_FILE = join(META_DIR, 'resized')
const TMP_PREFIX = '.tmp-'
const VERSION_DIR_RE = /^v([1-9]\d*)$/
const MAX_PARAMS_BYTES = 256 * 1024

export type VersionFileEntry = {
  rel: string
  sha256: string
  size: number
  modifiedMs: number
  mode: number
}

export type VersionManifest = VersionSummary & {
  version: 1
  files: VersionFileEntry[]
}

type CurrentPointer = { current: number }
type RestoredMarker = { version: number; label: string; restoredAtMs: number }

/**
 * Whether a project-relative path belongs to a design version snapshot.
 * Includes models, print files, guides, drawings, preview, params.json, sizes.json, build/, and Blender/glTF assets.
 * Never includes refs/, hidden folders (.m3d), or skipped tool directories.
 */
export function isVersionFile(rel: string): boolean {
  const parts = rel.split('/')
  if (parts.length === 0 || parts.some((part) => part === '' || skipped(part))) return false
  if (parts[0] === REFS_DIR) return false
  const lower = rel.toLowerCase()
  if (lower === 'params.json' || lower === 'sizes.json') return true
  if (lower.startsWith('build/')) return true
  if (fileKind(rel) === 'model') return true
  if (lower.endsWith('.bin') || lower.endsWith('.blend')) return true
  // A script beside `build/` can shape the part too, so an old part never comes back beside a newer one.
  if (lower.endsWith('.py') || lower.endsWith('.scad')) return true
  const base = parts[parts.length - 1]!.toLowerCase()
  if (!rel.includes('/') && fileKind(rel) === 'html' && (base.startsWith('guide') || base.startsWith('drawing'))) return true
  if (base.startsWith('drawing') && (fileKind(rel) === 'html' || fileKind(rel) === 'image')) return true
  return false
}

function fmtMm(value: number): string {
  const rounded = Number(value.toFixed(3))
  return String(rounded)
}

/** Cleans a user's prompt into one short readable sentence for the compare header. */
export function cleanPrompt(raw: string): string | undefined {
  const line = raw
    .split(/\r?\n/)
    .map((part) => part.trim())
    .find((part) => part.length > 0)
  if (!line) return undefined
  const collapsed = line.replace(/\s+/g, ' ').replace(/^["'“”]+|["'“”]+$/g, '').trim()
  if (!collapsed) return undefined
  if (collapsed.length <= 160) return collapsed
  const cut = collapsed.slice(0, 159)
  const space = cut.lastIndexOf(' ')
  return `${(space > 80 ? cut.slice(0, space) : cut).trimEnd()}…`
}

/** Names a turn-made version from a few of the person's own words. */
export function labelFromPrompt(raw: string | undefined, fallback = 'Updated design'): string {
  const cleaned = raw ? cleanPrompt(raw) : undefined
  if (!cleaned) return fallback
  const sentence = cleaned.split(/(?<=[.!?])\s+/)[0] ?? cleaned
  const words = sentence.split(' ')
  if (sentence.length <= 44 && words.length <= 8) return sentence.replace(/[.]+$/, '')
  let out = ''
  for (const word of words) {
    const next = out ? `${out} ${word}` : word
    if (next.length > 42 && out.length > 0) break
    out = next
    if (out.split(' ').length >= 7) break
  }
  return `${out.replace(/[,;:.]+$/, '')}…`
}

/** Names a locally resized version from the sizes that changed compared to the previous saved version. */
export function labelFromSizeChanges(prev: VersionSizeValue[], next: VersionSizeValue[]): string {
  const prevMap = new Map(prev.map((s) => [s.id, s]))
  const changed: { label: string; from: number; to: number }[] = []
  for (const item of next) {
    const before = prevMap.get(item.id)
    if (before && Math.abs(item.value - before.value) > 1e-6) {
      changed.push({ label: item.label, from: before.value, to: item.value })
    }
  }
  if (changed.length === 1) {
    const [only] = changed
    return `${only!.label}, ${fmtMm(only!.from)} to ${fmtMm(only!.to)} mm`
  }
  if (changed.length === 2) {
    return changed.map((c) => `${c.label} ${fmtMm(c.to)} mm`).join(', ')
  }
  if (changed.length > 2) {
    return `${changed[0]!.label} ${fmtMm(changed[0]!.to)} mm, ${changed[1]!.label} ${fmtMm(changed[1]!.to)} mm, +${changed.length - 2} more`
  }
  if (next.length > 0) return `${next[0]!.label} ${fmtMm(next[0]!.value)} mm`
  return 'Adjusted sizes'
}

function sha256File(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

function stamp(path: string): string {
  const { dev, ino, size, mtimeNs } = lstatSync(path, { bigint: true })
  return `${dev}:${ino}:${size}:${mtimeNs}`
}

function regularHere(path: string): boolean {
  try {
    const stat = lstatSync(path, { throwIfNoEntry: false })
    return stat?.isFile() === true && realpathSync.native(path) === path
  } catch {
    return false
  }
}

type LiveScan = {
  files: VersionFileEntry[]
  fingerprint: string
  modelRel: string | undefined
  previewRel: string | undefined
  hasPrint: boolean
  printOutdated: boolean
}

function scanLive(folder: string): LiveScan {
  const files: VersionFileEntry[] = []
  const walk = (dir: string, rel: string) => {
    let entries: Dirent[]
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (skipped(entry.name)) continue
      const childRel = rel === '' ? entry.name : `${rel}/${entry.name}`
      if (rel === '' && entry.name === REFS_DIR) continue
      const path = join(dir, entry.name)
      if (entry.isDirectory()) {
        try {
          if (realpathSync.native(path) === path) walk(path, childRel)
        } catch {}
      } else if (entry.isFile() && isVersionFile(childRel) && regularHere(path)) {
        const stat = lstatSync(path)
        files.push({
          rel: childRel,
          sha256: sha256File(path),
          size: stat.size,
          modifiedMs: Math.round(stat.mtimeMs),
          mode: stat.mode & 0o777,
        })
      }
    }
  }
  walk(folder, '')
  files.sort((a, b) => a.rel.localeCompare(b.rel))
  const fingerprint = createHash('sha256')
    .update(files.map((file) => `${file.rel}\0${file.sha256}`).join('\n'))
    .digest('hex')

  const nonPrintModels = files
    .filter((f) => isPart(f.rel) && !isPrintFile(f.rel))
    .sort((a, b) => b.modifiedMs - a.modifiedMs || a.rel.localeCompare(b.rel))
  const prints = files
    .filter((f) => isPrintFile(f.rel))
    .sort((a, b) => b.modifiedMs - a.modifiedMs || a.rel.localeCompare(b.rel))
  const primaryModel = nonPrintModels[0] ?? prints[0]
  const preview = files.find((f) => f.rel.toLowerCase() === 'build/preview.png')
  const hasPrint = prints.length > 0
  const printOutdated = Boolean(
    hasPrint && primaryModel && !isPrintFile(primaryModel.rel) && prints[0]!.modifiedMs + 2_000 < primaryModel.modifiedMs,
  )

  return {
    files,
    fingerprint,
    modelRel: primaryModel?.rel,
    previewRel: preview?.rel,
    hasPrint,
    printOutdated,
  }
}

function readParamsObject(folder: string): Record<string, unknown> | undefined {
  const path = join(folder, 'params.json')
  if (!regularHere(path)) return undefined
  try {
    const stat = lstatSync(path)
    if (stat.size > MAX_PARAMS_BYTES) return undefined
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'))
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
  } catch {}
  return undefined
}

function readSizesSnapshot(projectsDir: string, project: Project): VersionSizeValue[] {
  const got = getSizes(projectsDir, project)
  return got.sizes.map(({ id, label, value, unit, path }) => ({ id, label, value, unit, path }))
}

function toSummary(manifest: VersionManifest): VersionSummary {
  const {
    number,
    createdMs,
    source,
    label,
    prompt,
    assistantEntryId,
    modelRel,
    previewRel,
    hasPrint,
    printOutdated,
    sizes,
    params,
    checks,
    fingerprint,
  } = manifest
  return {
    number,
    createdMs,
    source,
    label,
    ...(prompt === undefined ? {} : { prompt }),
    ...(assistantEntryId === undefined ? {} : { assistantEntryId }),
    modelRel,
    ...(previewRel === undefined ? {} : { previewRel }),
    hasPrint,
    printOutdated,
    sizes,
    ...(params === undefined ? {} : { params }),
    checks,
    fingerprint,
  }
}

function readManifest(versionsRoot: string, number: number): VersionManifest | undefined {
  const dir = join(versionsRoot, `v${number}`)
  const manifestPath = join(dir, 'manifest.json')
  if (!regularHere(manifestPath)) return undefined
  try {
    const parsed = JSON.parse(readFileSync(manifestPath, 'utf8')) as VersionManifest
    if (parsed?.version !== 1 || parsed.number !== number || !Array.isArray(parsed.files) || typeof parsed.fingerprint !== 'string') {
      return undefined
    }
    return parsed
  } catch {
    return undefined
  }
}

function readAllManifests(folder: string): VersionManifest[] {
  const root = join(folder, VERSIONS_DIR)
  let entries: Dirent[]
  try {
    entries = readdirSync(root, { withFileTypes: true })
  } catch {
    return []
  }
  const numbers: number[] = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const match = VERSION_DIR_RE.exec(entry.name)
    if (match) numbers.push(Number(match[1]))
  }
  numbers.sort((a, b) => a - b)
  const manifests: VersionManifest[] = []
  for (const number of numbers) {
    const manifest = readManifest(root, number)
    if (manifest) manifests.push(manifest)
  }
  return manifests
}

function readCurrentPointer(folder: string): number | null {
  const path = join(folder, VERSIONS_DIR, CURRENT_FILE)
  if (!regularHere(path)) return null
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<CurrentPointer>
    return typeof parsed.current === 'number' && Number.isInteger(parsed.current) && parsed.current >= 1 ? parsed.current : null
  } catch {
    return null
  }
}

function writeCurrentPointer(versionsRoot: string, current: number): void {
  mkdirSync(versionsRoot, { recursive: true })
  const tmp = join(versionsRoot, `${TMP_PREFIX}cur-${crypto.randomUUID()}`)
  writeFileSync(tmp, JSON.stringify({ current }) + '\n')
  renameSync(tmp, join(versionsRoot, CURRENT_FILE))
}

function resolveCurrent(manifests: VersionManifest[], pointer: number | null, liveFingerprint: string): { current: number | null; unsaved: boolean } {
  if (manifests.length === 0) return { current: null, unsaved: false }
  const pointed = pointer !== null ? manifests.find((m) => m.number === pointer) : undefined
  if (pointed && pointed.fingerprint === liveFingerprint) {
    return { current: pointed.number, unsaved: false }
  }
  // After a crash right between publishing v<N> and updating current.json, match the live fingerprint to recover cleanly.
  for (let i = manifests.length - 1; i >= 0; i--) {
    if (manifests[i]!.fingerprint === liveFingerprint) {
      return { current: manifests[i]!.number, unsaved: false }
    }
  }
  return { current: pointed?.number ?? manifests[manifests.length - 1]!.number, unsaved: true }
}

/** Ensures a blob for `src` exists at `blobs/<sha256>` as an immutable `0o444` file on a distinct inode from `src`. */
function ensureBlob(versionsRoot: string, src: string, sha256: string): string {
  const blobsDir = join(versionsRoot, BLOBS_DIR)
  mkdirSync(blobsDir, { recursive: true })
  const target = join(blobsDir, sha256)
  if (regularHere(target)) return target
  const tmp = join(versionsRoot, `${TMP_PREFIX}blob-${crypto.randomUUID()}`)
  try {
    // COPYFILE_FICLONE uses APFS/btrfs/XFS CoW reflink (0 extra blocks, distinct inode) and falls back to copy on ext4.
    copyFileSync(src, tmp, constants.COPYFILE_FICLONE)
    chmodSync(tmp, 0o444)
    renameSync(tmp, target)
    return target
  } catch (error) {
    rmSync(tmp, { force: true })
    if (regularHere(target)) return target
    throw error
  }
}

/** Removes any incomplete `.tmp-*` version staging files or folders left behind by a crash. Fast at startup. */
export function sweepVersions(projectsDir: string): void {
  let projects: Dirent[]
  try {
    projects = readdirSync(projectsDir, { withFileTypes: true })
  } catch {
    return
  }
  for (const project of projects) {
    if (!project.isDirectory() || project.name.startsWith('.')) continue
    const root = join(projectsDir, project.name, VERSIONS_DIR)
    let entries: Dirent[]
    try {
      entries = readdirSync(root, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (!entry.name.startsWith(TMP_PREFIX)) continue
      try {
        removeTree(join(root, entry.name))
      } catch {
        console.error(JSON.stringify({ event: 'versions.sweep.failed', project: project.name, name: entry.name }))
      }
    }
  }
}

/** Reads the current versions list for a project without writing anything. */
export function readVersions(projectsDir: string, projectId: string): VersionsView {
  const found = chatFolder(projectsDir, projectId)
  if (typeof found === 'string') return { project: projectId, versions: [], current: null, unsaved: false }
  const manifests = readAllManifests(found.real)
  if (manifests.length === 0) return { project: projectId, versions: [], current: null, unsaved: false }
  const live = scanLive(found.real)
  const pointer = readCurrentPointer(found.real)
  const { current, unsaved } = resolveCurrent(manifests, pointer, live.fingerprint)
  return {
    project: projectId,
    versions: manifests.map(toSummary),
    current,
    unsaved: live.modelRel !== undefined && unsaved,
  }
}

export type SaveVersionInput = {
  source: VersionSource
  label?: string
  prompt?: string
  assistantEntryId?: number
  checks?: string[]
  /** When true, saves only if no version exists yet (for legacy pre-feature designs). */
  onlyIfEmpty?: boolean
}

/**
 * Atomically captures the live project state as a new immutable version inside `.m3d/versions/v<N>/`.
 * Returns `{ created: false }` when the live folder has no part or matches the current version byte-for-byte.
 */
export function saveVersion(projectsDir: string, project: Project, input: SaveVersionInput): SaveVersionResult {
  const found = chatFolder(projectsDir, project.id)
  if (typeof found === 'string') return { ok: false, reason: 'This design has no files yet.' }
  const folder = found.real
  const manifests = readAllManifests(folder)
  if (input.onlyIfEmpty && manifests.length > 0) {
    const view = readVersions(projectsDir, project.id)
    const current = view.versions.find((v) => v.number === view.current) ?? view.versions[view.versions.length - 1]!
    return { ok: true, created: false, version: current, view }
  }
  const live = scanLive(folder)
  if (!live.modelRel) return { ok: false, reason: 'There is no built part to save yet.' }

  const pointer = readCurrentPointer(folder)
  const { current: currentNum, unsaved } = resolveCurrent(manifests, pointer, live.fingerprint)
  if (manifests.length > 0 && !unsaved) {
    const existing = manifests.find((m) => m.number === currentNum) ?? manifests[manifests.length - 1]!
    if (pointer !== existing.number) writeCurrentPointer(join(folder, VERSIONS_DIR), existing.number)
    const view = readVersions(projectsDir, project.id)
    return { ok: true, created: false, version: toSummary(existing), view }
  }

  const nextNumber = (manifests[manifests.length - 1]?.number ?? 0) + 1
  const sizes = readSizesSnapshot(projectsDir, project)
  const params = readParamsObject(folder)
  const prevManifest = currentNum !== null ? manifests.find((m) => m.number === currentNum) : manifests[manifests.length - 1]
  const label =
    input.label?.trim() ||
    (input.source === 'sizes'
      ? labelFromSizeChanges(prevManifest?.sizes ?? [], sizes)
      : input.source === 'initial'
        ? input.prompt
          ? labelFromPrompt(input.prompt, 'First version')
          : sizes.length > 0
            ? `${sizes[0]!.label} ${fmtMm(sizes[0]!.value)} mm`
            : 'First version'
        : input.source === 'turn'
          ? labelFromPrompt(input.prompt, 'Updated design')
          : labelFromSizeChanges(prevManifest?.sizes ?? [], sizes))

  const prompt = input.prompt ? cleanPrompt(input.prompt) : undefined
  const manifest: VersionManifest = {
    version: 1,
    number: nextNumber,
    createdMs: Date.now(),
    source: input.source,
    label,
    ...(prompt === undefined ? {} : { prompt }),
    ...(input.assistantEntryId === undefined ? {} : { assistantEntryId: input.assistantEntryId }),
    modelRel: live.modelRel,
    ...(live.previewRel === undefined ? {} : { previewRel: live.previewRel }),
    hasPrint: live.hasPrint,
    printOutdated: live.printOutdated,
    sizes,
    ...(params === undefined ? {} : { params }),
    checks: input.checks ?? [],
    fingerprint: live.fingerprint,
    files: live.files,
  }

  const versionsRoot = join(folder, VERSIONS_DIR)
  mkdirSync(versionsRoot, { recursive: true })
  const tmpDir = join(versionsRoot, `${TMP_PREFIX}v-${crypto.randomUUID()}`)
  const filesDir = join(tmpDir, 'files')
  mkdirSync(filesDir, { recursive: true })
  try {
    for (const entry of live.files) {
      const blob = ensureBlob(versionsRoot, join(folder, entry.rel), entry.sha256)
      const dest = join(filesDir, entry.rel)
      mkdirSync(dirname(dest), { recursive: true })
      linkSync(blob, dest)
    }
    writeFileSync(join(tmpDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
    const finalDir = join(versionsRoot, `v${nextNumber}`)
    renameSync(tmpDir, finalDir)
    writeCurrentPointer(versionsRoot, nextNumber)
  } catch (error) {
    try {
      removeTree(tmpDir)
    } catch {}
    throw error
  }

  const view = readVersions(projectsDir, project.id)
  console.error(JSON.stringify({ event: 'versions.saved', project: project.id, version: nextNumber, source: input.source, files: live.files.length }))
  return { ok: true, created: true, version: toSummary(manifest), view }
}

function collectLiveStamps(folder: string, stamps: Map<string, string>, rel = ''): void {
  const dir = join(folder, rel)
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (skipped(entry.name)) continue
    const name = rel === '' ? entry.name : `${rel}/${entry.name}`
    if (entry.isDirectory()) collectLiveStamps(folder, stamps, name)
    else if (entry.isFile()) stamps.set(name, stamp(join(folder, name)))
  }
}

/** Links non-versioned files (refs/, .m3d/versions/, skipped dirs, user notes) into the restore staging tree. */
function assembleRestoreBase(
  source: string,
  target: string,
  original: Map<string, string>,
  onEdit: () => void,
  restoreModes: [string, number][],
  rel = '',
  inSkipped = false,
): void {
  const sourceDir = join(source, rel)
  const stat = lstatSync(sourceDir)
  if (!stat.isDirectory()) throw new Error('The design folder changed.')
  const targetDir = join(target, rel)
  const mode = stat.mode & 0o777
  const writable = mode | 0o700
  mkdirSync(targetDir, { mode: writable })
  if (mode !== writable) restoreModes.push([targetDir, mode])
  for (const entry of readdirSync(sourceDir, { withFileTypes: true })) {
    const name = rel === '' ? entry.name : `${rel}/${entry.name}`
    const childSkipped = inSkipped || skipped(entry.name)
    if (entry.isDirectory()) {
      assembleRestoreBase(source, target, original, onEdit, restoreModes, name, childSkipped)
    } else if (entry.isFile()) {
      const from = join(source, name)
      if (!childSkipped) {
        if (stamp(from) !== original.get(name)) onEdit()
        original.delete(name)
        // Versioned files are replaced cleanly from the target version's immutable snapshot below.
        if (isVersionFile(name)) continue
      } else {
        const lower = name.toLowerCase()
        if (
          lower === RESIZED_FILE.toLowerCase() ||
          lower === RESTORED_FILE.toLowerCase() ||
          lower === join(VERSIONS_DIR, CURRENT_FILE).toLowerCase()
        ) {
          continue
        }
      }
      linkSync(from, join(target, name))
    } else if (entry.isSymbolicLink() && childSkipped) {
      const lower = name.toLowerCase()
      if (lower === RESIZED_FILE.toLowerCase() || lower === RESTORED_FILE.toLowerCase()) continue
      symlinkSync(readlinkSync(join(source, name)), join(target, name))
    } else {
      throw new Error('The design contains a link or a special file.')
    }
  }
}

/** Removes empty directories left behind when a restored version omits folders like `print/` that a newer version had. */
function pruneEmptyNonSkippedDirs(root: string, rel = ''): boolean {
  const dir = join(root, rel)
  let entries: Dirent[]
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return false
  }
  let hasAnything = false
  for (const entry of entries) {
    if (skipped(entry.name) || (rel === '' && entry.name === REFS_DIR)) {
      hasAnything = true
      continue
    }
    const childRel = rel === '' ? entry.name : `${rel}/${entry.name}`
    if (entry.isDirectory()) {
      if (pruneEmptyNonSkippedDirs(root, childRel)) hasAnything = true
    } else {
      hasAnything = true
    }
  }
  if (!hasAnything && rel !== '') {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {}
    return false
  }
  return true
}

/**
 * Atomically makes `targetNumber` the live version through a private staging folder and `exchange` swap.
 * First saves the live state as a new version if it had unsaved changes, so going back never loses work.
 * Restores each file's saved `modifiedMs` so `madeBefore` print-file rules hold identically to when the version was made.
 */
export function restoreVersion(projectsDir: string, project: Project, targetNumber: number): RestoreVersionResult {
  const found = chatFolder(projectsDir, project.id)
  if (typeof found === 'string') return { ok: false, reason: 'This design folder could not be found.' }
  const folder = found.real
  let manifests = readAllManifests(folder)
  const target = manifests.find((m) => m.number === targetNumber)
  if (!target) return { ok: false, reason: `Version ${targetNumber} could not be found.` }

  const liveBefore = scanLive(folder)
  const pointerBefore = readCurrentPointer(folder)
  const stateBefore = resolveCurrent(manifests, pointerBefore, liveBefore.fingerprint)

  // Already on the target version with no unsaved edits: idempotent no-op.
  if (stateBefore.current === targetNumber && !stateBefore.unsaved) {
    if (pointerBefore !== targetNumber) writeCurrentPointer(join(folder, VERSIONS_DIR), targetNumber)
    return { ok: true, restored: toSummary(target), view: readVersions(projectsDir, project.id) }
  }

  // First keep the current live state if it has not been saved yet, so nothing is ever lost by going back.
  let savedBefore: VersionSummary | undefined
  const kept = liveBefore.modelRel && stateBefore.unsaved ? keepUnsaved(projectsDir, project, 'Saved before going back') : undefined
  if (kept) {
    if (!kept.ok) return { ok: false, reason: kept.reason }
    if (kept.created) savedBefore = kept.version
    manifests = readAllManifests(folder)
  }

  // Verify every blob in the target version exists before staging the swap.
  const versionsRoot = join(folder, VERSIONS_DIR)
  const targetFilesDir = join(versionsRoot, `v${targetNumber}`, 'files')
  for (const file of target.files) {
    const blob = join(versionsRoot, BLOBS_DIR, file.sha256)
    const stagedFile = join(targetFilesDir, file.rel)
    if (!regularHere(blob) && !regularHere(stagedFile)) {
      return { ok: false, reason: `Version ${targetNumber} is missing ${file.rel}.` }
    }
  }

  const work = mkdtempSync(join(dirname(folder), REBUILD_PREFIX))
  const next = join(work, 'next')
  try {
    writeFileSync(join(work, OWNED), '')
    const original = new Map<string, string>()
    collectLiveStamps(folder, original)
    let edited = false
    const restoreModes: [string, number][] = []
    assembleRestoreBase(folder, next, original, () => { edited = true }, restoreModes)
    if (edited || original.size > 0) {
      return { ok: false, reason: 'The design changed while going back. Try again.' }
    }

    // Materialize the target version's files on fresh writable inodes (CoW clones on APFS) with their original timestamps.
    for (const file of target.files) {
      const blob = join(versionsRoot, BLOBS_DIR, file.sha256)
      const src = regularHere(blob) ? blob : join(targetFilesDir, file.rel)
      const dest = join(next, file.rel)
      mkdirSync(dirname(dest), { recursive: true })
      copyFileSync(src, dest, constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL)
      chmodSync(dest, (file.mode || 0o644) | 0o600)
      const mtimeSec = file.modifiedMs / 1000
      utimesSync(dest, mtimeSec, mtimeSec)
    }

    pruneEmptyNonSkippedDirs(next)
    mkdirSync(join(next, VERSIONS_DIR), { recursive: true })
    writeFileSync(join(next, VERSIONS_DIR, CURRENT_FILE), JSON.stringify({ current: targetNumber }) + '\n', { flag: 'wx' })
    const marker: RestoredMarker = { version: targetNumber, label: target.label, restoredAtMs: Date.now() }
    writeFileSync(join(next, RESTORED_FILE), JSON.stringify(marker) + '\n', { flag: 'wx' })

    for (const [dir, mode] of restoreModes.reverse()) chmodSync(dir, mode)
    if (!exchange(folder, next)) {
      return { ok: false, reason: 'This drive could not swap the restored version safely.' }
    }

    const view = readVersions(projectsDir, project.id)
    console.error(JSON.stringify({ event: 'versions.restored', project: project.id, version: targetNumber, savedBefore: savedBefore?.number ?? null }))
    return { ok: true, restored: toSummary(target), ...(savedBefore ? { savedBefore } : {}), view }
  } finally {
    try {
      removeTree(work)
    } catch {
      console.error(JSON.stringify({ event: 'versions.restore.cleanup.failed', project: project.id }))
    }
  }
}

function readRestoredMarker(projectsDir: string, project: Project): RestoredMarker | undefined {
  const found = chatFolder(projectsDir, project.id)
  if (typeof found === 'string') return undefined
  const path = join(found.real, RESTORED_FILE)
  if (!regularHere(path)) return undefined
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<RestoredMarker>
    if (typeof parsed.version === 'number' && Number.isInteger(parsed.version) && parsed.version >= 1) {
      return { version: parsed.version, label: typeof parsed.label === 'string' ? parsed.label : '', restoredAtMs: parsed.restoredAtMs ?? 0 }
    }
  } catch {}
  return undefined
}

/**
 * Saves the live part when no version holds it, as a size change never saved or what a stopped turn left. Whatever
 * replaces the live files runs this first.
 */
export function keepUnsaved(projectsDir: string, project: Project, autoLabel: string): SaveVersionResult | undefined {
  if (!readVersions(projectsDir, project.id).unsaved) return undefined
  return saveVersion(projectsDir, project, wasResized(projectsDir, project) ? { source: 'sizes' } : { source: 'auto', label: autoLabel })
}

/** What to tell the person when saving or going back threw. */
export function versionFailure(error: unknown, otherwise: string): string {
  if (error instanceof Error && 'code' in error) return error.code === 'ENOSPC' ? 'This Mac’s disk is full. Free some space, then try again.' : otherwise
  return (error instanceof Error && error.message.trim()) || otherwise
}

/** Whether the person went back to an earlier version since their last message. */
export const wasRestored = (projectsDir: string, project: Project) => readRestoredMarker(projectsDir, project) !== undefined

/** Note appended to the person's next chat message so the agent knows they went back to an earlier version. */
export function restoreNote(projectsDir: string, project: Project): string {
  const info = readRestoredMarker(projectsDir, project)
  if (!info) return ''
  const detail = info.label ? ` ("${info.label}")` : ''
  const current = getSizes(projectsDir, project).sizes.map(({ id, value }) => `${id}=${value} mm`).join(', ')
  const values = current === '' ? '' : ` Current sizes: ${current}.`
  return `\n\n(The person went back to Version ${info.version}${detail}. The project folder now holds that version's files. Read params.json and build/model.py before editing, and build from this restored version.${values})`
}

export function clearRestoreNote(projectsDir: string, project: Project): void {
  rmSync(join(projectsDir, project.id, RESTORED_FILE), { force: true })
}

/** Extracts concise check lines from a turn's tool outputs (same format `m3d.py` prints). */
export function extractTurnChecks(toolTexts: string[]): string[] {
  const lines: string[] = []
  for (const text of toolTexts) {
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim()
      if (/^(check ok: |fit |.+  WT yes  NM ok\b)/.test(trimmed)) lines.push(trimmed)
    }
  }
  return lines
}
