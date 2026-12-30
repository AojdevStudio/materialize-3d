import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { $ } from 'bun'
import { description, proved } from './local-proof'
import { execute, gate, plan } from './push-gate'

const repo = 'AojdevStudio/materialize-3d'
const head = 'a'.repeat(40)
const pr = { event: 'pull_request', repo, from: repo, actor: 'AojdevStudio', author: 'AojdevStudio', head, sameTree: true }
const receipt = { head, repo, checks: { green: true, commands: [{ command: 'bun scripts/ci/push-gate.ts', exit: 0 }] } }
const web = gate.find(c => c.run === 'bun run test')!
const evidence = { head, platform: 'linux', commands: [web.run] }
const status = { context: 'm3d/local-v1', creator: { login: 'AojdevStudio' }, state: 'success', description: head + ' web' }

test('passing proof replaces just the named check on this commit', () => {
  expect(description(head, receipt, evidence)).toBe(status.description)
  expect(proved(pr, [status])).toEqual(['web'])
  const full = description(head, receipt, { ...evidence, commands: gate.map(c => c.run) })!
  expect(full.length).toBeLessThanOrEqual(140)
  expect(proved(pr, [{ ...status, description: full }])).toContain('layout')
})

test('missing or unreadable evidence runs everything', () => {
  for (const data of [undefined, [], {}, null, [null], [{ ...status, description: head + ' web,typo' }],
    [{ ...status, creator: { login: 'someone-else' } }]]) expect(proved(pr, data)).toEqual([])
  for (const event of ['push', 'schedule']) expect(proved({ ...pr, event }, [status])).toEqual([])
})

test('another commit or a changed merge tree cannot borrow a pass', () => {
  const other = 'b'.repeat(40)
  expect(description(head, { ...receipt, head: other }, evidence)).toBeUndefined()
  expect(description(head, receipt, { ...evidence, head: other })).toBeUndefined()
  expect(proved({ ...pr, head: other }, [status])).toEqual([])
  expect(proved({ ...pr, sameTree: false }, [status])).toEqual([])
})

test('a failed gate cannot publish proof and a newer failure overrides success', () => {
  expect(description(head, { ...receipt, checks: { ...receipt.checks, green: false } }, evidence)).toBeUndefined()
  expect(description(head, { ...receipt, checks: { green: true, commands: [{ ...receipt.checks.commands[0], exit: 1 }] } }, evidence)).toBeUndefined()
  expect(proved(pr, [{ ...status, state: 'failure' }, status])).toEqual([])
  expect(proved(pr, [{ ...status, context: status.context.toUpperCase(), state: 'failure' }, status])).toEqual([])
})

test('a fork or Dependabot as author or actor gets no shortcuts', () => {
  for (const change of [{ from: 'fork/materialize-3d' }, { actor: 'dependabot[bot]' }, { author: 'dependabot[bot]' }])
    expect(proved({ ...pr, ...change }, [status])).toEqual([])
})

test("a deliberately broken commit fails the gate's CI test command", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'broken-gate-'))
  try {
    const git = (...args: string[]) => $`git -c user.name=t -c user.email=t@example.com -c commit.gpgsign=false ${args}`.cwd(dir).quiet()
    await git('init', '-q')
    await Bun.write(join(dir, 'scripts/ci/broken.test.ts'), "import {expect,test} from 'bun:test'; test('broken',()=>expect(1).toBe(2))")
    await git('add', '.')
    await git('commit', '-qm', 'broken')
    const file = (await git('ls-files').text()).trim()
    const check = plan([file]).runs.find(c => c.run === 'bun test scripts/ci')!
    const chosen = { ...plan([file]), runs: [{ ...check, run: `cd "${dir}" && ${check.run} > result.log 2>&1` }] }
    expect(await execute(chosen)).toBe(1)
    expect(await Bun.file(join(dir, 'result.log')).text()).toContain('(fail) broken')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a fresh checkout builds the production subpath even with site test credit', async () => {
  const { jobs: { site } } = Bun.YAML.parse(await Bun.file(join(import.meta.dir, '../../.github/workflows/ci.yml')).text())
  expect(site.defaults.run['working-directory']).toBe('site')
  expect(site.steps).toContainEqual(expect.objectContaining({
    if: "${{ contains(needs.mac-paths.outputs.proved, ',site,') }}",
    run: 'SITE_BASE=/materialize-3d/ bun run build',
  }))
})

test('each fallback tests its own proof key, including the shared action', async () => {
  const workflow = Bun.YAML.parse(await Bun.file(join(import.meta.dir, '../../.github/workflows/ci.yml')).text())
  const shared = Bun.YAML.parse(await Bun.file(join(import.meta.dir, '../../.github/actions/shared-checks/action.yml')).text())
  const { linux, mobile, site, macos } = workflow.jobs
  const key = (step: { if?: string }) => step.if?.match(/!contains\((?:needs.mac-paths.outputs|inputs)\.proved, ',(\w+),'\)/)?.[1]
  const steps = [...linux.steps, ...mobile.steps, ...site.steps, ...shared.runs.steps]
  const names = new Set<string>()
  for (const { proof, run } of gate) {
    if (!proof) continue
    expect(names.has(proof)).toBe(false)
    names.add(proof)
    const matches = steps.filter(step => {
      if (!step.run || key(step) !== proof) return false
      const folder = step['working-directory'] ?? (site.steps.includes(step) ? 'site' : undefined)
      const command = folder ? 'cd ' + folder + ' && ' + step.run : step.run
      return run === command || (proof === 'smoke' && run.endsWith(' && ' + command))
    })
    expect({ proof, count: matches.length }).toEqual({ proof, count: 1 })
  }
  for (const job of [linux, mobile, site]) {
    expect(job.needs).toBe('mac-paths')
    expect(job.if).toBe('${{ !cancelled() }}')
    expect(job['runs-on']).toBe('ubuntu-latest')
  }
  expect(linux.steps.find((s: { uses?: string }) => s.uses === './.github/actions/shared-checks').with.proved).toBe('${{ needs.mac-paths.outputs.proved }}')
  expect(JSON.stringify(macos.steps)).not.toContain('proved')
  expect(macos['runs-on']).toContain('macos-latest')
  expect(macos['runs-on']).toContain('github.event.pull_request.head.repo.full_name == github.repository')
})

test('the Actions reader writes only validated checks and falls back on an API failure', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'proof-'))
  const output = join(dir, 'output')
  const commit = (await $`git rev-parse HEAD`.quiet().text()).trim()
  let unavailable = false
  const api = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    fetch(request) {
      if (new URL(request.url).pathname !== `/repos/${repo}/commits/${commit}/statuses`) return new Response(null, { status: 404 })
      return unavailable ? new Response(null, { status: 503 }) : Response.json([{ ...status, description: commit + ' web,layout' }])
    },
  })
  try {
    const read = async () => {
      await Bun.write(output, '')
      await $`${process.execPath} ${join(import.meta.dir, 'local-proof.ts')} read`.env({
        PATH: process.env.PATH, GITHUB_EVENT_NAME: pr.event, GITHUB_REPOSITORY: repo, GITHUB_ACTOR: pr.actor,
        PR_AUTHOR: pr.author, PR_HEAD: commit, PR_REPO: repo, GITHUB_OUTPUT: output, GITHUB_API_URL: api.url.origin, GH_TOKEN: 'fixture',
      }).quiet()
      return Bun.file(output).text()
    }
    expect(await read()).toBe('proved=,web,layout,\n')
    unavailable = true
    expect(await read()).toBe('')
  } finally {
    api.stop(true)
    rmSync(dir, { recursive: true, force: true })
  }
})
