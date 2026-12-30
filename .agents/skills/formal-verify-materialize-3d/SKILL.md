---
name: formal-verify-materialize-3d
description: Model-check, with TLC, what the in-app update's restart can cut off: the sidecar's turns and the slices Rust runs for them. Model-check what a paired phone can start, stop, retry, and mark, across a revoke, a lost answer, a repeat, and a restart. Prove, with Kani, bounded properties of the helpers that read a 3MF's print info: the metadata size cap, the plate time and gram sums, and the filament slot lookup. Use when a change touches the build gate, update_install or install_when_idle, how a turn or a slice takes its pass, the phone service's routes, pairing, how a turn starts, stops, or goes on, `src-tauri/src/studio/print_info.rs`, or when asked to recheck these models or proofs.
---

# Formal verification for Materialize 3D

A TLA+ model describes code where a bad order of events harms a user and tests rarely reach that order. TLC (the TLA+ model checker) tries every order of steps that the model allows.

`models/UpdateRestart.tla`. **Update now** uses a verified download, waits for work, closes the build gate, saves the open chat and drafts, installs, and restarts. The sidecar's chat work and the slices Rust runs for it race against it.

`models/PhoneRequests.tla`. A paired phone starts a design, stops its work, retries it, and marks it printed. A forgotten phone, a lost answer, a repeated or late request, and a sidecar restart race against it.

## Checks

`scripts/check.sh` runs each check and compares the verdict with the one recorded in its `CHECKS` table.

| Check | Property | Harm if it breaks | Recorded |
|---|---|---|---|
| `stall-releases-check` | A stalled archive releases the check slot for the next tick. | Later checks never run. | holds |
| `offline-offer-usable` | A failed manual check leaves the verified update available. | Losing the connection removes the install button. | holds |
| `prefetch-leaves-gate-open` | Downloads and ready offers leave the build gate open. | A background check blocks new designs. | holds |
| `no-picker-cut-off` | An open Attach dialog finishes before installation. | The restart loses the selected file. | holds |
| `no-stale-resume` | A timed-out save cannot restore a project later. | A normal launch opens the wrong chat. | holds |
| `saved-before-install` | The window confirms the save for this attempt before installation. | The restart loses the last edit. | holds |
| `no-build-cut-off` | The restart never kills a slice or the sidecar's chat work, nor cuts its last commit. | A half-made 3MF, or a turn's agent killed mid-job. | holds |
| `gate-held-until-restart` | From the idle check to the restart, the gate is closed and no work runs. | Work starts that the restart then kills. | holds |
| `failed-update-reopens` | A failed update lets work start again. | The app refuses every send until it is quit. | holds |
| `update-wakes` | When work stops starting, a waiting update goes ahead. | **Update now** hangs with no work running. | holds |
| `update-not-starved` | A waiting update goes ahead even while work keeps starting. | **Update now** waits with no limit. | fails (F2) |
| `phone-paired-only` | No phone the computer does not list saves a change, even when it is forgotten mid-request. | A stranger or a lost phone runs the agent. | holds |
| `draft-one-design` | One draft makes at most one design and starts at most one job. | A repeat after a lost answer makes a second design. | holds |
| `yes-means-sent` | A start is answered yes only once its words are in the chat, or the person at the computer took them over. | The phone drops a message that never went out. | holds |
| `late-tap-harmless` | A stop or a retry acts only on the work it names. | A late tap kills newer work. | holds |
| `retry-runs-once` | Failed work runs again at most once, however often the retry is repeated. | A lost answer doubles the work. | holds |
| `saved-stop-ends` | A saved stop is always carried out, also across a restart. | The chat refuses every message. | holds |

## Findings

These are failures of the current code, not of the models. Do not weaken a property or a model to make one pass. When a code change fixes one, change its recorded verdict to `holds` in `CHECKS`, and remove it here.

- **F2.** `BuildGate::close_when_idle` waits for `running == 0` but does not stop new work while it waits. Counterexample: the updater reaches its idle check, a turn enters first, the check sees it and sleeps, the turn ends and wakes the updater, and another turn or a slice enters before the next check. This repeats with no limit. Two passes that overlap in turn hold the update off the same way.

