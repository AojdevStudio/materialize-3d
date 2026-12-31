// The push gate, the one command in .review-gate. It runs the commands below whose paths a change touches, and
// CI runs the unproved checks on the pull request and all of them nightly on main. A red main opens an issue.
//
// A changed path that no command lists runs everything, and so does a shared file, a base that Git cannot read, or a
// change with no files. Only `noHeavyTests` lets a path skip the heavy commands, each entry with its reason.
//   bun scripts/ci/push-gate.ts [--plan]     (--plan prints the choice and runs nothing)
//
// Provision the CI toolchains, platform libraries, and Google Chrome first. Export BAMBU_STUDIO_CLI for the validated
// build. CI provisions it with scripts/ci/install-bambu-{linux,macos}.sh.
import { rm } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { $ } from 'bun'
import { changedFiles } from './changed-files'

export type Command = {
  run: string
  /** A Linux check CI can credit by name. Fresh installs, builds and Mac checks never qualify. */
  proof?: string
  /** A change to one of these runs the command. */
  paths: readonly string[] | 'every change'
  /** Commands whose output this one uses. They run first, whatever changed, since a fresh worktree has nothing built. */
  needs?: readonly Command[]
  /** How ci.yml spells the command, when it differs. */
  ci?: string
}

// The window's code, and the sidecar files it imports or its tests read.
const window = [
  'src/**',
  'index.html',
  // The mark in the title bar and setup.
  'src-tauri/icons/128x128.png',
  'sidecar/src/{fileKinds,folder,legacy,offered,protocol}.ts',
  'sidecar/src/{templates/**,*.md}',
]
// The crate's tests also read window and sidecar sources, to hold both ends of a call to one contract.
const desktopCrate = ['src-tauri/**', 'LICENSE', 'THIRD_PARTY_NOTICES.md']
const desktopApp = [
  ...desktopCrate,
  // The window without src/mobile, which only the phone's app bundles.
  'src/*',
  'src/{analytics,assets,lib,studio,styles,tests,update}/**',
  'index.html',
  'sidecar/{src/**,test/fixtures/contract.json}',
]
// The slicer smoke runs the bake-off's harness and scorer, and the harness reads the sidecar's Blender pins.
const slicer = [...desktopCrate, 'bakeoff/**', 'sidecar/src/blender/pins.ts']
const site = ['site/**', 'src/assets/**']

const windowBuild: Command = { run: 'bun run build', paths: [...window, ...desktopApp] }
const sidecarBuild: Command = { run: 'scripts/build-sidecar.sh', paths: desktopApp }
const mobileBuild: Command = { run: 'bun run build:mobile', paths: [...window, 'src-mobile/**'] }
// tauri-build refuses to build the app crate, tests included, until the frontend build and the bundled sidecar exist.
const crateBuilds = [windowBuild, sidecarBuild]
const bambuStudio: Command = {
  run: 'test -x "${BAMBU_STUDIO_CLI:?Export BAMBU_STUDIO_CLI for the validated Bambu Studio build.}"',
  paths: slicer,
  ci: 'scripts/ci/install-bambu-linux.sh',
}
const siteInstall: Command = { run: 'cd site && bun install --frozen-lockfile', paths: site }
const chrome: Command = {
  run: `case "$(uname -s)" in Darwin) '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' --version ;; Linux) /opt/google/chrome/chrome --version ;; *) echo 'Google Chrome check requires Linux or macOS' >&2 && exit 1 ;; esac`,
  paths: site,
  ci: '/opt/google/chrome/chrome --version',
}

