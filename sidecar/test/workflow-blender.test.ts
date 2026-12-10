import { expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { WORKFLOW, WORKFLOW_VERSION } from '../src/agent'
import { workflowFor } from '../src/workflows'

const source = (name: string) => readFileSync(join(import.meta.dir, '../src', name), 'utf8')
const version = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 12)

test('the manifold workflow is the one every turn ran before, byte for byte, with the same version', () => {
  expect(workflowFor('manifold')).toEqual({ text: source('workflow.md'), version: WORKFLOW_VERSION })
  expect(workflowFor('manifold').text).toBe(WORKFLOW)
})

test('the blender workflow is its own file, versioned by its sha256 like the manifold one', () => {
  const text = source('workflow-blender.md')
  expect(workflowFor('blender')).toEqual({ text, version: version(text) })
  expect(workflowFor('blender').version).not.toBe(workflowFor('manifold').version)
})
