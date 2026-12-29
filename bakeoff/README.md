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

- **Observer.** `headless.ts` runs tool calls in order for both engines so each mesh change has one writer. It hashes every mesh file when a call starts and ends. It also copies each committed transcript entry into `observe.jsonl`. The desktop app allows parallel calls, so its run times can differ.
- **Host log.** The harness records every slice it answered, with each input's and the output's sha256 at slice time, in `host.jsonl`. Gate item 5 reads it.
- **Login.** The machine's own Anthropic login comes from `ANTHROPIC_AUTH_TOKEN` and `ANTHROPIC_BASE_URL`. It is set with the app's `auth.setKey` in each run's fresh app data. Its keychain lives in the harness's memory only.

## Commands

The slicer binary needs `scripts/build-sidecar.sh` once, then this build:

```bash
(cd src-tauri && cargo build --release --locked --features bakeoff --bin bakeoff-slice)
```

A batch needs Bambu Studio 02.08.02.61, the build the frozen rules name. `scripts/ci/install-bambu-linux.sh` installs a newer one, and Bambu Lab withdrew the 02.08.02.61 download, so set `BAMBU_STUDIO_CLI` to a copy you already have.

```bash
bun bakeoff/src/batch.ts --batch phase0-rerun --engine manifold --records ~/scratch/phase0-rerun-records   # a fresh batch, resumes where it stopped
bun bakeoff/src/batch.ts --batch phase2 --engine both --records ~/scratch/phase2-records   # Phase 2: both engines' slots in one seeded order
bun bakeoff/src/batch.ts --batch phase2 --engine both --records ~/scratch/phase2-records --limit 0   # the preflight alone, no login, no run
bun bakeoff/src/render.ts --records ~/scratch/phase0-rerun-records                     # Blender 5.2.3, shared renderer
bun bakeoff/src/scorecard.ts --records bakeoff/baseline                               # the checked-in baseline, from its records alone
bun bakeoff/src/judge.ts packets --records <phase2 records> --out <packets>            # Phase 2: blind packets
bun bakeoff/src/judge.ts import --records <phase2 records> --key <packets>/key.json --scores <scores folder>   # each score file names key.sha256
```

`--engine both` shuffles the slots into one list and runs at most three at once. Both engines follow the same rerun rules. Blender 5.2.3 at `~/.local/bin/blender` (or `BAKEOFF_BLENDER`) must match the `blender` on PATH. The preflight checks the pinned rust-blender-mcp in `~/.cache/materialize-3d/blender-mcp` (or `BAKEOFF_BLENDER_MCP`). It starts Blender and makes a scene call through the app's bridge. Each Blender record carries both version numbers.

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
