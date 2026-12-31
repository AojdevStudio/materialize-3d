import { dlopen } from 'bun:ffi'
import {
  chmodSync,
  constants,
  copyFileSync,
  existsSync,
  type Dirent,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import type { Context } from '@earendil-works/chord'
import { ProjectEnv, runUv } from './agent'
import { fileKind, isPart, isPrintFile } from './fileKinds'
import { modelFiles, skipped } from './folder'
import { type AppliedSizes, META_DIR, type Project, type StaleOutput } from './protocol'
import { changedSizes, getSizes, rebuiltSizes } from './sizes'
import { GUIDE_TEMPLATE } from './store'
import helpers from './templates/m3d.py' with { type: 'text' }

const PACKAGES = ['--with', 'manifold3d', '--with', 'numpy', '--with', 'pillow']
const MODEL = ['run', ...PACKAGES, 'python', 'build/model.py']
const GUIDE = ['run', ...PACKAGES, 'python', 'build/guide.py']
const CHANGED = 'The design changed during the build. Open the sizes again.'
const RESIZED = join(META_DIR, 'resized')
const PREVIEW = 'build/preview.png'
export const REBUILD_PREFIX = '.m3d-rebuild-'
/** Marks a staging folder as this app's own, so the sweep never removes a person's folder with a like name. */
export const OWNED = 'made-by-materialize-3d'

/**
 * A build script can hold the design's own path, and would then write past its staging copy into the live design. macOS
 * refuses it every write among the projects outside `work`. Elsewhere `untouched` finds such a write after the run.
 */
const JAIL = '/usr/bin/sandbox-exec'
const jail = (projects: string, work: string) =>
  process.platform === 'darwin' && existsSync(JAIL)
    ? [JAIL, '-D', `PROJECTS=${projects}`, '-D', `WORK=${work}`, '-p',
        '(version 1)(allow default)(deny file-write* (subpath (param "PROJECTS")))(allow file-write* (subpath (param "WORK")))']
    : []

const isPreview = (rel: string) => rel.toLowerCase() === PREVIEW

function pageKind(rel: string): 'guide' | 'drawing' | undefined {
  if (rel.includes('/') || fileKind(rel) !== 'html') return undefined
  const lower = rel.toLowerCase()
  if (lower.startsWith('guide')) return 'guide'
  if (lower.startsWith('drawing')) return 'drawing'
  return undefined
}

function regularFile(folder: string, rel: string): boolean {
  const path = join(folder, rel)
  const stat = lstatSync(path, { throwIfNoEntry: false })
  return stat?.isFile() === true && realpathSync.native(path) === path
}

/** One filesystem operation, even if the sidecar dies. There is no interval where the live name is missing. */
export function exchange(live: string, next: string) {
  const a = Buffer.from(live + '\0')
  const b = Buffer.from(next + '\0')
  if (process.platform === 'darwin') {
    const RENAME_SWAP = 2
    const lib = dlopen('/usr/lib/libSystem.B.dylib', { renamex_np: { args: ['ptr', 'ptr', 'u32'], returns: 'int' } })
    try {
      return lib.symbols.renamex_np(a, b, RENAME_SWAP) === 0
    } finally {
      lib.close()
    }
  }
  const AT_FDCWD = -100
  const RENAME_EXCHANGE = 2
  const lib = dlopen('libc.so.6', { renameat2: { args: ['int', 'ptr', 'int', 'ptr', 'u32'], returns: 'int' } })
  try {
    return lib.symbols.renameat2(AT_FDCWD, a, AT_FDCWD, b, RENAME_EXCHANGE) === 0
  } finally {
    lib.close()
  }
}

function makeDirsWritable(dir: string) {
  const stat = lstatSync(dir, { throwIfNoEntry: false })
  if (!stat?.isDirectory()) return
  chmodSync(dir, (stat.mode & 0o777) | 0o700)
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) makeDirsWritable(join(dir, entry.name))
  }
}

export function removeTree(root: string) {
  makeDirsWritable(root)
  rmSync(root, { recursive: true, force: true })
}

