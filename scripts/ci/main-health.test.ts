import { afterEach, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { redWorkflows, type Run, testsMain, watchedWorkflows } from './main-health'

const root = join(import.meta.dir, '../..')
const yaml = (file: string) => Bun.YAML.parse(readFileSync(join(root, '.github/workflows', file), 'utf8'))

test('Linux checks the model source hashes even when formal verification skips the change', () => {
  const ci = yaml('ci.yml') as { jobs: { linux: { steps: { run?: string }[] } } }
  expect(ci.jobs.linux.steps.map(step => step.run)).toContain('bun .agents/skills/formal-verify-materialize-3d/scripts/check-hashes.ts')
})

const load = { file: 'load.yml', name: 'Tests under CPU load' }
const ci = { file: 'ci.yml', name: 'CI' }
const run = (number: number, conclusion: string | null): Run => ({
  id: number, run_attempt: 1, run_number: number, status: conclusion === null ? 'in_progress' : 'completed', conclusion,
  event: 'push', head_branch: 'main', head_sha: '859d464a0123456789',
  created_at: '2026-12-26T06:28:10Z', updated_at: '2026-12-26T06:58:10Z', html_url: `https://github.com/example/project/actions/runs/${number}`,
})
const night = (n: number, result: string | null) => ({ ...run(n, result), event: 'schedule' })
const verdict = (...runs: Run[]) => redWorkflows([{ ...load, event: 'push', runs }])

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

test('a run that timed out before the next push stays red until a newer run finishes', () => {
  const timeout = run(2, 'cancelled')
  const next = (conclusion: string | null) => ({ ...run(3, conclusion), created_at: '2026-12-26T07:10:00Z', updated_at: '2026-12-26T07:40:00Z' })
  expect(verdict(next(null), timeout, run(1, 'success'))).toEqual([{ ...load, run: timeout }])
  // A push that cancels run 3 in turn says nothing about run 2 either.
  expect(verdict({ ...run(4, null), created_at: '2026-12-26T07:20:00Z' }, next('cancelled'), timeout, run(1, 'success'))).toEqual([{ ...load, run: timeout }])
  expect(verdict(next('success'), timeout)).toEqual([])
})

test('a rerun of an older run cannot overrule a newer success', () => {
  const retry = { ...run(1, 'failure'), run_attempt: 2, updated_at: '2026-12-26T09:00:00Z' }
  expect(verdict(retry, run(2, 'success'))).toEqual([])
})

test('only completed main pushes decide each workflow independently', () => {
  const failure = run(4, 'failure')
  expect(redWorkflows([
    { ...ci, event: 'push', runs: [run(5, null)] },
    { ...load, event: 'push', runs: [{ ...run(6, 'success'), event: 'pull_request' }, { ...run(5, 'success'), head_branch: 'topic' }, failure] },
  ])).toEqual([{ ...load, run: failure }])
})

const title = 'Main branch alert'
const bot = { login: 'github-actions[bot]' }
const issue = (number: number, body = '') => ({ number, body, title, user: bot, state: 'open' })
type Issue = ReturnType<typeof issue> & { pull_request?: object }

function github() {
  const issues: Issue[] = []
  const comments: { body: string, user: typeof bot }[] = []
  const runs: Record<string, Run[]> = { [load.file]: [night(1, 'failure')] }
  const attempts: Record<string, Run> = {}
  const writes: string[] = []
  const fail = { path: '' }
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    async fetch(req) {
      const { pathname, searchParams } = new URL(req.url)
      const path = pathname.replace(/^\/repos\/example\/project\//, '')
      const page = Number(searchParams.get('page') ?? 1)
      const size = Number(searchParams.get('per_page') ?? 30)
      const slice = <T>(rows: T[]) => rows.slice((page - 1) * size, page * size)
      const action = `${req.method} ${path}`
      if (req.method !== 'GET') writes.push(action)
      if (fail.path === action) return new Response('Unavailable', { status: 503 })
      const attempt = path.match(/^actions\/runs\/(\d+\/attempts\/\d+)$/)?.[1]
      if (attempt && attempts[attempt]) return Response.json(attempts[attempt])
      const file = path.match(/^actions\/workflows\/([^/]+)\/runs$/)?.[1]
      if (file) return Response.json({ workflow_runs: slice(runs[file] ?? []) })
      if (action === 'GET issues') return Response.json(slice(issues.filter(i => i.state === 'open')))
      if (action === 'POST issues') {
        const created = { ...issue(issues.length + 1), ...await req.json() }
        issues.push(created)
        return Response.json(created, { status: 201 })
      }
      const target = issues.find(i => path === `issues/${i.number}` || path === `issues/${i.number}/comments`)
      if (target && path.endsWith('/comments')) {
        if (req.method === 'GET') return Response.json(slice(comments))
        comments.push({ user: bot, ...await req.json() })
        return Response.json(comments.at(-1), { status: 201 })
      }
      if (target && req.method === 'PATCH') return Response.json(Object.assign(target, await req.json()))
      return new Response('Unknown endpoint', { status: 404 })
    },
  })
  servers.push(server)
  async function check(...args: string[]) {
    const proc = Bun.spawn([process.execPath, 'scripts/ci/main-health.ts', ...args], {
      cwd: root, stdout: 'pipe', stderr: 'pipe',
      env: { GITHUB_API_URL: server.url.origin, GITHUB_REPOSITORY: 'example/project', GITHUB_TOKEN: 'fixture' },
    })
    const [code, stdout, stderr] = await Promise.all([proc.exited, proc.stdout.text(), proc.stderr.text()])
    return { code, stdout, stderr }
  }
  return { check, issues, comments, runs, attempts, fail, writes }
}

