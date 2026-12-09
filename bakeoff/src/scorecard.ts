/**
 * Rebuilds the scorecard from the records alone (rules sections 7, 9, and 10).
 *
 *   bun bakeoff/src/scorecard.ts --records bakeoff/baseline [--records <phase2 folder>] [--print-check passed|failed|"not run"]
 *
 * Every number comes from a record and is measured, apart from cost, which is the catalog price Pi computes (an
 * estimate). The verdicts use only a batch that holds both engines with every run's score. A batch of manifold3d alone
 * is the baseline: it reports the gate, F, dimension errors, E, and cost, and says that V and the verdicts come in Phase 2.
 */
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { PROMPTS } from './frozen'
import { type BakeoffRecord, readRecords } from './record'
import { ENGINES, type Engine } from './seed'
import { CATEGORIES, type Category, judgeKind, kindDefault, type KindResult, overall, type PrintCheck, type PromptRuns, printCheckRun } from './verdict'

const mean = (xs: number[]) => (xs.length === 0 ? null : xs.reduce((a, b) => a + b, 0) / xs.length)
const median = (xs: number[]) => {
  if (xs.length === 0) return null
  const s = [...xs].sort((a, b) => a - b)
  const m = Math.floor(s.length / 2)
  return s.length % 2 === 1 ? (s[m] as number) : ((s[m - 1] as number) + (s[m] as number)) / 2
}
const fmt = (x: number | null, digits = 2) => (x === null ? 'n/a' : x.toFixed(digits))
const usd = (x: number) => `$${x.toFixed(2)}`

/** F as the verdict reads it: a run that failed the gate has F = 0. */
const gatedF = (r: BakeoffRecord) => (r.gate.pass ? r.scores.F : 0)

function promptRow(runs: BakeoffRecord[]) {
  const passing = runs.filter((r) => r.gate.pass)
  return {
    runs: runs.length,
    gate: passing.length,
    F: mean(runs.map(gatedF)),
    Fpassing: mean(passing.map((r) => r.scores.F)),
    dimMedian: median(passing.flatMap((r) => (r.scores.dimension.median === null ? [] : [r.scores.dimension.median]))),
    dimWorst: passing.reduce<number | null>((w, r) => (r.scores.dimension.worst === null ? w : Math.max(w ?? 0, r.scores.dimension.worst)), null),
    missing: runs.reduce((n, r) => n + r.scores.missing, 0),
    E: mean(runs.map((r) => (r.gate.pass ? r.scores.E : 0))),
    wall: mean(runs.map((r) => r.outcome.wallMinutes)),
    calls: mean(runs.map((r) => r.outcome.modelCalls)),
    turns: mean(runs.map((r) => r.outcome.turns)),
    tokens: runs.reduce((n, r) => n + r.outcome.tokens.total, 0),
    cost: runs.reduce((n, r) => n + r.outcome.costUsd, 0),
    reruns: runs.reduce((n, r) => n + r.attempts.filter((a) => a.outcome !== 'scored').length, 0),
    score: runs.every((r) => r.scores.score !== null) ? mean(runs.map((r) => r.scores.score as number)) : null,
    failures: runs.filter((r) => !r.gate.pass).map((r) => `r${r.run}: ${failedItems(r).join(', ')}`),
  }
}

function failedItems(r: BakeoffRecord): string[] {
  const items = (['caps', 'files', 'closed', 'printable', 'delivered', 'boundary'] as const).filter((k) => !r.gate[k].pass)
  return r.outcome.ended === 'infrastructure_limit' ? ['infrastructure limit'] : items
}