/** Every gate command, in the order they run. */
export const gate: readonly Command[] = [
  // These take a few seconds together and read files all over the repo, docs included.
  { run: 'bun install --frozen-lockfile', paths: 'every change' },
  // The bake-off compiles sidecar sources, and the slicer smoke runs the bake-off's, so both installs always run.
  { run: 'cd sidecar && bun install --frozen-lockfile', paths: 'every change' },
  { run: 'cd bakeoff && bun install --frozen-lockfile', paths: 'every change' },
  { proof: 'facts', run: 'bun scripts/release/release-facts.ts && bun test scripts/release', paths: 'every change' },
  { proof: 'ci', run: 'bun test scripts/ci', paths: 'every change' },
  { proof: 'paths', run: 'bun .agents/skills/formal-verify-materialize-3d/scripts/check-paths.ts', paths: 'every change' },
  { proof: 'hash', run: 'bun .agents/skills/formal-verify-materialize-3d/scripts/check-hashes.ts', paths: 'every change' },

  { proof: 'types', run: 'bunx tsc --noEmit', paths: window },
  // A window test reads the mobile crate's source, and another holds the policy in the phone app to the privacy page.
  { proof: 'web', run: 'bun run test', paths: [...window, 'src-mobile/**', 'site/src/**'] },
  { proof: 'sidecar', run: 'cd sidecar && bun install --frozen-lockfile && bunx tsc --noEmit && bun test', paths: ['sidecar/**', 'src/studio/extensions.json', 'src/assets/fonts/**', 'src/mobile/{outbox,remote}.ts', 'src/storage.ts'] },
  {
    proof: 'py', run: 'uv run --python 3.8 --with pytest --with manifold3d --with numpy --with pillow pytest sidecar/test/m3d_test.py',
    paths: ['sidecar/src/templates/**', 'sidecar/test/m3d_test.py'],
  },
  { proof: 'bake', run: 'cd bakeoff && bun install --frozen-lockfile && bunx tsc --noEmit && bun test', paths: ['bakeoff/**', 'sidecar/src/**'] },
  { proof: 'score', run: 'cd bakeoff/py && uv run --frozen pytest -q tests', paths: ['bakeoff/{py/**,.gitignore}'] },
  windowBuild,
  { proof: 'scan', run: 'bun scripts/release/check-no-e2e-harness.ts', paths: [...window, ...desktopApp], needs: [windowBuild] },

  sidecarBuild,
  { proof: 'rust', run: 'cd src-tauri && cargo test --lib --locked', paths: desktopApp, needs: crateBuilds },
  bambuStudio,
  { proof: 'slice', run: 'cd src-tauri && cargo test --lib --locked studio::slice -- --ignored --nocapture', paths: desktopCrate, needs: [...crateBuilds, bambuStudio] },
  {
    proof: 'smoke', run: 'cargo build --locked --manifest-path src-tauri/Cargo.toml --features bakeoff --bin bakeoff-slice && BAKEOFF_SLICER="${CARGO_TARGET_DIR:-src-tauri/target}/debug/bakeoff-slice" bun bakeoff/scripts/slicer-smoke.ts',
    paths: slicer,
    needs: [...crateBuilds, bambuStudio],
  },

  // The mobile crate embeds the mobile window build.
  mobileBuild,
  { proof: 'layout', run: 'bun run test:mobile-layout', paths: [...window, 'src-mobile/tauri.conf.json'] },
  { proof: 'phone', run: 'cd src-mobile && cargo test --lib --locked', paths: [...window, 'src-mobile/**', 'src-tauri/icons/**'], needs: [mobileBuild] },

  // The macOS desktop build gate. On Linux, CI's Mac job covers these commands.
  {
    run: `case "$(uname -s)" in Darwin) bun tauri build --bundles app ;; *) echo 'macOS desktop app build runs in macOS CI' ;; esac`,
    paths: desktopApp,
    ci: 'bun tauri build --bundles app',
  },
  {
    run: `case "$(uname -s)" in Darwin) product="$(bun -p "require('./src-tauri/tauri.conf.json').productName")" && bun scripts/release/check-no-e2e-harness.ts "\${CARGO_TARGET_DIR:-src-tauri/target}/release/bundle/macos/$product.app" ;; *) echo 'macOS release harness check runs in macOS CI' ;; esac`,
    paths: desktopApp,
    ci: `product="$(bun -p "require('./src-tauri/tauri.conf.json').productName")" && bun scripts/release/check-no-e2e-harness.ts "\${CARGO_TARGET_DIR:-src-tauri/target}/release/bundle/macos/$product.app"`,
  },

  // The landing site shows the app's own assets. Playwright uses the installed Google Chrome on either platform.
  siteInstall,
  chrome,
  { proof: 'site', run: 'cd site && bunx playwright test', paths: site, needs: [siteInstall, chrome] },
]

/** Files that every command depends on, or that decide what runs. */
export const shared: readonly string[] = [
  '.review-gate',
  '.github/{actions,workflows}/**',
  'scripts/{*,ci/*.{ts,sh},mobile/**,release/**}',
  '.gitignore',
  '**/{package.json,bun.lock,uv.lock,Cargo.lock,tsconfig.json,tsconfig.*.json}',
  '{vite,vitest,playwright}*.config.ts',
]

/** The only paths that may skip the heavy commands. A command's own paths and `shared` win over it. Keep it short. */
export const noHeavyTests: readonly { paths: readonly string[]; why: string }[] = [
  {
    paths: ['docs/**', '{AGENTS,CHANGELOG,GLOSSARY,README}.md'],
    why: 'text for people, and the checks that read it run on every change',
  },
  {
    paths: ['.agents/**', '.claude/**'],
    why: 'agent skills, whose path and hash checks run on every change and whose models CI checks on every pull request',
  },
  {
    paths: ['.github/flow-models.txt'],
    why: 'the list of TLA+ models, which only the Flow models job reads, on every pull request',
  },
  {
    paths: ['scripts/ci/privacy-claims.sha256'],
    why: 'recorded hashes, which only privacy-claims.test.ts reads, on every change',
  },
]

const matches = (paths: readonly string[], file: string) => paths.some((path) => new Bun.Glob(path).match(file))

export type Plan = {
  /** Why every command runs, or undefined for a scoped run. */
  full?: string
  runs: { run: string; because: string }[]
  left: string[]
  skipped: { file: string; why: string }[]
}