/** Removes `.m3d-rebuild-*` staging folders left by a crash. Runs at startup under the store owner lock. */
export function sweepRebuilds(projectsDir: string): void {
  let entries: Dirent[]
  try {
    entries = readdirSync(projectsDir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (!entry.name.startsWith(REBUILD_PREFIX)) continue
    const path = join(projectsDir, entry.name)
    if (!entry.isDirectory() || !regularFile(realpathSync.native(path), OWNED)) continue
    try {
      removeTree(path)
    } catch {
      console.error(JSON.stringify({ event: 'sizes.sweep.failed', name: entry.name }))
    }
  }
}

function stamp(path: string) {
  const { dev, ino, size, mtimeNs } = lstatSync(path, { bigint: true })
  return `${dev}:${ino}:${size}:${mtimeNs}`
}

/** Whether the live design still holds the files it held when the build started. */
const untouched = (folder: string, original: Map<string, string>) =>
  [...original].every(([rel, was]) => lstatSync(join(folder, rel), { throwIfNoEntry: false }) !== undefined && stamp(join(folder, rel)) === was)

/** Copies active build inputs into a writable staging copy, skipping folders the app already skips. */
function stageTree(source: string, target: string, original: Map<string, string>, rel = '') {
  const sourceDir = join(source, rel)
  const stat = lstatSync(sourceDir)
  if (!stat.isDirectory()) throw new Error('The design folder changed.')
  mkdirSync(join(target, rel), { mode: (stat.mode & 0o777) | 0o700 })
  for (const entry of readdirSync(sourceDir, { withFileTypes: true })) {
    if (skipped(entry.name)) continue
    const name = rel === '' ? entry.name : `${rel}/${entry.name}`
    if (entry.isDirectory()) {
      stageTree(source, target, original, name)
    } else if (entry.isFile()) {
      const from = join(source, name)
      original.set(name, stamp(from))
      if (isPart(name) || isPreview(name) || pageKind(name) !== undefined || name === 'params.json') continue
      copyFileSync(from, join(target, name))
    } else {
      throw new Error('The design contains a link or a special file.')
    }
  }
}

/** Links unchanged files from the live folder into the swap target, keeping skipped folders and symlinks inside them intact. */
function assembleNext(
  source: string,
  target: string,
  original: Map<string, string>,
  skipLower: ReadonlySet<string>,
  onEdit: () => void,
  restoreModes: [string, number][],
  rel = '',
  inSkipped = false,
) {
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
      assembleNext(source, target, original, skipLower, onEdit, restoreModes, name, childSkipped)
    } else if (entry.isFile()) {
      const from = join(source, name)
      if (!childSkipped) {
        if (stamp(from) !== original.get(name)) onEdit()
        original.delete(name)
      }
      const lower = name.toLowerCase()
      if (skipLower.has(lower) || isPreview(name) || lower === 'params.json' || lower === 'sizes.json' || lower === RESIZED.toLowerCase()) {
        continue
      }
      linkSync(from, join(target, name))
    } else if (entry.isSymbolicLink() && childSkipped) {
      if (name.toLowerCase() === RESIZED.toLowerCase()) continue
      symlinkSync(readlinkSync(join(source, name)), join(target, name))
    } else {
      throw new Error('The design contains a link or a special file.')
    }
  }
}

function findStagePreview(stage: string): string | undefined {
  const dir = join(stage, 'build')
  if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() || realpathSync.native(dir) !== dir) return undefined
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile() || entry.name.toLowerCase() !== 'preview.png') continue
    const path = join(dir, entry.name)
    const stat = lstatSync(path, { throwIfNoEntry: false })
    if (stat?.isFile() && stat.size > 0 && realpathSync.native(path) === path) return `build/${entry.name}`
  }
  return undefined
}