## Run

TLC needs Java 11 or newer and the `tla2tools.jar` of the TLA+ release that `scripts/tlc.env` names. The script never downloads or installs anything. Point it at an existing jar:

```sh
TLA2TOOLS_JAR=/path/to/tla2tools.jar .agents/skills/formal-verify-materialize-3d/scripts/check.sh
TLA2TOOLS_JAR=/path/to/tla2tools.jar .agents/skills/formal-verify-materialize-3d/scripts/check.sh --mutants
```

On a machine where installing is allowed, the jar is the `tla2tools.jar` asset of that release at `https://github.com/tlaplus/tlaplus/releases`. The script refuses any jar whose SHA-256 differs from the one `scripts/tlc.env` names. Without TLC, say plainly that the models were not checked. Do not treat that as a pass.

CI runs both commands in `.github/workflows/formal-verification.yml` on each push to `main`, and each pull request from a branch in this repository, that changes a file listed in `models/sources.sha256` or this skill. Pull requests from forks and from Dependabot skip it, as they skip every self-hosted job. Before TLC, it runs `scripts/check-hashes.ts`, which fails when a listed file differs from its recorded hash. TLC reads only the models, so this is what stops the code from drifting away from them. `.review-gate` runs the same script before a push, on Linux and macOS, so a stale hash fails before CI sees it. Keep the workflow's `paths` list the same as the files in `models/sources.sha256`.

Exit 0 means every verdict matches the recorded one. Exit 1 means at least one differs. Exit 2 means TLC could not run. The whole run takes about a minute and a half. The last line names the folder that holds each check's TLC output, `<check>.out`.

`--mutants` runs each broken variant of the code, named by `Mutant` in `UpdateRestart.tla`. Each one must fail its check. This shows that the passing checks can fail.

The `Flow models` CI job (`scripts/ci/flow-models.ts`) also runs this model, from `.github/flow-models.txt`, with everystate instead of TLC, on each PR its job runs on (forks and Dependabot are skipped, as for every build job). everystate reads each config as it is, so `models/Flow*.cfg` hold what check.sh adds at run time: the `Mutant`, the property, and `CHECK_DEADLOCK FALSE` in place of `-deadlock`. The list has three updater entries. In the first, `FlowHolds.cfg` checks the invariants and must hold, and each `Fails` config sets one mutant and the invariant check.sh pairs it with. The second checks stall recovery with `FlowRetry.cfg` and breaks it with `FlowNoTimeout.cfg`. In the third, `FlowWakes.cfg` checks `UpdateGoesAhead` with the `UpdateRestartBuildsStop` bounds and must hold, and `FlowLateSubscribe.cfg` must break it. A new invariant goes in `FlowHolds.cfg`. A new mutant gets its own config and a `Fails` line under the entry for the property it breaks.

