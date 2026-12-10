/**
 * Each engine's workflow: the instructions a turn runs with, and the version the turn records. The version is the
 * first 12 hex characters of the text's sha256, as `WORKFLOW_VERSION` has always been, so a manifold chat records the
 * same version it did before engines were a choice.
 */
import { createHash } from 'node:crypto'
import type { Engine } from './protocol'
import manifold from './workflow.md' with { type: 'text' }
import blender from './workflow-blender.md' with { type: 'text' }

export interface Workflow {
  text: string
  version: string
}

const versioned = (text: string): Workflow => ({ text, version: createHash('sha256').update(text).digest('hex').slice(0, 12) })

const WORKFLOWS: Record<Engine, Workflow> = { manifold: versioned(manifold), blender: versioned(blender) }

export const workflowFor = (engine: Engine): Workflow => WORKFLOWS[engine]