function stagePages(stage: string): { rel: string; kind: 'guide' | 'drawing' }[] {
  const pages: { rel: string; kind: 'guide' | 'drawing' }[] = []
  for (const entry of readdirSync(stage, { withFileTypes: true })) {
    if (!entry.isFile()) continue
    const kind = pageKind(entry.name)
    if (kind === undefined) continue
    const path = join(stage, entry.name)
    const stat = lstatSync(path, { throwIfNoEntry: false })
    if (stat?.isFile() && stat.size > 0 && realpathSync.native(path) === path) pages.push({ rel: entry.name, kind })
  }
  return pages
}

/** Whether the person changed a size here since their last message. The next message that is saved clears it. */
export const wasResized = (projects: string, project: Project) =>
  lstatSync(join(projects, project.id, RESIZED), { throwIfNoEntry: false })?.isFile() === true

export function sizeNote(projects: string, project: Project): string {
  if (!wasResized(projects, project)) return ''
  const current = getSizes(projects, project).sizes.map(({ id, value }) => `${id}=${value} mm`).join(', ')
  const values = current === '' ? '' : ` ${current}.`
  return `\n\n(The person adjusted sizes locally. Read params.json before editing. Keep its current values unless asked to change them.${values})`
}

export function clearSizeNote(projects: string, project: Project): void {
  rmSync(join(projects, project.id, RESIZED), { force: true })
}

