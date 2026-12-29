# Materialize 3D check overlap before the split

Inventory at `ace46ad5`, 2026-12-29. Times are elapsed seconds. A dash means that environment did not execute the command. Local times come from the full, green dev-substrate gate log at `d8a9decf`. This is a historical sample. The current receipt records just the outer command, `bun scripts/ci/push-gate.ts`. GitHub step durations have whole-second precision. A zero is shown as <1. Group times apply to the whole step and must only be counted once.

[CI 1](https://github.com/AojdevStudio/materialize-3d/actions/runs/52168206791), [CI 2](https://github.com/AojdevStudio/materialize-3d/actions/runs/52164037842), [CI 3](https://github.com/AojdevStudio/materialize-3d/actions/runs/52154367987) took 343–374 s on Linux, 514–584 s on mobile, 593–774 s on Mac when selected and 31–33 s on site. The mobile layouts consumed 421–491 s. A separate [CPU load run](https://github.com/AojdevStudio/materialize-3d/actions/runs/52168206762) took 740 s for web and 445 s for sidecar. Ordinary unit tests do not prove behavior under load.

## Push gate and matching workflow commands

The shared action includes Node, Bun, Rust, Cargo cache, root install, typecheck, frontend and sidecar suites. GitHub reports a single step of 148–159 s on Linux and 97–101 s on Mac. The load install pair covers the root and sidecar. The local Darwin cases only print a message on Linux. Their CI counterparts run the actual build and bundle scan. The Chrome check uses the platform's installed Chrome.

| Gate command | Where | Local s | CI job and seconds |
|---|---|---:|---|
| `bun install --frozen-lockfile` | Both | 0.2 | shared, mobile 1–3, Kani 1, load pair 1 |
| `cd sidecar && bun install --frozen-lockfile` | Both | 0.1 | shared, load pair 1 |
| `cd bakeoff && bun install --frozen-lockfile` | Both | <0.1 | bake-off group 2–3 |
| `bun scripts/release/release-facts.ts && bun test scripts/release` | Both | 2.1 | Linux 1 |
| `bun test scripts/ci` | Both | 6.6 | Linux 4–5 |
| `bun .agents/skills/formal-verify-materialize-3d/scripts/check-paths.ts` | Both | <0.1 | Linux <1 |
| `bun .agents/skills/formal-verify-materialize-3d/scripts/check-hashes.ts` | Both | <0.1 | Linux and formal <1 |
| `bunx tsc --noEmit` | Both | 8.7 | shared |
| `bun run test` | Both | 35.4 | shared |
| `cd sidecar && bun install --frozen-lockfile && bunx tsc --noEmit && bun test` | Both | 277.6 | shared |
| `uv run --python 3.8 --with pytest --with manifold3d --with numpy --with pillow pytest sidecar/test/m3d_test.py` | Both | 20.2 | Linux 6–7 |
| `cd bakeoff && bun install --frozen-lockfile && bunx tsc --noEmit && bun test` | Both | 12.3 | Linux 2–3 |
| `cd bakeoff/py && uv run --frozen pytest -q tests` | Both | 181.4 | Linux 62–74 |
| `bun run build` | Both | 33.5 | Linux 6–8, Kani 10 |
| `bun scripts/release/check-no-e2e-harness.ts` | Both | 0.2 | Linux <1 |
| `scripts/build-sidecar.sh` | Both | 9.5 | Linux 2, Mac 1–2, Kani 3 |
| `cd src-tauri && cargo test --lib --locked` | Both | 238.3 | Linux 10, Mac 43–50 |
| `test -x "${BAMBU_STUDIO_CLI:?Export BAMBU_STUDIO_CLI for the validated Bambu Studio build.}"` | Local | <0.1 | — |
| `cd src-tauri && cargo test --lib --locked studio::slice -- --ignored --nocapture` | Both | 28.3 | Linux 9–10, Mac 16 |
| `cargo build --locked --manifest-path src-tauri/Cargo.toml --features bakeoff --bin bakeoff-slice && BAKEOFF_SLICER="${CARGO_TARGET_DIR:-src-tauri/target}/debug/bakeoff-slice" bun bakeoff/scripts/slicer-smoke.ts` | Both | 68.8 | Linux 8–9 |
| `bun run build:mobile` | Both | 16.8 | mobile 9–12 |
| `bun run test:mobile-layout` | Both | 370.6 | mobile 421–491 |
| `cd src-mobile && cargo test --lib --locked` | Both | 157.1 | mobile 4–5 |
| `case "$(uname -s)" in Darwin) bun tauri build --bundles app ;; *) echo 'macOS desktop app build runs in macOS CI' ;; esac` | CI (also local on Mac) | — | Mac 425–602 |
| `case "$(uname -s)" in Darwin) product="$(bun -p "require('./src-tauri/tauri.conf.json').productName")" && bun scripts/release/check-no-e2e-harness.ts "${CARGO_TARGET_DIR:-src-tauri/target}/release/bundle/macos/$product.app" ;; *) echo 'macOS release harness check runs in macOS CI' ;; esac` | CI (also local on Mac) | — | Mac <1 |
| `cd site && bun install --frozen-lockfile` | Both | 0.4 | site <1–1 |
| `case "$(uname -s)" in Darwin) '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' --version ;; Linux) /opt/google/chrome/chrome --version ;; *) echo 'Google Chrome check requires Linux or macOS' >&2 && exit 1 ;; esac` | Both | <0.1 | site <1–1, mobile 1–2 |
| `cd site && bunx playwright test` | Both | 171.0 | site 18–20 |

## Additional CI commands and setup

| Workflow | Command or action | CI seconds |
|---|---|---:|
| CI | `actions/checkout` | 1–5 |
| CI | `scripts/ci/install-tauri-libs.sh` | Linux 23–28, mobile 21–37 |
| CI | `actions/setup-node`, Node 24 | mobile 1, also shared |
| CI | `./.github/actions/setup-bun` runs `oven-sh/setup-bun` 1.4.4 | 1–4, also shared |
| CI | `dtolnay/rust-toolchain@stable` | mobile 9–10, also shared |
| CI | `Swatinem/rust-cache` | mobile 15–22, also shared |
| CI | `pipx install uv==0.13.7` and add local bin to PATH | 2 |
| CI | `scripts/ci/install-bambu-linux.sh` / `scripts/ci/install-bambu-macos.sh` | 2–4 / <1 |
| CI | `actions/cache/restore` for Blender and bridge | 4–6 |
| CI | `BLENDER_DOWNLOADS="$HOME/.cache/m3d-ci/blender" scripts/ci/install-blender-linux.sh` | 9–10 |
| CI | in sidecar, with BAKEOFF_SLICER set, `bun test test/blender-engine.test.ts test/engine.test.ts test/workflow-blender-smoke.test.ts` | 34–37 |
| CI | `actions/cache/save` for Blender | main only, no PR time |
| CI | `bun run test:studio-usage` | 15–17 |
| CI | `bun scripts/ci/mac-build-paths.ts` | <1–1 (7–11 job) |
| [Flow models](https://github.com/AojdevStudio/materialize-3d/actions/runs/52168206756) | checkout, setup-bun, `bun scripts/ci/flow-models.ts` | 1, 3, 13 (22 job) |
| [Formal verification](https://github.com/AojdevStudio/materialize-3d/actions/runs/52101854382) | checkout, setup-bun, `bun "$SCRIPTS/check-hashes.ts"`, setup-java 21 | 1, 1, <1, <1 |
| Formal verification | source tlc.env, check SHA256, download TLC on miss with curl, verify and install jar | <1 combined |
| Formal verification | `"$SCRIPTS/check.sh"`, then `"$SCRIPTS/check.sh" --mutants` | 55, 21 (82 job) |
| [Kani](https://github.com/AojdevStudio/materialize-3d/actions/runs/50321120836) | checkout, install-tauri-libs.sh, setup-bun, Rust stable | 1, 20, 2, 8 |
| Kani | `cargo install --locked kani-verifier --version "$KANI_VERSION"` and `cargo kani setup` | 14 combined |
| Kani | root install, frontend and sidecar builds above, then `cd src-tauri && cargo kani --lib` | 1, 10, 3, 202 (267 job) |
| Load | checkout, setup-node, setup-bun, frozen root and sidecar installs | 1, <1–1, 2, 1 |
| Load | `scripts/ci/load-repro.sh 10 web` (Vitest and margin check) | 732 |
| Load | `scripts/ci/load-repro.sh 10 sidecar` (Bun tests and margin check) | 436 |

Kani uses the latest successful PR sample found. Its checkout and Rust action references were pinned to commits in that run. Workflow setup, post steps and queue time are not individual test commands. Job totals include runner overhead but exclude queue time.
