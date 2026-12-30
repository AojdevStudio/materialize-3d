import { dlopen } from 'bun:ffi'
import { constants, copyFileSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { Context } from '@earendil-works/chord'
import { ProjectEnv, runUv } from './agent'
import { isPart, isPrintFile } from './fileKinds'
import { modelFiles, skipped } from './folder'
import { type AppliedSizes, META_DIR, type Project } from './protocol'
import { changedSizes, getSizes, rebuiltSizes } from './sizes'
import helpers from './templates/m3d.py' with { type: 'text' }

const MODEL = ['run', '--with', 'manifold3d', '--with', 'numpy', '--with', 'pillow', 'python', 'build/model.py']
const RESIZED = join(META_DIR, 'resized')
const PREVIEW = 'build/preview.png'

/** One filesystem operation, even if the sidecar dies. There is no interval where the live name is missing. */
function exchange(live: string, next: string) {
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

/** Only regular files enter either copy. A link in a build input could write straight through to the live project. */
function copyTree(source: string, target: string, file: (rel: string, from: string, to: string) => void, rel = '') {
  const sourceDir = join(source, rel)
  const stat = lstatSync(sourceDir)
  if (!stat.isDirectory()) throw new Error('The design folder changed.')
  mkdirSync(join(target, rel), { mode: stat.mode })
  for (const entry of readdirSync(sourceDir, { withFileTypes: true })) {
    const name = join(rel, entry.name)
    if (entry.isDirectory()) copyTree(source, target, file, name)
    else if (entry.isFile()) file(name, join(source, name), join(target, name))
    else throw new Error('The design contains a link or a special file.')
  }
}

function stamp(path: string) {
  const { dev, ino, size, mtimeNs } = lstatSync(path, { bigint: true })
  return `${dev}:${ino}:${size}:${mtimeNs}`
}

export function sizeNote(projects: string, project: Project): string {
  if (!existsSync(join(projects, project.id, RESIZED))) return ''
  const current = getSizes(projects, project).sizes.map(({ id, value }) => `${id}=${value} mm`).join(', ')
  return `\n\n(The person adjusted sizes locally. Read params.json before editing. Keep its current values unless asked to change them. ${current})`
}

export async function rebuild(projects: string, project: Project, values: Record<string, number>, context: Context): Promise<AppliedSizes> {
  const changed = changedSizes(projects, project, values)
  if ('reason' in changed) return { ok: false, reason: changed.reason }
  const { folder, params, sizes } = changed
  const work = mkdtempSync(join(dirname(folder), '.m3d-rebuild-'))
  const stage = join(work, 'stage')
  const next = join(work, 'next')
  const run = crypto.randomUUID()
  const started = performance.now()
  try {
    context.abortSignal?.throwIfAborted()
    const original = new Map<string, string>()
    copyTree(folder, stage, (rel, from, to) => {
      original.set(rel, stamp(from))
      if (rel.startsWith(META_DIR + '/') || isPart(rel) || rel === PREVIEW || rel === 'params.json') return
      copyFileSync(from, to)
    })
    mkdirSync(join(stage, META_DIR), { recursive: true })
    writeFileSync(join(stage, META_DIR, 'm3d.py'), helpers)
    writeFileSync(join(stage, 'params.json'), params)
    const op = { id: run, env: new ProjectEnv({ cwd: stage }), receipt: join(work, 'run') }
    const { exitCode, output } = await runUv(op, MODEL, context)
    context.abortSignal?.throwIfAborted()
    console.error(JSON.stringify({ run, event: 'sizes.build', exitCode, durationMs: Math.round(performance.now() - started) }))
    const checks = output.split(/\r?\n/).filter((line) => /^(check ok: |fit |.+  WT yes  NM ok\b)/.test(line))
    if (exitCode !== 0) return { ok: false, reason: output.match(/^FAIL .+$/m)?.[0] ?? 'The model script failed. The design is unchanged.' }
    if (!checks.some((line) => line.startsWith('check ok: '))) return { ok: false, reason: 'The script did not confirm that the parts passed their checks.' }
    const files = modelFiles({ real: stage }).filter(({ rel }) => isPart(rel) && !isPrintFile(rel))
    if (!files.length || files.some(({ size }) => size === 0)) return { ok: false, reason: 'The build did not produce a model.' }

    // Reassemble from the live files after Python exits. Only fresh models and the preview can replace existing files.
    const outputs = new Set(files.map(({ rel }) => rel))
    for (const rel of original.keys()) {
      if (isPart(rel) && !isPrintFile(rel) && !rel.split('/').some(skipped) && !outputs.has(rel)) {
        return { ok: false, reason: 'The script did not rebuild every model. The design is unchanged.' }
      }
    }
    const preview = join(stage, PREVIEW)
    if (lstatSync(preview, { throwIfNoEntry: false })?.isFile() && realpathSync.native(preview) === preview) outputs.add(PREVIEW)
    const updated = rebuiltSizes(stage, sizes, params)
    let edited = false
    copyTree(folder, next, (rel, from, to) => {
      if (stamp(from) !== original.get(rel)) edited = true
      original.delete(rel)
      if (!outputs.has(rel) && rel !== 'params.json' && rel !== 'sizes.json' && rel !== RESIZED) linkSync(from, to)
    })
    if (edited || original.size) return { ok: false, reason: 'The design changed during the build. Open the sizes again.' }
    for (const rel of [...outputs].reverse()) {
      mkdirSync(dirname(join(next, rel)), { recursive: true })
      copyFileSync(join(stage, rel), join(next, rel), constants.COPYFILE_EXCL)
    }
    writeFileSync(join(next, 'params.json'), params, { flag: 'wx' })
    mkdirSync(join(next, META_DIR), { recursive: true })
    writeFileSync(join(next, RESIZED), '', { flag: 'wx' })
    writeFileSync(join(next, 'sizes.json'), JSON.stringify({ version: 1, sizes: updated.map(({ value, ...item }) => item) }, null, 2) + '\n', { flag: 'wx' })
    const result = modelFiles({ real: next }).filter(({ rel }) => outputs.has(rel))
    context.abortSignal?.throwIfAborted()
    if (!exchange(folder, next)) return { ok: false, reason: 'This drive could not swap the rebuilt design safely.' }
    console.error(JSON.stringify({ run, event: 'sizes.published', files: result.length, durationMs: Math.round(performance.now() - started) }))
    return { ok: true, sizes: updated, files: result, checks, printStale: true }
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? error.code : undefined
    console.error(JSON.stringify({ run, event: context.abortSignal?.aborted ? 'sizes.stopped' : 'sizes.failed', code }))
    throw error
  } finally {
    try {
      rmSync(work, { recursive: true, force: true })
    } catch {
      console.error(JSON.stringify({ run, event: 'sizes.cleanup.failed' }))
    }
  }
}
