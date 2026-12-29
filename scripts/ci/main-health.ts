// bun scripts/ci/main-health.ts [--dry-run] [--as-of <ISO time>]
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'

export type Run = {
  id: number
  run_attempt: number
  event: string
  head_branch: string
  run_number: number
  created_at: string
  updated_at: string
  status: string
  conclusion: string | null
  head_sha: string
  html_url: string
}
type Workflow = { file: string, name: string }

type Event = 'push' | 'schedule'

function decidingRun(runs: Run[], event: string) {
  const eligible = runs.filter(run => run.event === event && run.head_branch === 'main')
    .sort((a, b) => b.run_number - a.run_number)
  // GitHub reports a timeout as cancelled too. A newer run superseded this one only if it existed before
  // this one ended. Then the newer run covers these commits. Otherwise this run decides, like any other failure.
  const superseded = (run: Run, newer?: Run) =>
    run.conclusion === 'cancelled' && newer !== undefined && Date.parse(newer.created_at) <= Date.parse(run.updated_at)
  return eligible.find((run, index) => run.status === 'completed' && !superseded(run, eligible[index - 1]))
}

export function redWorkflows(histories: (Workflow & { event: Event, runs: Run[] })[]) {
  // A push cannot clear a failing nightly suite, or vice versa.
  return histories.flatMap(({ file, name, event, runs }) => {
    const run = decidingRun(runs, event)
    return run && run.conclusion !== 'success' ? [{ file, name, run }] : []
  })
}

type Push = { branches?: string[], tags?: string[] } | null

/** Whether a workflow's `on` runs it for a push to main. GitHub takes one event name, a list, or a map. */
export function testsMain(on: unknown) {
  if (typeof on === 'string' || Array.isArray(on)) return [on].flat().includes('push')
  const events = on as { push?: Push }
  if (!('push' in events)) return false
  const branches = events.push?.branches
  if ('branches-ignore' in (events.push ?? {}) || branches?.some(branch => /[*?+[\]!]/.test(branch))) {
    throw new Error('Name main in `branches`. The main branch alert does not read patterns or `branches-ignore`.')
  }
  return branches?.includes('main') ?? events.push?.tags === undefined
}

export function watchedWorkflows(): (Workflow & { events: Event[] })[] {
  const dir = join(import.meta.dir, '../../.github/workflows')
  return readdirSync(dir).filter(file => /\.ya?ml$/.test(file)).sort().flatMap(file => {
    const workflow = Bun.YAML.parse(readFileSync(join(dir, file), 'utf8')) as { name: string, on: unknown }
    const nightly = file !== 'main-alert.yml' && typeof workflow.on === 'object' && workflow.on !== null && 'schedule' in workflow.on
    const events: Event[] = []
    if (testsMain(workflow.on)) events.push('push')
    if (nightly) events.push('schedule')
    return events.length ? [{ file, name: workflow.name, events }] : []
  })
}

const title = 'Main branch alert'
const bot = 'github-actions[bot]'
const drill = 'Drill for'
type Comment = { user: { login: string } | null, body: string | null }
type Issue = Comment & { number: number, title: string, pull_request?: unknown }

async function main() {
  const { values } = parseArgs({ options: { 'as-of': { type: 'string' }, 'dry-run': { type: 'boolean' } } })
  const asOf = values['as-of']
  const cutoff = asOf === undefined ? Infinity : Temporal.Instant.from(asOf).epochMilliseconds
  const { GITHUB_REPOSITORY: repo, GITHUB_API_URL = 'https://api.github.com' } = process.env
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN
  if (!repo || !token) throw new Error('Set GITHUB_REPOSITORY and GITHUB_TOKEN or GH_TOKEN.')

  async function api(path: string, method = 'GET', data?: object) {
    if (method !== 'GET') {
      console.log(method, path, data)
      if (values['dry-run']) return
    }
    const res = await fetch(`${GITHUB_API_URL}/repos/${repo}/${path}`, {
      method, body: JSON.stringify(data),
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    })
    if (!res.ok) throw new Error(`${method} ${path} returned HTTP ${res.status}`)
    return res.json()
  }

  async function list<T>(path: string): Promise<T[]> {
    const rows: T[] = []
    for (let page = 1; ; page++) {
      const batch: T[] = await api(`${path}?per_page=100&page=${page}`)
      rows.push(...batch)
      if (batch.length < 100) return rows
    }
  }

  // GitHub lists a run once, as its newest attempt. While a retry is going, the attempt before it still decides.
  async function lastFinished(run: Run): Promise<Run> {
    if (run.status === 'completed' || run.run_attempt === 1) return run
    return lastFinished(await api(`actions/runs/${run.id}/attempts/${run.run_attempt - 1}`))
  }

  async function history(workflow: Workflow, event: Event) {
    const runs: Run[] = []
    // Keep push history unfiltered to avoid GitHub's 1,000-result cap. Query schedules
    // separately so a missing first nightly run doesn't mean scanning years of PRs.
    const filter = event === 'schedule' ? '&event=schedule' : ''
    for (let page = 1; ; page++) {
      const { workflow_runs: batch }: { workflow_runs: Run[] } =
        await api(`actions/workflows/${encodeURIComponent(workflow.file)}/runs?per_page=100&page=${page}${filter}`)
      const mainRuns = batch.filter(run =>
        run.event === event && run.head_branch === 'main' && Date.parse(run.created_at) <= cutoff)
      runs.push(...await Promise.all(mainRuns.map(lastFinished)))
      if (batch.length < 100 || decidingRun(runs, event)) return { ...workflow, event, runs }
    }
  }

  const red = redWorkflows(await Promise.all(watchedWorkflows().flatMap(workflow => workflow.events.map(event => history(workflow, event)))))
  const issues = (await list<Issue>('issues')).filter(issue =>
    !issue.pull_request && issue.title === title && issue.user?.login === bot)
  const rows = red.map(({ name, run }) =>
    `- [${name} #${run.run_number}](${run.html_url}) ${run.conclusion} at ${run.head_sha.slice(0, 8)}`)
  const body = [asOf && `${drill} ${asOf}.\n`, ...rows].filter(Boolean).join('\n')
  console.log(body || 'No red workflows on main.')

  // Comment first. If the edit fails, the last bot comment records what the owner already saw.
  async function comment(path: string, text: string) {
    const comments = await list<Comment>(path)
    if (comments.findLast(c => c.user?.login === bot)?.body !== text) await api(path, 'POST', { body: text })
  }

  // A drill shows an old result, so it must not edit or close an alert for a real one.
  if (asOf && issues.some(issue => !issue.body?.startsWith(drill))) throw new Error('An alert for a real failure is open. Run the drill after it closes.')

  const [current, ...duplicates] = issues
  if (!red.length) {
    for (const issue of issues) {
      await comment(`issues/${issue.number}/comments`, 'No red workflows remain on main.')
      await api(`issues/${issue.number}`, 'PATCH', { state: 'closed' })
    }
  } else if (!current) {
    await api('issues', 'POST', { title, body, labels: ['ci'], assignees: [repo.split('/')[0]] })
  } else {
    if (body !== current.body) {
      const added = rows.filter((_, i) => !current.body?.includes(`](${red[i].run.html_url})`))
      if (added.length) await comment(`issues/${current.number}/comments`, added.join('\n'))
      await api(`issues/${current.number}`, 'PATCH', { body })
    }
    for (const issue of duplicates) await api(`issues/${issue.number}`, 'PATCH', { state: 'closed' })
  }
}

if (import.meta.main) await main()