/** What a change runs. `changed` is undefined when Git could not say, and then everything runs. */
export function plan(changed: readonly string[] | undefined, commands: readonly Command[] = gate): Plan {
  const files = [...new Set(changed)]
  const claimed = (file: string) => commands.some(({ paths }) => paths !== 'every change' && matches(paths, file))
  const skipped: Plan['skipped'] = []
  const full = (() => {
    if (changed === undefined) return 'Git could not compare this commit with main'
    if (files.length === 0) return 'the comparison with main lists no changed file'
    const sharedFile = files.find((file) => matches(shared, file))
    if (sharedFile !== undefined) return `${sharedFile} is shared by every command`
    for (const file of files) {
      if (claimed(file)) continue
      const why = noHeavyTests.find(({ paths }) => matches(paths, file))?.why
      if (why === undefined) return `no command in scripts/ci/push-gate.ts lists ${file}`
      skipped.push({ file, why })
    }
  })()
  if (full !== undefined) return { full, runs: commands.map(({ run }) => ({ run, because: full })), left: [], skipped: [] }

  const chosen = new Map<Command, string>()
  const choose = (command: Command, because: string) => {
    if (chosen.has(command)) return
    chosen.set(command, because)
    for (const need of command.needs ?? []) choose(need, `${because}, which needs it for: ${command.run}`)
  }
  for (const command of commands) {
    if (command.paths === 'every change') choose(command, 'every change')
    else {
      const [first, ...more] = files.filter((file) => matches(command.paths as string[], file))
      if (first !== undefined) choose(command, first + (more.length > 0 ? ` and ${more.length} more` : ''))
    }
  }
  const runs = commands.filter((command) => chosen.has(command)).map((command) => ({ run: command.run, because: chosen.get(command)! }))
  const left = commands.filter((command) => !chosen.has(command)).map(({ run }) => run)
  return { runs, left, skipped }
}

/** SCOPED or FULL, first and last, so no reader takes one for the other. */
const title = ({ full, runs, left }: Plan) =>
  full === undefined ? `SCOPED run, ${runs.length} of ${runs.length + left.length} commands` : `FULL run, all ${runs.length} commands`

export const explain = (chosen: Plan): string[] => [
  `${title(chosen)}${chosen.full === undefined ? '' : `: ${chosen.full}`}`,
  ...chosen.runs.map(({ run, because }) => `  runs: ${run}\n    for ${because}`),
  ...chosen.skipped.map(({ file, why }) => `  needs no heavy command: ${file}\n    ${why}`),
  ...chosen.left.map((run) => `  left to CI, no changed file is on its paths: ${run}`),
]

/** Runs the chosen commands in order and stops at the first that fails. Returns its exit code, or 0. */
export async function execute(chosen: Plan): Promise<number> {
  for (const { run } of chosen.runs) {
    console.log(`push-gate: running ${run}`)
    const started = performance.now()
    const exit = await Bun.spawn(['sh', '-c', run], { stdio: ['ignore', 'inherit', 'inherit'] }).exited
    console.log(`push-gate: exit ${exit} after ${((performance.now() - started) / 1000).toFixed(1)} s: ${run}`)
    if (exit !== 0) {
      console.log(`push-gate: RED. ${title(chosen)}, stopped at: ${run}`)
      return exit
    }
  }
  const rest = chosen.left.length === 0 ? '' : ` CI still has to run the other ${chosen.left.length}: ${chosen.left.join(' | ')}`
  console.log(`push-gate: green. ${title(chosen)}.${rest}`)
  return 0
}

/** The files changed since the branch left main, committed or not, or undefined when Git cannot say. */
const changedSinceMain = async () => {
  try {
    const base = (await $`git merge-base origin/main HEAD`.quiet().text()).trim()
    // Two comparisons, since the push still has a commit that the working tree undoes.
    return [...(await changedFiles(base, 'HEAD')), ...(await changedFiles('HEAD'))]
  } catch {
    return undefined
  }
}

export const proofFile = async () => (await $`git rev-parse --git-path m3d-gate.json`.quiet().text()).trim()
export const revision = async () => (await $`git rev-parse HEAD`.quiet().text()).trim()
const clean = async () => !(await $`git status --porcelain --untracked-files=normal`.quiet().text())

if (import.meta.main) {
  const { values } = parseArgs({ options: { plan: { type: 'boolean' } } })
  const head = values.plan ? undefined : await revision()
  const chosen = plan(await changedSinceMain())
  for (const line of explain(chosen)) console.log(`push-gate: ${line}`)
  if (head) {
    // The shared receipt records only the outer command. Save which commands actually passed,
    // never infer them afterwards from a possibly different origin/main.
    const path = await proofFile()
    await rm(path, { force: true })
    const startedClean = await clean()
    const exit = await execute(chosen)
    if (exit !== 0) process.exit(exit)
    if (startedClean && await clean() && head === await revision()) {
      await Bun.write(path, JSON.stringify({ head, platform: process.platform, commands: chosen.runs.map(({ run }) => run) }))
    } else console.warn('No publishable proof: the checkout was dirty or changed during checks.')
  }
}