| Mutant | The code change it stands for | Check it fails |
|---|---|---|
| `no-timeout` | The download keeps waiting for bytes that never arrive. | `stall-releases-check` |
| `drop-offer` | Settings forgets a verified update after a failed check. | `offline-offer-usable` |
| `block-prefetch` | A check closes the build gate before the person chooses to install. | `prefetch-leaves-gate-open` |
| `sample-late` | The window starts counting paste failures after the build wait. | `saved-before-install` |
| `ignore-paste` | The window reports success when a pending paste fails during the save. | `saved-before-install` |
| `skip-picker` | The window confirms its save while Attach is open. | `no-picker-cut-off` |
| `stale-save` | A save writes the project to restore after its update timed out. | `no-stale-resume` |
| `skip-save` | The updater installs as soon as the gate closes without waiting for the window. | `saved-before-install` |
| `split-close` | `close_when_idle` reads `running`, then closes the gate in a second send. | `gate-held-until-restart` |
| `late-subscribe` | `borrow_and_update` moves after the idle check, so a build that ends in between is never heard. | `update-wakes` |
| `ungated-slice` | The sidecar's `slice` request no longer takes its own pass with `take_pass`. | `no-build-cut-off` |
| `ungated-turn` | A send no longer asks for the pass (`Busy.during` in `sidecar/src/busy.ts`). | `no-build-cut-off` |
| `early-release` | The sidecar gives its pass back while a task is still live. | `no-build-cut-off` |
| `guard-dropped` | `update_install` binds the `Closed` guard to `_`, which drops it before the restart. | `no-build-cut-off` |
| `guard-leaked` | An error path keeps the `Closed` guard alive. | `failed-update-reopens` |
| `token-once` | A commit trusts the token read when the request arrived. | `phone-paired-only` |
| `made-unrecorded` | The project is made in one commit and recorded for its draft in the next. | `draft-one-design` |
| `message-again` | A send does not look for a message it already committed. | `draft-one-design` |
| `words-twice` | A phone's repeat sends the words of a cut-off start that the person already sent at the computer. | `draft-one-design` |
| `any-turn-counts` | A repeat takes any turn in the design, as another phone's, for its own message. | `yes-means-sent` |
| `stop-unnamed` | A stop ends whatever runs, as when it took only the project. | `late-tap-harmless` |
| `stop-unsaved` | A stop checks the work, then aborts, and saves nothing in between. | `late-tap-harmless` |
| `stop-twice` | A second stop of the same work aborts again. | `late-tap-harmless` |
| `stop-forgotten` | A restart does not carry out a saved stop. | `saved-stop-ends` |
| `retry-unnamed` | A retry runs whatever waits, as when it took only the project. | `late-tap-harmless` |
| `retry-split` | The run starts in one commit and gets its new id in the next. | `retry-runs-once` |

`FlowHolds.cfg` and its siblings belong to `UpdateRestart.tla`. For `PhoneRequests.tla`, `PhoneHolds.cfg` checks the five invariants and `PhoneStopEnds.cfg` checks `SavedStopEnds`, each with its own entry in the list.

## Does my change touch the models?

`models/sources.sha256` holds the hash of each source file the models describe, as it was when someone last confirmed the models against the code. See what changed since then, from the repo root:

```sh
s=.agents/skills/formal-verify-materialize-3d/models/sources.sha256
git diff --stat "$(git log -1 --format=%H -- "$s")" -- $(awk '{print $2}' "$s")
```

Then read each covered function that changed. Also look for new code that reaches the same state: a new caller of `BuildGate::enter_owned`, or a new long task that the restart could cut off.

| Model action | Code |
|---|---|
| `Enter`, `Leave` | `BuildGate::enter_owned` and `Drop for OwnedRunning` in `build_gate.rs`. For a slice, `take_pass` in the `slice` request (`answer` in `sidecar.rs`), held while `slice_requests::slice` runs. For the sidecar's chat work, `take_pass` in `set_busy` (`sidecar.rs`), which `sidecar/src/busy.ts` asks for before a send commits (`Busy.during` in `sidecar/src/chat.ts`) and before work a crash cut off resumes (`busy.watch` in `sidecar/src/app.ts`), and `Drop for OwnedRunning` when it gives the pass back once no task is pending or running, after its last commit. A task that waits, sleeps, or holds a sign-in wait (`Busy.parked`) is not work: it resumes after a restart. `set_busy` refuses a request from a sidecar run that ended. A slice takes a pass of its own, since it can outlive the sidecar run that asked for it. A turn a sign-in lets go waits for the pass while an update installs (`Busy.duringWhenAllowed`). |
| `Top`, `CheckAndClose`, `CheckBusy`, `Wake` | `BuildGate::close_when_idle`. Its `subscribe`, `borrow_and_update`, one `send_if_modified`, and `changed().await`. |
| Quit, CancelQuit, Claim | QuitFlush::hold and begin_update in studio/quit.rs claim the same shutdown slot. A normal quit already saving prevents an install. The updater keeps its claim through restart or drops it on failure. |
| `Reopen` | `Drop for Closed`, on each error return of `install_when_idle`. |
| `Stall`, `ReadTimeout` | A read timeout ends the archive request. Rust drops the lock and `runCheck` clears the pending promise. |
| `Prefetch`, `Downloaded`, `NoOffer`, `Recheck`, `RecheckFails`, `Saved`, `PasteFails`, `SaveFails` | `update_check` verifies the archive before offering it. Attachment selection must finish before the window confirms its save. Any paste that fails from the click through the save stops this attempt. After the gate closes, `save_window` waits for the reply from `useDrafts` or fails on timeout. |
| `Click`, `InstallOk`, `InstallFails`, `Exit` | `update_install` and `install_when_idle` in `updater.rs`, then Tauri's `AppHandle::restart`, which ends in `process::exit(0)`. |
| `ReadToken`, `Forget` | `Mobile.#device` in `mobile.ts`, and `Store.forgetDevice`. `Allowed` is the pairing check inside each commit a phone's request makes. |
| `MakeDesign`, `SendMessage` | `Store.startProject`, then the commit in `Chats.#send`. |
| `SaveStop`, `Abort`, `ClearStop`, `JoinedStop` | `Chats.stop`: the commit that saves the stop, the abort, and the commit that clears it. |
| `Retry` | The commit in `Chats.#continue`. |
| `Mark` | `Chats.markPrinted`. It also stands for the phone's other single commits: a chat draft, a role change, and settling a send. |
| `SendWordsHere` | A send at the computer of the draft a cut-off start left in its project. |
| `Boot`, `FinishStop` | `Chats.prepareStops`, which `app.ts` runs before it serves anything, then `Chats.reconcile`, which carries out each saved stop before any other work goes on. |
| `NextMessage` | A send from the window or from another phone, and a turn a sign-in lets go on. |

