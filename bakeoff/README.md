# Bake-off harness

This harness runs the app's real agent loop with no person in it, scores each run against frozen rules, and rebuilds one scorecard from the records. It compares the manifold3d engine with the Blender engine. `rules.md` and `prompts.json` are frozen copies from the cycle folder. Their sha256 values are checked in `test/frozen.test.ts`.

## How a run works

```
bakeoff/src/batch.ts ── spawns ──> sidecar/src/headless.ts   (the app's own runSidecar, tools observed)
        │   acts as Rust on the line-JSON pipe:
        │     window calls   drafts.set, chat.send (pair: Opus 5.5, no helper), chat.stop
        │     its answers    keychain (in memory), busy (at once), slice ──> src-tauri bakeoff-slice
        │                                                                   (studio::slice::slice_in)
        └── then scores ──> bakeoff/py (pinned manifold3d, numpy): closed solid, placement, probes
                       ──> bakeoff-slice again: the scorer's own printable check
```

- **Observer.** `headless.ts` wraps each tool. It writes the sha256 of every mesh file when each call starts and when it ends, which is how the engine boundary is checked. It also copies every committed transcript entry into `observe.jsonl`.
- **Host log.** The harness records every slice it answered, with each input's and the output's sha256 at slice time, in `host.jsonl`. Gate item 5 reads it.
- **Login.** The machine's own Anthropic login comes from `ANTHROPIC_AUTH_TOKEN` and `ANTHROPIC_BASE_URL`. It is set with the app's `auth.setKey` in each run's fresh app data. Its keychain lives in the harness's memory only.

## Commands

The slicer binary needs `scripts/build-sidecar.sh` once, then this build:

```bash
(cd src-tauri && cargo build --release --locked --features bakeoff --bin bakeoff-slice)
```

Bambu Studio 02.08.02.61 comes from `scripts/ci/install-bambu-linux.sh`, with `RUNNER_TOOL_CACHE=~/scratch/20261207-blender-bakeoff/tools` and `GITHUB_ENV` pointing at `tools/bambu.env`. Alternatively, set `BAMBU_STUDIO_CLI`.

```bash
bun bakeoff/src/batch.ts --batch phase0-rerun --engine manifold --records ~/scratch/phase0-rerun-records   # a fresh batch, resumes where it stopped
bun bakeoff/src/batch.ts --batch phase2 --engine both --records ~/scratch/phase2-records   # Phase 2: both engines' slots in one seeded order
bun bakeoff/src/batch.ts --batch phase2 --engine both --records ~/scratch/phase2-records --limit 0   # the preflight alone, no login, no run
bun bakeoff/src/render.ts --records ~/scratch/phase0-rerun-records                     # Blender 5.2.3, shared renderer
bun bakeoff/src/scorecard.ts --records bakeoff/baseline                               # the checked-in baseline, from its records alone
bun bakeoff/src/judge.ts packets --records <phase2 records> --out <packets>            # Phase 2: blind packets
bun bakeoff/src/judge.ts import --records <phase2 records> --key <packets>/key.json --scores <scores folder>   # each score file names key.sha256
```

`--engine both` shuffles both engines' slots into one list (rules section 11), and they share the 3 running slots and the reruns. A Blender run uses Blender 5.2.3 at `~/.local/bin/blender` (or `BAKEOFF_BLENDER`), which must also be the `blender` on PATH, as the sidecar starts that one. The pinned rust-blender-mcp is installed and checked in `~/.cache/materialize-3d/blender-mcp` (or `BAKEOFF_BLENDER_MCP`). The preflight starts Blender once with the pinned bridge, and the app's sidecar must report nothing the Blender engine lacks. Each Blender record carries the Blender and rust-blender-mcp versions.

A batch runs on one app commit. The records in `bakeoff/baseline` are the phase0 batch on 100e0ce, so a new run takes a new batch name and records folder, and a batch refuses records or slot folders from another commit.

Each run's project folder, exported STL files, transcript, logs, scorer slice, and renders stay in `~/scratch/20261207-blender-bakeoff/<batch>/<engine>/<prompt>/<run>/attempt-<n>/`, outside the repo. A record stores each STL's sha256.

## Checks

```bash
(cd bakeoff && bun test && bunx tsc --noEmit)
(cd bakeoff/py && uv run --frozen pytest -q tests)
```

- `test/verdict.test.ts` uses fast-check. It covers the seeded order, the blind ids, the score formula, the bootstrap giving the same interval twice, the verdict table, the overall verdict, and the print-check pick.
- `test/boundary.test.ts` covers the engine boundary.
- `py/tests/test_probes.py` uses Hypothesis. It builds meshes of known size (boxes, bored cylinders, rings of holes, threads of either hand) and checks each probe, the placement rule, and the closed-solid check against them.