export async function rebuild(projects: string, project: Project, values: Record<string, number>, context: Context): Promise<AppliedSizes> {
  const changed = changedSizes(projects, project, values)
  if ('reason' in changed) return { ok: false, reason: changed.reason }
  const { folder, params, sizes } = changed
  const work = mkdtempSync(join(dirname(folder), REBUILD_PREFIX))
  const stage = join(work, 'stage')
  const next = join(work, 'next')
  const run = crypto.randomUUID()
  const started = performance.now()
  const limits = jail(dirname(folder), work)
  try {
    writeFileSync(join(work, OWNED), '')
    context.abortSignal?.throwIfAborted()
    const original = new Map<string, string>()
    stageTree(folder, stage, original)
    const stageSizes = join(stage, 'sizes.json')
    chmodSync(stageSizes, 0o644)
    utimesSync(stageSizes, 0, 0)
    const sizesStamp = stamp(stageSizes)
    mkdirSync(join(stage, META_DIR), { recursive: true })
    writeFileSync(join(stage, META_DIR, 'm3d.py'), helpers)
    writeFileSync(join(stage, META_DIR, 'guide-template.html'), GUIDE_TEMPLATE)
    writeFileSync(join(stage, 'params.json'), params)

    const op = { id: run, env: new ProjectEnv({ cwd: stage }), receipt: join(work, 'run') }
    const { exitCode, output } = await runUv(op, MODEL, context, undefined, undefined, limits)
    context.abortSignal?.throwIfAborted()
    console.error(JSON.stringify({ run, event: 'sizes.build', exitCode, durationMs: Math.round(performance.now() - started) }))
    const checks = output.split(/\r?\n/).filter((line) => /^(check ok: |fit |.+  WT yes  NM ok\b)/.test(line))
    if (!untouched(folder, original)) return { ok: false, reason: CHANGED }
    if (exitCode !== 0) return { ok: false, reason: output.match(/^FAIL .+$/m)?.[0] ?? 'The model script failed. The design is unchanged.' }
    if (!checks.some((line) => line.startsWith('check ok: '))) return { ok: false, reason: 'The script did not confirm that the parts passed their checks.' }
    const files = modelFiles({ real: stage }).filter(({ rel }) => isPart(rel) && !isPrintFile(rel))
    if (!files.length || files.some(({ size }) => size === 0)) return { ok: false, reason: 'The build did not produce a model.' }

    const modelSet = new Set(files.map(({ rel }) => rel))
    const modelLower = new Set([...modelSet].map((rel) => rel.toLowerCase()))
    for (const rel of original.keys()) {
      if (isPart(rel) && !isPrintFile(rel) && !modelLower.has(rel.toLowerCase())) {
        return { ok: false, reason: 'The script did not rebuild every model. The design is unchanged.' }
      }
    }
    const sizesRewritten = regularFile(stage, 'sizes.json') ? stamp(stageSizes) !== sizesStamp : true
    const updated = rebuiltSizes(stage, sizes, params, sizesRewritten)

    // Only what passed the checks is published, so the guide's script, which runs next, works on files of its own.
    const checked = join(work, 'checked')
    const outputs = new Set<string>(modelSet)
    const preview = findStagePreview(stage)
    if (preview !== undefined) outputs.add(preview)
    for (const rel of outputs) {
      mkdirSync(dirname(join(checked, rel)), { recursive: true })
      copyFileSync(join(stage, rel), join(checked, rel))
    }

    let freshPages = stagePages(stage)
    if (regularFile(stage, 'build/guide.py') && !freshPages.some((page) => page.kind === 'guide')) {
      const guideStarted = performance.now()
      const guideOp = { id: `${run}-guide`, env: new ProjectEnv({ cwd: stage }), receipt: join(work, 'guide') }
      const guideRun = await runUv(guideOp, GUIDE, context, undefined, undefined, limits)
      context.abortSignal?.throwIfAborted()
      console.error(JSON.stringify({ run, event: 'sizes.guide', exitCode: guideRun.exitCode, durationMs: Math.round(performance.now() - guideStarted) }))
      if (guideRun.exitCode === 0) freshPages = stagePages(stage)
    }

    const freshPageLower = new Set(freshPages.map((page) => page.rel.toLowerCase()))
    const hasPrint = [...original.keys()].some((rel) => isPrintFile(rel))
    const staleGuide = [...original.keys()].some((rel) => pageKind(rel) === 'guide' && !freshPageLower.has(rel.toLowerCase()))
    const staleDrawing = [...original.keys()].some((rel) => pageKind(rel) === 'drawing' && !freshPageLower.has(rel.toLowerCase()))
    const stale: StaleOutput[] = [
      ...(hasPrint ? (['print'] as const) : []),
      ...(staleGuide ? (['guide'] as const) : []),
      ...(staleDrawing ? (['drawing'] as const) : []),
    ]

    const pages = freshPages.map(({ rel }) => rel)
    const skipLower = new Set([...outputs, ...pages].map((rel) => rel.toLowerCase()))
    let edited = false
    const restoreModes: [string, number][] = []
    assembleNext(folder, next, original, skipLower, () => { edited = true }, restoreModes)
    if (edited || original.size) return { ok: false, reason: CHANGED }
    for (const rel of outputs) {
      mkdirSync(dirname(join(next, rel)), { recursive: true })
      copyFileSync(join(checked, rel), join(next, rel), constants.COPYFILE_EXCL)
    }
    for (const rel of pages) copyFileSync(join(stage, rel), join(next, rel), constants.COPYFILE_EXCL)
    writeFileSync(join(next, 'params.json'), params, { flag: 'wx' })
    mkdirSync(join(next, META_DIR), { recursive: true })
    writeFileSync(join(next, RESIZED), '', { flag: 'wx' })
    writeFileSync(join(next, 'sizes.json'), JSON.stringify({ version: 1, sizes: updated.map(({ value, ...item }) => item) }, null, 2) + '\n', { flag: 'wx' })
    const result = modelFiles({ real: next }).filter(({ rel }) => modelSet.has(rel))
    for (const [dir, mode] of restoreModes.reverse()) chmodSync(dir, mode)
    if (!exchange(folder, next)) return { ok: false, reason: 'This drive could not swap the rebuilt design safely.' }
    console.error(JSON.stringify({ run, event: 'sizes.published', files: result.length, stale, durationMs: Math.round(performance.now() - started) }))
    return { ok: true, sizes: updated, files: result, checks, stale }
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? error.code : undefined
    console.error(JSON.stringify({ run, event: context.abortSignal?.aborted ? 'sizes.stopped' : 'sizes.failed', code }))
    throw error
  } finally {
    try {
      removeTree(work)
    } catch {
      console.error(JSON.stringify({ run, event: 'sizes.cleanup.failed' }))
    }
  }
}