function batchSection(name: string, records: BakeoffRecord[], print: PrintCheck): string[] {
  const out: string[] = []
  const engines = ENGINES.filter((e) => records.some((r) => r.engine === e))
  out.push(`## Batch ${name}`, '')
  out.push(`${records.length} records. App commit ${[...new Set(records.map((r) => r.settings.appCommit.slice(0, 7)))].join(', ')}. Engines: ${engines.join(', ')}.`, '')
  for (const engine of engines) {
    const mine = records.filter((r) => r.engine === engine)
    out.push(`### ${engine}: per prompt`, '')
    out.push('| Prompt | Gate | F (gate as 0) | F (passing) | Dim error median / worst (mm) | Missing | E | Wall (min) | Turns | Model calls | Tokens | Cost (est.) | Reruns | Score | Gate failures |')
    out.push('|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|')
    for (const p of PROMPTS) {
      const runs = mine.filter((r) => r.prompt === p.id)
      if (runs.length === 0) continue
      const row = promptRow(runs)
      out.push(
        `| ${p.id} | ${row.gate}/${row.runs} | ${fmt(row.F)} | ${fmt(row.Fpassing)} | ${fmt(row.dimMedian, 3)} / ${fmt(row.dimWorst, 3)} | ${row.missing} | ${fmt(row.E)} | ${fmt(row.wall, 1)} | ${fmt(row.turns, 1)} | ${fmt(row.calls, 1)} | ${row.tokens.toLocaleString('en-US')} | ${usd(row.cost)} | ${row.reruns} | ${fmt(row.score, 1)} | ${row.failures.join('; ') || 'none'} |`,
      )
    }
    out.push('', `### ${engine}: per category`, '')
    out.push('| Category | Gate | F (gate as 0) | Dim error median (mm) | E | Wall (min) | Tokens | Cost (est.) | Score |')
    out.push('|---|---|---|---|---|---|---|---|---|')
    for (const c of CATEGORIES) {
      const runs = mine.filter((r) => r.category === c)
      if (runs.length === 0) continue
      const row = promptRow(runs)
      out.push(`| ${c} | ${row.gate}/${row.runs} | ${fmt(row.F)} | ${fmt(row.dimMedian, 3)} | ${fmt(row.E)} | ${fmt(row.wall, 1)} | ${row.tokens.toLocaleString('en-US')} | ${usd(row.cost)} | ${fmt(row.score, 1)} |`)
    }
    const all = promptRow(mine)
    out.push('', `Totals: ${all.gate}/${all.runs} passed the gate. ${all.tokens.toLocaleString('en-US')} tokens, ${usd(all.cost)} estimated, ${fmt(mine.reduce((n, r) => n + r.outcome.wallMinutes, 0), 1)} run minutes, ${all.reruns} infrastructure reruns.`, '')
  }

  // Rules section 9: the verdict reads every slot of both engines, all on one app commit, each with its score.
  const commits = new Set(records.map((r) => r.settings.appCommit))
  const missing = ENGINES.flatMap((e) => PROMPTS.flatMap((p) => [1, 2, 3].filter((n) => !records.some((r) => r.engine === e && r.prompt === p.id && r.run === n)).map((n) => `${e} ${p.id} r${n}`)))
  const unscored = records.filter((r) => r.scores.score === null)
  const wait =
    engines.length < 2
      ? 'This batch holds one engine. V and the verdicts come in Phase 2, from a batch that runs both engines on one commit.'
      : commits.size > 1
        ? `The records span ${commits.size} app commits, and the verdict needs one.`
        : missing.length > 0
          ? `${missing.length} slots have no record yet, first ${missing.slice(0, 3).join(', ')}.`
          : unscored.length > 0
            ? `${unscored.length} runs have no score yet, so the verdicts wait for the judges.`
            : null
  if (wait !== null) {
    out.push('### Verdicts', '', wait, '')
    return out
  }
  const runsOf = (engine: Engine, prompt: string) => records.filter((r) => r.engine === engine && r.prompt === prompt).map((r) => ({ run: r.run, gate: r.gate.pass, score: r.scores.score as number, F: gatedF(r) }))
  const kinds = Object.fromEntries(
    CATEGORIES.map((c) => {
      const prompts: PromptRuns[] = PROMPTS.filter((p) => p.category === c).map((p) => ({ prompt: p.id, manifold: runsOf('manifold', p.id), blender: runsOf('blender', p.id) }))
      return [c, judgeKind(c, prompts)]
    }),
  ) as Record<Category, KindResult>
  out.push('### Verdicts (rules section 9)', '')
  out.push('| Kind | d | 95% interval | Gate failures (manifold3d / Blender) | Fit floor | Verdict |')
  out.push('|---|---|---|---|---|---|')
  for (const c of CATEGORIES) {
    const k = kinds[c]
    out.push(`| ${c} | ${k.d.toFixed(2)} | [${k.interval[0].toFixed(2)}, ${k.interval[1].toFixed(2)}] | ${k.gateFailures.manifold} / ${k.gateFailures.blender} | ${c === 'fit' ? (k.floor ? 'holds' : 'fails') : 'n/a'} | ${k.verdict} |`)
  }
  const p03 = (engine: Engine) => printCheckRun(runsOf(engine, 'p03-snap-box'))
  // An engine with no gate-passing p03 run fails the print check, whatever was passed in.
  const checked: PrintCheck = p03('blender') === undefined ? 'failed' : print
  const note = checked !== print ? ` Blender has no gate-passing p03 run, so its print check fails (given: ${print}).` : ''
  out.push('', `Print check (p03-snap-box): ${checked}.${note} Runs to print: manifold3d r${p03('manifold') ?? 'none'}, Blender r${p03('blender') ?? 'none'}.`)
  const verdict = overall(kinds, checked)
  out.push('', `**Overall verdict: ${verdict}**`, '')
  out.push('Recommended default engine per kind (Ossie makes the final pick):', '', '| Kind | Default |', '|---|---|')
  for (const c of CATEGORIES) {
    const pick = verdict === 'Make default' ? 'Blender' : kindDefault(kinds[c], checked)
    out.push(`| ${c} | ${pick === 'Pending' ? 'Pending print check (manifold3d until it runs)' : pick}${kinds[c].verdict === 'Inconclusive' ? ' (Inconclusive)' : ''} |`)
  }
  out.push('')
  out.push('Per prompt, no verdict:', '', '| Prompt | manifold3d mean | Blender mean | d | Gate failures (manifold3d / Blender) |', '|---|---|---|---|---|')
  for (const p of PROMPTS) {
    const m = runsOf('manifold', p.id)
    const b = runsOf('blender', p.id)
    const mm = mean(m.map((r) => r.score))
    const bm = mean(b.map((r) => r.score))
    out.push(`| ${p.id} | ${fmt(mm, 1)} | ${fmt(bm, 1)} | ${mm === null || bm === null ? 'n/a' : (bm - mm).toFixed(1)} | ${m.filter((r) => !r.gate).length} / ${b.filter((r) => !r.gate).length} |`)
  }
  out.push('')
  return out
}