Record new hashes only after you confirm that the models describe the code at HEAD:

```sh
sha256sum $(awk '{print $2}' "$s") >| "$s.new" && mv "$s.new" "$s"
```

## Read a result

A check whose verdict differs from the recorded one is the signal. Read its `<check>.out`, and read the trace with the pstack `/statechart` skill. It tells an invariant violation as its shortest path in plain words, and it charts a passing model's states. Its first run can install its own TLC. Where installing is not allowed, read the TLC trace in `<check>.out` yourself.

Replay each step of the trace against the code.

- A step that cannot happen in the code means the model is wrong. Fix the model, and say what was wrong.
- Every step can happen means the code breaks the property. Report it in the code's words, as a finding like F1 and F2. Do not change product code unless the user asks.

## Change the models with the code

Keep each model action one indivisible step in the code. When the code changes on purpose, change the action that describes it, from the code and not from the result. Change a property only when the promise changed on purpose, and cite the doc comment, test, or commit that says so. A new property that holds needs a mutant that fails it. Then run the checks, run `--mutants`, and record the new hashes.

## Scope

- Bounds: two tasks (a slice and a Studio turn), each holding at most one pass. Two update runs. `update-wakes` limits each task to two starts, so that work stops. It also assumes that each running task ends, and that the updater's wait loop keeps getting scheduled (the `Fairness` conjuncts in `UpdateRestart.tla`). The other checks have no limit on starts.
- Bounds for `PhoneRequests.tla`: one draft and its design, one paired phone and one stranger, two requests in flight, four in all, three pieces of work, and one restart. `saved-stop-ends` uses three requests and two pieces of work.
- Not covered in `PhoneRequests.tla`: turns an older app version left running, which `Chats.reconcile` holds before it finishes a stop, file reads, pairing codes, refusals for a retired model or an engine that cannot run, and the Keychain.
- Not covered: the download and its signature check, writes to the sidecar's store after the install (the store survives an exit), and the presentation of update status. The model covers the save handshake in `src/update/store.ts` and `src/studio/drafts.ts`. The check of a printer setting (the `printer.check` request, `slice_requests::check`) holds no pass. A restart may cut it off, because the setting is saved only after it answers and its preset cache is written whole or not at all.

## Kani proofs of the 3MF print info helpers

Kani is a bounded model checker for Rust. It tries every input within the stated bounds, and it fails a proof on any panic, overflow, or out-of-bounds index it can reach. The proofs live in the `proofs` module at the end of `src-tauri/src/studio/print_info.rs`, under `#[cfg(kani)]`. Each one calls the helper that production calls. Kani cannot usefully explore the zip reader, the XML parser, or `str::parse`, so those helpers take what the parsers return. The proofs cover these helpers within their bounds, not the whole reading. The values they check are what the file reports, so a finite, plausible value can still differ from the real print.

