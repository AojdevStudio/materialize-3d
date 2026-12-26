import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const root = join(import.meta.dir, '../..')
const yaml = (file: string) => Bun.YAML.parse(readFileSync(join(root, '.github/workflows', file), 'utf8'))

test('Linux checks the model source hashes even when formal verification skips the change', () => {
  const ci = yaml('ci.yml') as { jobs: { linux: { steps: { run?: string }[] } } }
  expect(ci.jobs.linux.steps.map(step => step.run)).toContain('bun .agents/skills/formal-verify-materialize-3d/scripts/check-hashes.ts')
})