function main() {
  const { values } = parseArgs({ options: { records: { type: 'string', multiple: true }, 'print-check': { type: 'string' } }, strict: true })
  const dirs = values.records ?? []
  if (dirs.length === 0) throw new Error('usage: scorecard.ts --records <folder> [--records <folder>] [--print-check passed|failed|"not run"]')
  const print = (values['print-check'] ?? 'not run') as PrintCheck
  const records = dirs.flatMap((d) => readRecords(resolve(d)))
  // One record per slot: a folder given twice, or two copies of a slot, would weigh the means and the picks.
  const seen = new Map<string, number>()
  for (const r of records) {
    const slot = `${r.batch} ${r.engine} ${r.prompt} r${r.run}`
    seen.set(slot, (seen.get(slot) ?? 0) + 1)
  }
  const twice = [...seen].filter(([, n]) => n > 1).map(([slot]) => slot)
  if (twice.length > 0) throw new Error(`these slots have more than one record: ${twice.join(', ')}`)
  const batches = [...new Set(records.map((r) => r.batch))]
  const lines = ['# Bake-off scorecard', '', 'Every number is measured from the records, apart from cost, which is the catalog price Pi computes (an estimate).', '']
  for (const batch of batches) lines.push(...batchSection(batch, records.filter((r) => r.batch === batch), print))
  // Rules section 10: Phase 0 and Phase 2 manifold3d side by side, so a drift shows.
  if (batches.length > 1) {
    lines.push('## manifold3d drift between batches', '', `| Prompt | ${batches.join(' | ')} |`, `|---|${batches.map(() => '---').join('|')}|`)
    for (const p of PROMPTS) {
      const cells = batches.map((b) => {
        const runs = records.filter((r) => r.batch === b && r.engine === 'manifold' && r.prompt === p.id)
        return runs.length === 0 ? 'n/a' : `gate ${runs.filter((r) => r.gate.pass).length}/${runs.length}, F ${fmt(mean(runs.map(gatedF)))}`
      })
      lines.push(`| ${p.id} | ${cells.join(' | ')} |`)
    }
    lines.push('')
  }
  console.log(lines.join('\n'))
}

main()
