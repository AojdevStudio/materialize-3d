import { expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defineTool } from '@earendil-works/pi-durable'
import { obj } from '@earendil-works/pi-schema'
import fc from 'fast-check'
import { Engines, workflowFor } from '../src/engines'

const source = (name: string) => readFileSync(join(import.meta.dir, '../src', name), 'utf8')
const version = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 12)
const tool = (name: string) => defineTool({ name, description: name, parameters: obj({}), execute: async () => ({ output: [{ type: 'text' as const, text: name }] }) })

test('the manifold workflow is the one every turn ran before, byte for byte, versioned by its sha256', () => {
  const text = source('workflow.md')
  expect(workflowFor('manifold')).toEqual({ text, version: version(text) })
})

test('the blender workflow is its own file, versioned by its sha256 like the manifold one', () => {
  const text = source('workflow-blender.md')
  expect(workflowFor('blender')).toEqual({ text, version: version(text) })
  expect(workflowFor('blender').version).not.toBe(workflowFor('manifold').version)
})

test("the manifold engine offers every tool but the Blender engine's own, in order, with its workflow", () => {
  const names = fc.uniqueArray(fc.string({ minLength: 1, maxLength: 8 }), { minLength: 1, maxLength: 8 })
  fc.assert(
    fc.property(names, fc.nat(), fc.boolean(), (all, cut, listed) => {
      const tools = all.map(tool)
      const own = all.slice(cut % all.length)
      const engines = new Engines(tools, { folder: '/nowhere', own: listed ? own : null })
      expect(engines.manifold.tools.map((t) => t.name)).toEqual(listed ? all.filter((name) => !own.includes(name)) : all)
      expect(engines.manifold.workflow).toBe(workflowFor('manifold'))
    }),
    { numRuns: 200 },
  )
})

test('the manifold engine is always ready, and a Blender engine without its server refuses with the first need the check shows', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'm3d-engines-'))
  try {
    const engines = new Engines([tool('run')], { folder, own: null })
    expect(await engines.ready('manifold')).toEqual({ kit: engines.manifold })
    const [first] = (await engines.needs('blender')).filter((need) => need.kind.startsWith('blender'))
    if (first === undefined) throw new Error('an empty folder holds no Blender server, so the check shows a need')
    expect(await engines.ready('blender')).toEqual({ need: first })
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
}, 60_000)

test('a Blender that does not start in time is not called missing, and the check and ready say the same', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'm3d-engines-slow-'))
  const blender = join(folder, 'blender')
  writeFileSync(blender, '#!/bin/sh\nexec sleep 30\n')
  chmodSync(blender, 0o755)
  const path = process.env.PATH
  process.env.PATH = `${folder}:${path}`
  try {
    const engines = new Engines([tool('run')], { folder, own: null, startMs: 200 })
    const [first] = (await engines.needs('blender')).filter((need) => need.kind.startsWith('blender'))
    expect(first).toEqual({ kind: 'blender', fix: 'Blender did not start within 0.2 seconds. Open Blender once, then check again.' })
    expect(await engines.ready('blender')).toEqual({ need: first! })
  } finally {
    process.env.PATH = path
    rmSync(folder, { recursive: true, force: true })
  }
}, 30_000)