const servers: Bun.Server<unknown>[] = []
afterEach(() => { for (const server of servers.splice(0)) server.stop(true) })

test('one issue tracks new failures, stays quiet on repeats, drops recovered rows and closes on green', async () => {
  const { check, issues, comments, runs, writes } = github()
  expect((await check()).code).toBe(0)
  expect(issues).toHaveLength(1)
  expect(issues[0]).toMatchObject({ title, labels: ['ci'], assignees: ['example'], state: 'open' })
  for (const detail of [load.name, 'failure', '859d464a', run(1, 'failure').html_url]) expect(issues[0].body).toContain(detail)
  expect(comments).toHaveLength(0)
  writes.length = 0
  expect((await check()).code).toBe(0)
  expect(writes).toEqual([])
  runs[load.file] = [night(2, 'failure')]
  runs[ci.file] = [run(3, 'timed_out')]
  expect((await check()).code).toBe(0)
  expect(issues).toHaveLength(1)
  expect(comments).toHaveLength(1)
  for (const detail of [ci.name, run(2, 'failure').html_url, 'timed_out']) {
    expect(issues[0].body).toContain(detail)
    expect(comments[0].body).toContain(detail)
  }
  runs[load.file] = [night(4, 'success')]
  expect((await check()).code).toBe(0)
  expect(issues[0].body).not.toContain(load.name)
  expect(comments).toHaveLength(1)
  runs[ci.file] = [run(5, 'success')]
  expect((await check()).code).toBe(0)
  expect(issues[0].state).toBe('closed')
  expect(comments).toHaveLength(2)
  writes.length = 0
  expect((await check()).code).toBe(0)
  expect(writes).toEqual([])
})

test('the alert finds the bot issue past lookalikes, pull requests and a full page of open issues', async () => {
  const { check, issues, writes } = github()
  issues.push({ ...issue(1), user: { login: 'stranger' } }, { ...issue(2), pull_request: {} })
  for (let i = 3; i <= 100; i++) issues.push({ ...issue(i), title: title + ' other' })
  issues.push(issue(101), issue(102))
  expect((await check()).code).toBe(0)
  expect(issues.filter(i => i.state === 'open')).toHaveLength(101)
  expect(issues.slice(100).some(i => i.state === 'open' && i.body.includes(load.name))).toBe(true)
  expect(writes.every(write => /^\w+ issues\/10[12]\b/.test(write))).toBe(true)
  writes.length = 0
  expect((await check()).code).toBe(0)
  expect(writes).toEqual([])
})

test('a full page of pending runs and superseded cancellations cannot hide a failure', async () => {
  const { check, issues, runs } = github()
  runs[load.file] = [...Array.from({ length: 100 }, (_, i) => night(101 - i, i % 2 ? 'cancelled' : null)), night(1, 'failure')]
  expect((await check()).code).toBe(0)
  expect(issues[0]?.body).toContain(run(1, 'failure').html_url)
})

