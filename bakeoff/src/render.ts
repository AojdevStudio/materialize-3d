/**
 * Renders each record's exported STL files with the shared renderer (rules section 8) and records the renders.
 *
 *   bun bakeoff/src/render.ts --records bakeoff/baseline
 *
 * A record renders only its own run's meshes, from its own attempt folder. A record whose parts are not all there has
 * nothing to render.
 */
import { existsSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { BAKEOFF_DIR, prompt as promptById } from './frozen'
import { parseRecord, readRecords, recordName } from './record'
import { sha256 } from './sidecar'

export const BLENDER = process.env.BAKEOFF_BLENDER ?? join(homedir(), '.local', 'bin', 'blender')
export const BLENDER_VERSION = '5.2.3'
const SCRIPT = join(BAKEOFF_DIR, 'py', 'render.py')
export const VIEWS = ['front', 'right', 'top', 'underside', 'isometric', 'three_quarter'] as const

async function blenderVersion(): Promise<string> {
  const child = Bun.spawn([BLENDER, '--version'], { stdout: 'pipe', stderr: 'pipe' })
  const text = await new Response(child.stdout).text()
  await child.exited
  return text.match(/Blender (\d+\.\d+\.\d+)/)?.[1] ?? 'unknown'
}

async function main() {
  const { values } = parseArgs({ options: { records: { type: 'string' } }, strict: true })
  if (values.records === undefined) throw new Error('usage: render.ts --records <folder>')
  const dir = resolve(values.records)
  const found = await blenderVersion()
  if (found !== BLENDER_VERSION) throw new Error(`the renderer needs Blender ${BLENDER_VERSION}, found ${found} at ${BLENDER}`)
  for (const record of readRecords(dir)) {
    const p = promptById(record.prompt)
    if (record.artifacts.project === null) continue
    const project = join(record.artifacts.dir, 'projects', record.artifacts.project)
    const parts = p.parts.map((name) => join(project, name))
    if (!parts.every((path) => existsSync(path))) continue
    // The renders show the files the record measured.
    if (!p.parts.every((name) => record.artifacts.stl[name] === sha256(join(project, name)))) throw new Error(`${record.prompt} r${record.run}: an STL changed since it was scored`)
    const out = join(record.artifacts.dir, 'renders')
    const request = join(record.artifacts.dir, 'render.json')
    writeFileSync(request, JSON.stringify({ parts, out }))
    const child = Bun.spawn([BLENDER, '--factory-startup', '-b', '--python', SCRIPT, '--', request], { stdout: 'pipe', stderr: 'pipe' })
    const [log, code] = await Promise.all([new Response(child.stdout).text(), child.exited])
    if (code !== 0 || !VIEWS.every((v) => existsSync(join(out, `${v}.png`)))) throw new Error(`rendering ${record.prompt} r${record.run} failed:\n${log.slice(-2000)}`)
    record.renders = VIEWS.map((view) => ({ view, path: join(out, `${view}.png`), sha256: sha256(join(out, `${view}.png`)) }))
    const file = join(dir, recordName(record.engine, record.prompt, record.run))
    // Read back through the schema before writing, so a record never leaves this tool malformed.
    parseRecord(JSON.parse(JSON.stringify(record)), file)
    writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`)
    console.log(`rendered ${record.engine} ${record.prompt} r${record.run}`)
  }
}

if (import.meta.main) await main()
