import { afterAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, normalize } from 'node:path'
import { $ } from 'bun'
import { type Command, execute, explain, gate, noHeavyTests, plan, shared } from './push-gate'

const root = join(import.meta.dir, '../..')
const tracked = (await $`git ls-files -z`.cwd(root).quiet().text()).split('\0').filter((file) => file !== '')
const all = gate.map(({ run }) => run)
const light = gate.filter(({ paths }) => paths === 'every change').map(({ run }) => run)
const runs = (...changed: string[]) => plan(changed).runs.map(({ run }) => run)
/** The one gate command that holds `part`. */
const command = (part: string) => {
  const found = all.filter((run) => run.includes(part))
  expect(found).toHaveLength(1)
  return found[0]!
}

describe('what runs everything', () => {
  test('a changed path that no command lists, alone or beside listed ones', () => {
    for (const file of ['brand-new-dir/thing.ts', 'Makefile', 'src-watch/main.rs', '.cargo/config.toml']) {
      for (const changed of [[file], ['README.md', 'site/index.html', file]]) {
        expect({ changed, runs: runs(...changed) }).toEqual({ changed, runs: all })
      }
      expect(plan([file]).full).toBe(`no command in scripts/ci/push-gate.ts lists ${file}`)
    }
  })

  test('a change to the gate, the map, CI, a lockfile, a package file, or shared config', () => {
    const lockfiles = tracked.filter((file) => /(^|\/)(bun\.lock|uv\.lock|Cargo\.lock|package\.json)$/.test(file))
    expect(lockfiles.length).toBeGreaterThan(6)
    const rootConfig = tracked.filter((file) => /^[^/]+\.(json|ts)$/.test(file))
    expect(rootConfig).toContain('vite.config.ts')
    // Everything under these two folders but the two recorded lists on `noHeavyTests`.
    const lists = ['.github/flow-models.txt', 'scripts/ci/privacy-claims.sha256']
    const ci = tracked.filter((file) => /^(\.github|scripts)\//.test(file) && !lists.includes(file))
    expect(ci).toContain('.github/workflows/ci.yml')
    for (const file of ['.review-gate', 'scripts/ci/push-gate.ts', 'scripts/ci/changed-files.ts', ...ci, ...lockfiles, ...rootConfig]) {
      expect({ file, runs: runs('README.md', file) }).toEqual({ file, runs: all })
    }
  })

  test('a comparison that failed, or that lists no file', () => {
    expect(plan(undefined).runs.map(({ run }) => run)).toEqual(all)
    expect(plan([]).runs.map(({ run }) => run)).toEqual(all)
  })
})

describe('the comparison with main, in a real repository', () => {
  const dir = mkdtempSync(join(tmpdir(), 'push-gate-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))
  const git = (...args: string[]) => $`git -c user.name=t -c user.email=t@example.com -c commit.gpgsign=false ${args}`.cwd(dir).quiet()
  const write = (file: string, text: string) => {
    mkdirSync(dirname(join(dir, file)), { recursive: true })
    writeFileSync(join(dir, file), text)
  }
  /** What the real script says it would run. */
  const printed = async (env: Record<string, string> = {}) =>
    $`${process.execPath} ${join(import.meta.dir, 'push-gate.ts')} --plan`.cwd(dir).env({ ...process.env, ...env }).quiet().text()
  const FULL = `FULL run, all ${all.length} commands`

  test('no main to compare with, an unreadable one, no Git at all, or no change runs everything', async () => {
    await git('init', '-q', '-b', 'work')
    write('site/a.html', 'one\n'.repeat(20))
    await git('add', '.')
    await git('commit', '-qm', 'base')
    expect(await printed()).toContain(`${FULL}: Git could not compare`)

    await git('update-ref', 'refs/remotes/origin/main', 'HEAD')
    expect(await printed()).toContain(`${FULL}: the comparison with main lists no changed file`)

    write('site/b.html', 'two\n')
    await git('add', '.')
    await git('commit', '-qm', 'change')
    expect(await printed()).toContain('SCOPED run')
    expect(await printed({ PATH: '/nonexistent' })).toContain(`${FULL}: Git could not compare`)

    writeFileSync(join(dir, '.git/refs/remotes/origin/main'), `${'1'.repeat(40)}\n`)
    expect(await printed()).toContain(`${FULL}: Git could not compare`)
  })

  test('a commit counts even when the working tree undoes it, and so does an edit not committed yet', async () => {
    write('site/c.html', 'three\n')
    write('bakeoff/rules.md', 'one\n')
    await git('add', '.')
    await git('commit', '-qm', 'base')
    await git('update-ref', 'refs/remotes/origin/main', 'HEAD')
    write('site/c.html', 'edited\n')
    write('docs/page.md', 'text\n')
    await git('add', '.')
    await git('commit', '-qm', 'change')
    write('site/c.html', 'three\n')
    expect(await printed()).toContain(`runs: ${command('site && bunx playwright test')}\n    for site/c.html`)
    write('bakeoff/rules.md', 'edited\n')
    expect(await printed()).toContain('for bakeoff/rules.md')
    await git('checkout', '-q', '.')
  })

  test('a moved file counts under its old and new path, and a deleted one under its path', async () => {
    write('bakeoff/py/old.py', 'text\n'.repeat(20))
    await git('add', '.')
    await git('commit', '-qm', 'base')
    await git('update-ref', 'refs/remotes/origin/main', 'HEAD')
    mkdirSync(join(dir, 'docs'), { recursive: true })
    renameSync(join(dir, 'bakeoff/py/old.py'), join(dir, 'docs/new.md'))
    await git('add', '-A')
    await git('commit', '-qm', 'move')
    const moved = await printed()
    expect(moved).toContain('SCOPED run')
    expect(moved).toContain(`runs: ${command('pytest -q tests')}\n    for bakeoff/py/old.py`)
    expect(moved).toContain('needs no heavy command: docs/new.md')

    await git('rm', '-q', 'site/a.html')
    await git('commit', '-qm', 'delete')
    expect(await printed()).toContain(`runs: ${command('site && bunx playwright test')}\n    for site/a.html`)
  })
})

describe('the table', () => {
  test('every command runs for some tracked file, and none is listed twice', () => {
    expect(new Set(all).size).toBe(all.length)
    expect(all.filter((run) => !light.includes(run) && !tracked.some((file) => plan([file]).full === undefined && runs(file).includes(run)))).toEqual([])
  })

  // A fresh worktree has nothing installed or built, so a scoped run must bring what its commands use, in order.
  test('a command never runs without the installs and builds it uses', () => {
    const uses: [string, string[]][] = [
      ['cd sidecar && bun install --frozen-lockfile && bunx', ['bun install --frozen-lockfile']],
      // The bake-off compiles sidecar sources, whose packages only the sidecar's install brings.
      ['cd bakeoff && bun install --frozen-lockfile && bunx', ['cd sidecar && bun install --frozen-lockfile']],
      ['bun scripts/release/check-no-e2e-harness.ts', ['bun run build']],
      ['cd src-tauri && cargo test --lib --locked', ['bun run build', 'scripts/build-sidecar.sh']],
      ['cargo build --locked', ['bun run build', 'scripts/build-sidecar.sh', 'cd bakeoff && bun install --frozen-lockfile', 'test -x']],
      ['cd src-mobile && cargo test', ['bun run build:mobile']],
      ['cd site && bunx playwright', ['cd site && bun install --frozen-lockfile']],
    ]
    const missing = new Set<string>()
    for (const file of tracked) {
      const chosen = runs(file)
      for (const [part, needed] of uses) {
        for (const [at, run] of chosen.entries()) {
          if (!run.startsWith(part)) continue
          for (const need of needed) if (!chosen.slice(0, at).some((earlier) => earlier.startsWith(need))) missing.add(`${run} runs without ${need}`)
        }
      }
    }
    expect([...missing]).toEqual([])
  })

  test('.review-gate runs this gate and nothing else', () => {
    const lines = readFileSync(join(root, '.review-gate'), 'utf8').split('\n').filter((line) => line.trim() !== '' && !line.startsWith('#'))
    expect(lines).toEqual(['bun scripts/ci/push-gate.ts'])
  })

  // The gate may leave a command to CI only because CI runs it: ci.yml runs on every pull request and every push to main.
  test('ci.yml runs every gate command', () => {
    type Step = { if?: string; run?: string; uses?: string; 'working-directory'?: string }
    type Job = { steps: Step[]; defaults?: { run?: { 'working-directory'?: string } } }
    const read = (file: string) => Bun.YAML.parse(readFileSync(join(root, file), 'utf8'))
    const spelled = (step: Step, folder?: string): string[] => {
      if (step.uses?.startsWith('./')) return (read(`${step.uses}/action.yml`) as { runs: Job }).runs.steps.flatMap((inner) => spelled(inner))
      if (step.run === undefined) return []
      const lines = step.run.trim().split('\n').map((line) => line.trim()).join(' && ')
      const where = step['working-directory'] ?? folder
      return [where === undefined ? lines : `cd ${where} && ${lines}`, lines]
    }
    const { on, jobs } = read('.github/workflows/ci.yml') as { on: unknown; jobs: Record<string, Job> }
    expect(on).toEqual({ pull_request: null, push: { branches: ['main'] }, schedule: [{ cron: '23 7 * * *' }] })
    const inCi = new Set(Object.values(jobs).flatMap((job) => job.steps.flatMap((step) => spelled(step, job.defaults?.run?.['working-directory']))))
    // The Blender tests also need the slicer. CI builds it unconditionally before the smoke step.
    const steps = jobs.linux.steps
    const smoke = steps.findIndex(step => step.run?.includes('slicer-smoke.ts'))
    expect(smoke).toBeGreaterThan(0)
    expect(steps[smoke - 1].if).toBeUndefined()
    inCi.add(steps[smoke - 1].run + ' && ' + steps[smoke].run)
    // A CI step can go on after the gate's command, as an install that its step follows with the tests.
    const covered = ({ run, ci = run }: Command) => [...inCi].some((step) => step === ci || step.startsWith(`${ci} && `))
    expect(gate.filter((entry) => !covered(entry)).map(({ run }) => run)).toEqual([])
  })

  test('only a path on the short list with a reason skips the heavy commands', () => {
    for (const { why } of noHeavyTests) expect(why.length).toBeGreaterThan(20)
    const listed = noHeavyTests.flatMap(({ paths }) => paths).map((path) => new Bun.Glob(path))
    const skips = tracked.filter((file) => plan([file]).full === undefined && runs(file).length === light.length)
    expect(skips).toContain('docs/releasing.md')
    expect(skips.filter((file) => !listed.some((glob) => glob.match(file)))).toEqual([])
    // The reasons given for the two recorded lists: one reader each, which the gate or CI always runs.
    const readers = (name: string) => tracked.filter((file) => /^(scripts|src|sidecar|site|bakeoff|src-tauri|src-mobile)\/.*\.(tsx?|rs|py|sh|json)$/.test(file) && !file.startsWith('scripts/ci/push-gate') && readFileSync(join(root, file), 'utf8').includes(name))
    expect(readers('flow-models.txt')).toEqual(['scripts/ci/flow-models.ts'])
    expect(readers('privacy-claims.sha256')).toEqual(['scripts/ci/privacy-claims.test.ts'])
    expect(plan(['docs/releasing.md']).skipped).toEqual([{ file: 'docs/releasing.md', why: noHeavyTests[0]!.why }])
  })
})

// A suite that reads a file in another folder must run when that file changes. This follows every quoted relative path
// in the suite's files, and in the files those name, so a new import across folders fails here until the table has it.
test('a suite runs for each file its code reaches, in any folder', () => {
  const files = new Set(tracked)
  const folders = new Set(tracked.flatMap((file) => file.split('/').slice(0, -1).map((_, i, parts) => parts.slice(0, i + 1).join('/'))))
  const named = (file: string) => {
    const text = readFileSync(join(root, file), 'utf8')
    // Rust also joins paths to the crate's own folder.
    const from = [dirname(file), ...(file.endsWith('.rs') ? [file.split('/')[0]!] : [])]
    // A path in one string, or joined from parts: join(import.meta.dir, '..', '..', 'src', 'api.ts').
    const whole = [...text.matchAll(/["'`](\.\.?\/[^"'`\n?]*)/g)].map(([, path]) => path!)
    const joined = [...text.matchAll(/["']\.\.["'](?:,\s*["'][^"'\n]+["'])+/g)].map(([parts]) => parts.replace(/["'\s]/g, '').replaceAll(',', '/'))
    return [...whole, ...joined].flatMap((path) =>
      from.flatMap((folder) => {
        const target = normalize(join(folder, path)).replace(/\/$/, '')
        const found = ['', '.ts', '.tsx', '.d.ts', '/index.ts', '/index.tsx'].map((end) => target + end).find((name) => files.has(name))
        if (found !== undefined) return [found]
        // Another folder, such as the app's assets for the site. The file's own folder, or one above it, says nothing.
        return folders.has(target) && !`${file}/`.startsWith(`${target}/`) ? tracked.filter((name) => name.startsWith(`${target}/`)) : []
      }))
  }
  const reached = (start: string[]) => {
    const seen = new Set(start)
    for (const file of seen) if (/\.(tsx?|rs|py|json|css|html)$/.test(file)) for (const next of named(file)) seen.add(next)
    return [...seen]
  }
  const suites: [string, RegExp][] = [
    ['bun run test', /^src\//],
    [command('cd sidecar && bun install --frozen-lockfile && bunx'), /^sidecar\//],
    [command('m3d_test.py'), /^sidecar\/test\/m3d_test\.py$/],
    [command('bakeoff && bun install --frozen-lockfile && bunx'), /^bakeoff\/(src|test|scripts)\//],
    // The slicer smoke starts the scorer in bakeoff/py by a path it joins from parts.
    [command('slicer-smoke.ts'), /^bakeoff\/(scripts\/slicer-smoke\.ts$|py\/(bakeoff_score\/|pyproject))/],
    [command('bakeoff/py'), /^bakeoff\/py\//],
    ['cd src-tauri && cargo test --lib --locked', /^src-tauri\//],
    ['bun run build', /^(src\/(?!.*\.test\.)|index\.html)/],
    ['bun run build:mobile', /^src\/mobile\/(?!.*\.test\.)/],
    [command('test:mobile-layout'), /^src\/mobile\/(?!.*\.test\.)/],
    [command('cd src-mobile'), /^src-mobile\//],
    [command('site && bunx playwright test'), /^site\//],
  ]
  const missing = suites.flatMap(([run, own]) => {
    const start = tracked.filter((file) => own.test(file))
    expect({ run, files: start.length > 0, inGate: all.includes(run) }).toEqual({ run, files: true, inGate: true })
    return reached(start).filter((file) => !runs(file).includes(run)).map((file) => `${file} must run: ${run}`)
  })
  expect(missing).toEqual([])
})

test('changing the phone sender, its transport or storage runs the real sidecar test', () => {
  const sidecar = command('cd sidecar && bun install --frozen-lockfile && bunx')
  for (const file of ['src/mobile/outbox.ts', 'src/mobile/remote.ts', 'src/storage.ts']) {
    expect(runs(file)).toContain(sidecar)
  }
})

test('a change runs the commands of each part it touches, in the gate order', () => {
  const chosen = runs('site/index.html', 'sidecar/test/m3d_test.py', 'docs/releasing.md')
  expect(chosen).toEqual(all.filter((run) => light.includes(run) || run.startsWith('cd sidecar') || run.includes('m3d_test.py') || run.startsWith('cd site') || run.includes('/opt/google/chrome')))
  // Only the phone's window skips the desktop app, so a new folder beside it does not.
  for (const file of tracked.filter((name) => name.startsWith('src/') && !name.startsWith('src/mobile/'))) {
    expect({ file, runs: runs(file) }).toMatchObject({ runs: expect.arrayContaining(['cd src-tauri && cargo test --lib --locked']) })
  }
  // The sidecar is bundled into the desktop app, and the mobile crate embeds the mobile window build.
  expect(runs('sidecar/src/main.ts')).toContain('cd src-tauri && cargo test --lib --locked')
  expect(runs('src/mobile/paired.ts')).toContain('cd src-mobile && cargo test --lib --locked')
})

describe('the output', () => {
  const commands: Command[] = [
    { run: 'true', paths: 'every change' },
    { run: 'exit 7', paths: ['a/**'] },
    { run: 'echo never', paths: ['a/**', 'b/**'] },
  ]
  /** The lines `execute` prints, and the exit code it returns. */
  const executed = async (changed: string[] | undefined, table: Command[]) => {
    const lines: string[] = []
    const log = console.log
    console.log = (line: string) => void lines.push(line)
    try {
      return { exit: await execute(plan(changed, table)), lines }
    } finally {
      console.log = log
    }
  }

  test('names what ran, the file that chose it, and what was left out and why', () => {
    expect(explain(plan(['b/x', 'b/y', 'docs/z.md'], commands))).toEqual([
      'SCOPED run, 2 of 3 commands',
      '  runs: true\n    for every change',
      '  runs: echo never\n    for b/x and 1 more',
      `  needs no heavy command: docs/z.md\n    ${noHeavyTests[0]!.why}`,
      '  left to CI, no changed file is on its paths: exit 7',
    ])
  })

  test('a failing command stops the gate with its exit code', async () => {
    const { exit, lines } = await executed(['a/x'], commands)
    expect(exit).toBe(7)
    expect(lines.at(-1)).toBe('push-gate: RED. SCOPED run, 3 of 3 commands, stopped at: exit 7')
    expect(lines.join('\n')).not.toContain('running echo never')
  })

  test('a green scoped run never reads as a full one', async () => {
    const scoped = await executed(['b/x'], commands)
    expect(scoped.exit).toBe(0)
    expect(scoped.lines.at(-1)).toBe('push-gate: green. SCOPED run, 2 of 3 commands. CI still has to run the other 1: exit 7')
    expect(scoped.lines.join('\n')).not.toContain('FULL')
    const full = await executed(undefined, commands.filter(({ run }) => run !== 'exit 7'))
    expect(full.lines.at(-1)).toBe('push-gate: green. FULL run, all 2 commands.')
  })
})