test('an API failure stops the job without clearing an open issue', async () => {
  const { check, issues, fail, writes } = github()
  issues.push(issue(1))
  fail.path = 'GET actions/workflows/load.yml/runs'
  const result = await check()
  expect(result.code).not.toBe(0)
  expect(result.stderr).toContain('503')
  expect(writes).toEqual([])
})

test('after an interrupted edit or close, a retry finishes without a second comment', async () => {
  const { check, issues, comments, runs, fail } = github()
  issues.push(issue(1))
  for (const conclusion of ['failure', 'success']) {
    runs[load.file] = [night(2, conclusion)]
    const before = comments.length
    fail.path = 'PATCH issues/1'
    expect((await check()).code).not.toBe(0)
    expect(comments).toHaveLength(before + 1)
    fail.path = ''
    expect((await check()).code).toBe(0)
    expect(comments).toHaveLength(before + 1)
    if (conclusion === 'failure') expect(issues[0].body).toContain(load.name)
    else expect(issues[0].state).toBe('closed')
  }
})

test('the drill includes runs created at the cutoff and ignores a later success', async () => {
  const { check, issues, runs } = github()
  const cutoff = runs[load.file][0].created_at
  runs[load.file].unshift({ ...night(2, 'success'), created_at: '2026-12-26T06:28:11Z' })
  expect((await check('--as-of', cutoff)).code).toBe(0)
  expect(issues[0]?.body).toMatch(/drill/i)
  expect(issues[0].body).toContain(cutoff)
  expect(issues[0].body).toContain(load.name)
  expect((await check()).code).toBe(0)
  expect(issues[0].state).toBe('closed')
})

test('a retry of a failed run keeps the alert open until the retry passes', async () => {
  const { check, issues, comments, runs, attempts, writes } = github()
  const failure = night(2, 'failure')
  runs[load.file] = [failure, night(1, 'success')]
  expect((await check()).code).toBe(0)
  writes.length = 0
  // GitHub lists a run once, as its newest attempt.
  attempts['2/attempts/1'] = failure
  const retry = { ...failure, run_attempt: 2, updated_at: '2026-12-26T09:00:00Z' }
  runs[load.file] = [{ ...retry, status: 'in_progress', conclusion: null }, night(1, 'success')]
  expect((await check()).code).toBe(0)
  expect(writes).toEqual([])
  runs[load.file] = [retry, night(1, 'success')]
  expect((await check()).code).toBe(0)
  expect(writes).toEqual([])
  expect(issues.filter(i => i.state === 'open')).toHaveLength(1)
  expect(comments).toHaveLength(0)
  runs[load.file] = [{ ...retry, run_attempt: 3, conclusion: 'success' }, night(1, 'success')]
  expect((await check()).code).toBe(0)
  expect(issues[0].state).toBe('closed')
})

test('a drill never touches an open alert for a real failure', async () => {
  const { check, issues, comments, runs, writes } = github()
  runs[load.file] = [{ ...night(2, 'failure'), created_at: '2026-12-26T08:00:00Z' }, night(1, 'success')]
  expect((await check()).code).toBe(0)
  writes.length = 0
  for (const time of ['2026-12-26T07:00:00Z', '2026-12-26T09:00:00Z']) {
    const drill = await check('--as-of', time)
    expect(drill.code).not.toBe(0)
    expect(drill.stderr).toContain('real failure')
  }
  expect(writes).toEqual([])
  expect(issues[0].state).toBe('open')
  expect(comments).toHaveLength(0)
})

test('a malformed drill time fails without writes', async () => {
  const { check, writes } = github()
  for (const time of ['yesterday', '2026-02-30T07:00:00Z', '12/26/2026']) {
    expect((await check('--as-of', time)).code).not.toBe(0)
  }
  expect(writes).toEqual([])
})

test('dry run reports the proposed issue and never writes', async () => {
  const { check, writes } = github()
  const result = await check('--dry-run')
  expect(result.code).toBe(0)
  expect(result.stdout).toContain(load.name)
  expect(result.stdout).toContain('failure')
  expect(writes).toEqual([])
})

