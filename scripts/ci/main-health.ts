export type Run = {
  event: string
  head_branch: string
  run_number: number
  created_at: string
  status: string
  conclusion: string | null
  head_sha: string
  html_url: string
}
type Workflow = { file: string, name: string }

function decidingRun(runs: Run[]) {
  const pushes = runs.filter(run => run.event === 'push' && run.head_branch === 'main')
    .sort((a, b) => b.run_number - a.run_number)
  // A timeout can appear as cancelled. Ignore it only if another run covers those commits.
  return pushes.find((run, index) => run.status === 'completed' && (run.conclusion !== 'cancelled' || index === 0))
}

export function redWorkflows(histories: (Workflow & { runs: Run[] })[]) {
  return histories.flatMap(({ file, name, runs }) => {
    const run = decidingRun(runs)
    return run && run.conclusion !== 'success' ? [{ file, name, run }] : []
  })
}
