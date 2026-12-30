/**
 * Scores every record again from its saved run, with the scorer as it is now. Rules say a record scored under an old
 * rule is scored again. The same holds for a scorer fix. The run itself is not repeated: its project folder, observer
 * log, and slice receipts are read from its attempt folder.
 *
 *   bun bakeoff/src/rescore.ts --records bakeoff/baseline
 */
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { bambuCli, frozenStudio, SCRATCH } from './batch'
import { prompt as promptById } from './frozen'
import { readRecords, writeRecord } from './record'
import { scoreAttempt } from './score'
import type { SliceReceipt } from './sidecar'
import { attemptPaths } from './slot'

async function main() {
  const { values } = parseArgs({ options: { records: { type: 'string' } }, strict: true })
  if (values.records === undefined) throw new Error('usage: rescore.ts --records <folder>')
  const dir = resolve(values.records)
  const cli = bambuCli()
  // Before any record is rewritten: a saved run is sliced again only by the build it was recorded on.
  await frozenStudio(cli, join(SCRATCH, 'rescore', 'preset-cache'))
  for (const record of readRecords(dir)) {
    const { outcome } = record
    const { ended } = outcome
    if (ended === 'infrastructure_limit' || record.artifacts.project === null) continue
    const paths = attemptPaths(record.artifacts.dir)
    const receipts = readFileSync(paths.hostLog, 'utf8')
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => JSON.parse(line) as { t: string; receipt?: SliceReceipt })
      .flatMap((line) => (line.t === 'slice' && line.receipt !== undefined ? [line.receipt] : []))
    const again = await scoreAttempt(
      promptById(record.prompt),
      paths,
      {
        kind: 'run',
        ended,
        error: outcome.error,
        project: record.artifacts.project,
        projectDir: join(paths.projects, record.artifacts.project),
        firstMessageAt: outcome.firstMessageAt,
        endedAt: outcome.endedAt,
        turns: outcome.turns,
        continuations: outcome.continuations,
        receipts,
      },
      {
        batch: record.batch,
        engine: record.engine,
        run: record.run,
        appCommit: record.settings.appCommit,
        bambuStudio: record.settings.bambuStudio,
        // The versions the run used, kept as recorded. A record from before they were kept has null.
        blender: record.settings.blender,
        blenderMcp: record.settings.blenderMcp,
        bambuCli: cli,
        presetCache: join(SCRATCH, record.batch, 'preset-cache'),
        attempts: record.attempts,
      },
    )
    // What the run made does not change: its renders and judge scores stay. A passing run's score built on the old F is
    // cleared, and `judge.ts import` builds it again. A failing run scores 0.
    const kept = { ...again, renders: record.renders, scores: { ...again.scores, V: record.scores.V, judges: record.scores.judges, score: again.scores.score } }
    writeRecord(dir, kept)
    const changed = again.scores.F !== record.scores.F || again.gate.pass !== record.gate.pass
    console.log(`${record.engine} ${record.prompt} r${record.run}: gate ${again.gate.pass ? 'pass' : 'fail'}, F ${again.scores.F.toFixed(2)}${changed ? ` (was gate ${record.gate.pass ? 'pass' : 'fail'}, F ${record.scores.F.toFixed(2)})` : ''}`)
  }
}

if (import.meta.main) await main()