Run them from `src-tauri` with Kani 0.68.0, after `scripts/build-sidecar.sh` and `bun run build` (tauri-build needs both). Nothing in this skill installs Kani. Without it, say plainly that the proofs were not checked.

```sh
cargo kani --lib
cargo kani --lib --harness no_entry_past_the_limit_is_read
```

The first run compiles the whole crate and takes a few minutes. The proofs then take about two minutes, most of it `two_gram_total_is_the_finite_sum`. CI runs them in `.github/workflows/kani.yml`, which installs its own Kani 0.68.0, when a push to `main` or a same-repository pull request changes `print_info.rs`, `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock`, or that workflow. Like the other CI jobs, it skips forks and Dependabot. A change to the pinned Kani version changes it in that workflow and here.

| Proof | Helper | Rule | Bound, and what it covers |
|---|---|---|---|
| `no_entry_past_the_limit_is_read` | `within_limit` | No entry past `ENTRY_LIMIT` is kept, whatever size its zip header names, and an honest entry within the limit is. A header past the limit stops the read, and any other read stops at `ENTRY_LIMIT + 1` bytes. | None. The header size, the real size, and a failed read are all free. |
| `plate_seconds_sum_exactly_or_not_at_all` | `total_seconds` | The plate total is the exact sum, or none when it passes `u64::MAX` or no plate names a time. | 0 to 4 plates. Two plates already pass `u64::MAX`, and u128 cannot overflow below 2^64 plates. |
| `grams_are_finite_or_absent` | `finite`, `total_grams` | `NaN`, both infinities, and sums that overflow never reach `PrintInfo`. | 0 to 4 filaments. Two finite grams already overflow. A longer list can overflow first on a later add, but the sum has one `finite` check at its end and no check per filament, so no new case. |
| `one_gram_total_is_the_finite_sum`, `two_gram_total_is_the_finite_sum` | `finite`, `total_grams` | The total is the sum from +0.0, bit for bit, or none when that sum is not finite. | 1 and 2 grams, each its own proof. Two reach a finite sum and an overflow. Three grams also pass but take 5 to 8 minutes of solver time (480 s with the default solver, 319 s with kissat), so they are left out. The order of adds shows only from three, so it rests on reading the fold. |
| `only_finite_numbers_are_measures` | `finite` | Every f64 `str::parse` can return, layer height too, is kept only when finite. | None. |
| `any_slot_finds_its_preset_or_none` | `slot_preset` | Any `usize` slot finds its 1-based preset or none, and never panics. | 0 to 4 presets of `u8`. The lookup is one subtraction and one bounds check, whatever the length or type. |

Each rule fails its proof when the code breaks it. Plant the change by hand, run the proof, and undo it. Never commit one.

| Mutant | Proof that fails |
|---|---|
| `within_limit` reads `ENTRY_LIMIT` bytes, not `ENTRY_LIMIT + 1` | `no_entry_past_the_limit_is_read` |
| `within_limit` reads `ENTRY_LIMIT + 2` bytes | `no_entry_past_the_limit_is_read` |
| `within_limit` keeps the read without its second check | `no_entry_past_the_limit_is_read` |
| `total_seconds` adds in u64 with `wrapping_add` | `plate_seconds_sum_exactly_or_not_at_all` |
| `total_grams` returns the sum without `finite` | `grams_are_finite_or_absent` |
| `total_grams` returns `Some(0.0)` for a non-finite sum | `two_gram_total_is_the_finite_sum` |
| `finite` drops its `is_finite` filter | `only_finite_numbers_are_measures`, `grams_are_finite_or_absent` |
| `slot_preset` indexes `presets.get(slot - 1)` | `any_slot_finds_its_preset_or_none` |

Not covered: the zip reader, the XML and JSON parsers, the preset name shortening, and `read_entry`, which hands `within_limit` the zip's real read. The unit tests in the same file cover those. `a_zip_header_that_names_too_little_still_stops_the_read_one_byte_past_the_limit` runs `read_entry` on in-memory readers at the limit.
