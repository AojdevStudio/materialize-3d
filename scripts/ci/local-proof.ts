// After a normal gated push: bun scripts/ci/local-proof.ts publish
// CI reads a single status on the PR head. Only the repository owner's Linux receipt can earn credit.
import { appendFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { $ } from 'bun'
import { gate, proofFile, revision } from './push-gate'

const repo = 'AojdevStudio/materialize-3d'
const owner = repo.split('/')[0]
const context = 'm3d/local-v1'
const sha = /^[0-9a-f]{40}$/
const checks = gate.filter(command => command.proof)
type Receipt = { head: string, repo: string, checks?: { green: boolean, commands: { command: string, exit: number }[] } }
type Evidence = { head: string, platform: string, commands: string[] }

export function description(head: string, receipt: Receipt, evidence: Evidence) {
  const result = receipt.checks
  if (!sha.test(head) || receipt.repo !== repo || receipt.head !== head || evidence.head !== head ||
      evidence.platform !== 'linux' || result?.green !== true || result.commands.length !== 1 ||
      result.commands[0].command !== 'bun scripts/ci/push-gate.ts' || result.commands[0].exit !== 0 ||
      !Array.isArray(evidence.commands)) return
  const names = checks.filter(c => evidence.commands.includes(c.run)).map(c => c.proof)
  if (names.length) return head + ' ' + names.join(',')
}

type Request = { event?: string, repo?: string, from?: string, actor?: string, author?: string, head?: string, sameTree: boolean }
export function proved(pr: Request, statuses: unknown): string[] {
  if (pr.event !== 'pull_request' || pr.repo !== repo || pr.from !== repo || !pr.sameTree ||
      !pr.actor || !pr.author || [pr.actor, pr.author].includes('dependabot[bot]') ||
      !pr.head || !sha.test(pr.head) || !Array.isArray(statuses)) return []
  // GitHub lists newest first. Never search past a failed or malformed replacement.
  if (statuses.some(s => typeof s?.context !== 'string')) return []
  const status = statuses.find(s => s.context.toLowerCase() === context)
  if (status?.state !== 'success' || status.creator?.login !== owner ||
      typeof status.description !== 'string' || !status.description.startsWith(pr.head + ' ')) return []
  const keys: string[] = status.description.slice(pr.head.length + 1).split(',')
  return keys.every(key => checks.some(c => c.proof === key)) ? keys : []
}

async function publish() {
  const head = await revision()
  const tool = homedir() + '/.agents/skills/review-gate/scripts/review-receipt.ts'
  await $`bun ${tool} check`
  const receipt = await Bun.file(`${homedir()}/.local/state/review-gate/${repo}/${head}.json`).json()
  const summary = description(head, receipt, await Bun.file(await proofFile()).json())
  if (!summary) throw new Error('No matching green Linux receipt. CI will run the checks.')
  await $`gh api --silent repos/${repo}/statuses/${head} -f state=success -f context=${context} -f description=${summary}`
  console.log('Published', summary)
}

async function read() {
  const env = process.env
  const head = env.PR_HEAD
  if (!head || !sha.test(head)) return
  // Actions tests a synthetic merge. A changed base can make its contents differ from the tested commit.
  const tree = async (ref: string) => (await $`git rev-parse ${ref + '^{tree}'}`.quiet().text()).trim()
  const pr = {
    head, event: env.GITHUB_EVENT_NAME, repo: env.GITHUB_REPOSITORY, from: env.PR_REPO,
    actor: env.GITHUB_ACTOR, author: env.PR_AUTHOR, sameTree: await tree(head) === await tree('HEAD'),
  }
  const api = env.GITHUB_API_URL ?? 'https://api.github.com'
  const response = await fetch(`${api}/repos/${repo}/commits/${head}/statuses?per_page=100`, {
    headers: { Authorization: `Bearer ${env.GH_TOKEN}` }, signal: AbortSignal.timeout(8000),
  })
  if (!response.ok) throw new Error('Status lookup returned ' + response.status)
  const names = proved(pr, await response.json())
  console.log('Local checks credited:', names.join(', ') || 'none')
  if (names.length) await appendFile(env.GITHUB_OUTPUT!, 'proved=,' + names.join(',') + ',\n')
}

if (import.meta.main) {
  if (Bun.argv[2] === 'publish') await publish()
  else if (Bun.argv[2] === 'read') await read().catch(() => console.warn('Proof unreadable. Running all checks.'))
  else throw new Error('Expected publish or read')
}