test('every way a workflow can run on a push to main counts as testing main', () => {
  for (const on of ['push', ['push', 'pull_request'], { push: null }, { push: { paths: ['src/**'] } }, { push: { branches: ['main'] } }]) {
    expect({ on, watched: testsMain(on) }).toEqual({ on, watched: true })
  }
  for (const on of ['pull_request', { workflow_dispatch: null }, { push: { branches: ['release'] } }, { push: { tags: ['v*'] } }]) {
    expect({ on, watched: testsMain(on) }).toEqual({ on, watched: false })
  }
})

test('a branch filter that the alert cannot read stops it, so no workflow goes unwatched in silence', () => {
  for (const push of [{ branches: ['**'] }, { branches: ['main', '!main'] }, { 'branches-ignore': ['main'] }]) {
    expect(() => testsMain({ push })).toThrow('Name main in `branches`')
  }
})

const alert = yaml('main-alert.yml') as {
  on: { workflow_run: { workflows: string[], types: string[], branches: string[] } }
  permissions: Record<string, string>
  jobs: Record<string, {
    if: string
    permissions?: unknown
    steps: { uses?: string, run?: string, with?: Record<string, unknown> }[]
  }>
}

test('every workflow that checks a main push triggers the alert on completion', () => {
  const names = watchedWorkflows().map(workflow => workflow.name)
  expect(names).toContain(load.name)
  expect(alert.on.workflow_run.workflows.toSorted()).toEqual(names.sort())
  expect(alert.on.workflow_run.types).toEqual(['completed'])
  expect(alert.on.workflow_run.branches).toEqual(['main'])
})

test('only issues are writable and no job overrides the alert permissions', () => {
  expect(alert.permissions).toEqual({ contents: 'read', actions: 'read', issues: 'write' })
  for (const job of Object.values(alert.jobs)) expect(job.permissions).toBeUndefined()
})

test('the alert accepts only local pushes, scheduled checks and dispatches from main', () => {
  const guard = alert.jobs.alert.if
  expect(guard).toContain("github.event.workflow_run.event == 'push'")
  expect(guard).toContain('github.event.workflow_run.head_repository.full_name == github.repository')
  expect(guard).toContain("github.ref == 'refs/heads/main'")
  expect(guard).toContain("github.event_name == 'schedule'")
})

test('only the default branch is checked out and no step interpolates the triggering head or shell input', () => {
  const steps = Object.values(alert.jobs).flatMap(job => job.steps)
  const checkouts = steps.filter(step => step.uses?.startsWith('actions/checkout@'))
  expect(checkouts.length).toBeGreaterThan(0)
  for (const checkout of checkouts) {
    expect(checkout.with).toEqual({ ref: 'main', 'persist-credentials': false })
  }
  expect(JSON.stringify(steps)).not.toContain('workflow_run.head')
  for (const step of steps) expect(step.run ?? '').not.toContain('${{')
})

test('the nightly suite includes every workflow and load only runs nightly', () => {
  for (const { file } of watchedWorkflows()) {
    expect(yaml(file).on.schedule).toEqual([{ cron: '23 7 * * *' }])
  }
  expect(Object.keys(yaml(load.file).on)).toEqual(['schedule'])
  expect(alert.jobs.alert.if).toContain("github.event.workflow_run.event == 'schedule'")
})

test('a nightly failure opens the main issue and a green push cannot clear it', async () => {
  const { check, runs, issues } = github()
  runs[load.file] = [night(1, 'failure')]
  runs[ci.file] = [run(3, 'success'), night(2, 'failure')]
  expect((await check()).code).toBe(0)
  expect(issues[0].body).toContain(load.name)
  expect(issues[0].body).toContain(night(2, 'failure').html_url)
  runs[load.file].unshift(night(4, 'success'))
  expect((await check()).code).toBe(0)
  expect(issues[0].state).toBe('open')
  runs[ci.file].unshift(night(5, 'success'))
  expect((await check()).code).toBe(0)
  expect(issues[0].state).toBe('closed')
})

test('a retired load push cannot keep the issue open after a green nightly run', async () => {
  const { check, runs, issues } = github()
  issues.push(issue(1))
  runs[load.file] = [night(2, 'success'), run(1, 'failure')]
  expect((await check()).code).toBe(0)
  expect(issues[0].state).toBe('closed')
})
