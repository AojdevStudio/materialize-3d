import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { redWorkflows, type Run } from './main-health'

const root = join(import.meta.dir, '../..')
const yaml = (file: string) => Bun.YAML.parse(readFileSync(join(root, '.github/workflows', file), 'utf8'))

test('Linux checks the model source hashes even when formal verification skips the change', () => {
  const ci = yaml('ci.yml') as { jobs: { linux: { steps: { run?: string }[] } } }
  expect(ci.jobs.linux.steps.map(step => step.run)).toContain('bun .agents/skills/formal-verify-materialize-3d/scripts/check-hashes.ts')
})

const load = { file: 'load.yml', name: 'Tests under CPU load' }
const ci = { file: 'ci.yml', name: 'CI' }
const run = (number: number, conclusion: string | null): Run => ({
  run_number: number, status: conclusion === null ? 'in_progress' : 'completed', conclusion,
  event: 'push', head_branch: 'main', head_sha: '859d464a0123456789',
  created_at: '2026-12-26T06:28:10Z', html_url: `https://github.com/example/project/actions/runs/${number}`,
})
const verdict = (...runs: Run[]) => redWorkflows([{ ...load, runs }])

for (const conclusion of ['failure', 'timed_out', 'startup_failure', 'action_required', 'skipped', 'neutral', 'stale', 'cancelled']) {
  test(`a latest ${conclusion} is red even after success`, () => {
    const latest = run(2, conclusion)
    expect(verdict(run(1, 'success'), latest)).toEqual([{ ...load, run: latest }])
  })
}

test('a newer pending run supersedes a cancellation but leaves the previous failure in force', () => {
  const failure = run(1, 'failure')
  expect(verdict(run(3, null), run(2, 'cancelled'), failure)).toEqual([{ ...load, run: failure }])
  expect(verdict(run(3, null), run(2, 'cancelled'))).toEqual([])
})

test('a rerun of an older run cannot overrule a newer success', () => {
  const retry = { ...run(1, 'failure'), run_attempt: 2, updated_at: '2026-12-26T09:00:00Z' }
  expect(verdict(retry, run(2, 'success'))).toEqual([])
})

test('only completed main pushes decide each workflow independently', () => {
  const failure = run(4, 'failure')
  expect(redWorkflows([
    { ...ci, runs: [run(5, null)] },
    { ...load, runs: [{ ...run(6, 'success'), event: 'pull_request' }, { ...run(5, 'success'), head_branch: 'topic' }, failure] },
  ])).toEqual([{ ...load, run: failure }])
})
