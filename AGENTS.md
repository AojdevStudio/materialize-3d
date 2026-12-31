# AGENTS.md — Materialize 3D

Project conventions for all AI agents working in this repo. Keep shared guidance in this file.
Keep `CLAUDE.md`, `.claude/CLAUDE.md`, and `CLAUDE.local.md` absent from this repo, including ignored copies. Ignored root instruction files can still be copied into the tracked checker rubric.

## Project context

Materialize 3D is a chat studio for agent-made 3D prints.

- The window is `src/studio`. A Bun sidecar (`sidecar/`) runs the agent on Pi Durable and owns every chat. Rust (`src-tauri/src`) starts the sidecar, forwards the window's calls, keeps sign-ins in the Keychain, serves project files, and gates updates.
- The agent's `slice` step runs in `src-tauri/src/studio/slice.rs`. It slices STL parts with only a validated Bambu Studio build (the newest is 02.09.02.65) and the P2S presets that `src-tauri/src/bambu` resolves.
- Keep private device identifiers, addresses, and credentials outside tracked files.

## App verification

For app verification, screenshots, recordings, or UI proof, use [.agents/skills/verify-materialize-3d/SKILL.md](.agents/skills/verify-materialize-3d/SKILL.md). Follow its Linux launch and feature recipes.

## Push checks

Run the review gate on a clean commit. It checks affected paths and runs everything for shared or unknown changes.
After a normal Linux push, run `bun scripts/ci/local-proof.ts publish` before opening the PR.
CI builds fresh and runs every check without matching proof, plus platform and integration tests.
Nightly main runs everything under the [main alert](docs/ci-runners.md), including the CPU-load suites.

## PR proof policy (required)

Every PR that changes user-visible behavior **must** include watchable proof in the PR body: a video for flows, a screenshot at minimum for static changes.

**Rules:**

1. **The reviewer must see the proof without checking anything out.** Never embed relative repo paths or `raw.githubusercontent.com` links; neither plays inline.
2. **Attach media with gh.** `gh pr create|edit|comment --attach <file>` (gh 2.99 or newer) uploads the file to GitHub and renders it inline in the PR. For files GitHub will not take, use `pr-media <files>`, which ships them as links; nothing on pr-media's host renders inline. `pr-media check` gates the PR against broken embeds.

   ```bash
   gh pr create --fill --attach './after.png#The new export dialog' --attach ./flow.mp4
   gh pr comment <N> --attach ./fix.gif
   ```

3. **Verify before relying on it:** open the PR page and confirm each attachment renders, or `curl -sL -o /dev/null -w "%{http_code}" <attachment-url>` returns `200`. gh exits non-zero when some attachments fail even though it created or updated the PR, so check each attachment and retry a failed one with `gh pr edit <N> --attach <file>` instead of re-running `gh pr create`. If the PR links any `pr-media` file, `pr-media check` must pass.
4. Files attached with `--attach` render inline: images and GIFs as images (GIFs autoplay), MP4s as a player. Files shipped through `pr-media` are plain links. Keep videos short (≤3 min, timelapse dead time), small (<5 MB), and 1600×900 or less.

## Recording on the Linux host

Follow the shared verification skill for `m3d.sh record start`, `m3d.sh record stop`, `wd.ts shot`, and `m3d.sh close-inspector`. Its launch creates isolated app data for each run.

## Pitfalls learned (don't re-step on these)

- Never run a host-wide `pkill -f "<pattern>"` or `killall` on a shared machine. A bracket-glob such as `[r]eview` or `[t]auri` only spares your own shell. It still kills matching processes from other worktrees and repos, and `ScopedKillGuard` blocks it (AojdevStudio/agents-config#193).
  - To cancel this worktree's review gate, run `bun ~/.agents/skills/review-gate/scripts/review-receipt.ts stop`.
  - To stop any other process you started, kill its exact PID (`kill <pid>`). First confirm that its `/proc/<pid>/cwd` (Linux) or `lsof -a -p <pid> -d cwd` (macOS) points into your worktree.
  - Kill a whole process group (`kill -- -<pgid>` or `pkill -g <pgid>`) only for a group you created yourself, for example with `setsid`, so that every member is a descendant of your own command. Kill a parent's children (`pkill -P <ppid>`) only when you started that parent and it runs only your work.
  - Never kill the group or children of a shared parent, such as a terminal server, an agent runtime, or a CI runner. A process from another worktree can join it after you check and before the kill runs. When you are not sure, kill each checked PID on its own.

## Pull requests

- **Merge rule (owner, 2026-12-25).** A pull request does not wait for the owner's merge approval, whatever its risk rating. Merge it when CI is green and Pullfrog has approved, both on the final commit. It needs no explainer video. This rule does not cover releases, tags, TestFlight or App Store steps, secrets, money, or deletions. It never allows a skipped or weakened check.
  While Pullfrog cannot run (#601), Ossie said on 2026-12-30: "Pull Frog will not work, so we need to merge without Pull Frog". This covers the size change count, the dark mode and smallest window PR, and the release that follows them. Each merge takes `pullfrog-approval` off ruleset 24096008 and puts it back at once. The ruleset covers every PR, so first check that no other open PR has auto-merge on, and merge nothing else until it is back.
- A PR body says what changed and why, and gives the proof: the check that failed before the change and passes after it, plus the media the PR proof policy above asks for.
- The `Flow models` CI job runs every TLA+ model in `.github/flow-models.txt` on every PR (`scripts/ci/flow-models.ts`). Each Passes config must hold and each Fails config must break. When a change touches a flow whose steps can run in another order (async work, retries, restarts, two devices, two processes), add or update its model and list entry in the same PR.
