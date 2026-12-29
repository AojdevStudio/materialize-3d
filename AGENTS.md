# AGENTS.md — Materialize 3D

Project conventions for all AI agents working in this repo. Keep shared guidance in this file.
Keep `CLAUDE.md`, `.claude/CLAUDE.md`, and `CLAUDE.local.md` absent from this repo, including ignored copies. Ignored root instruction files can still be copied into the tracked checker rubric.

## Project context

Materialize 3D is a chat studio for agent-made 3D prints.

- The window is `src/studio`. A Bun sidecar (`sidecar/`) runs the agent on Pi Durable and owns every chat. Rust (`src-tauri/src`) starts the sidecar, forwards the window's calls, keeps sign-ins in the Keychain, serves project files, and gates updates.
- The agent's `slice` step runs in `src-tauri/src/studio/slice.rs`. It slices STL parts with only the validated Bambu Studio 02.08.02.61 build and the P2S presets that `src-tauri/src/bambu` resolves.
- Keep private device identifiers, addresses, and credentials outside tracked files.

## App verification

For app verification, screenshots, recordings, or UI proof, use [.agents/skills/verify-materialize-3d/SKILL.md](.agents/skills/verify-materialize-3d/SKILL.md). Follow its Linux launch and feature recipes.

## PR proof and tests

- Before pushing, run the tests the change touches. CI runs the full suite. Never skip or weaken a test to get green.
- Keep the PR body short. Say what changed, give one real example that proves it works, and name what you left to CI.
- Use an observed result from the actual path, such as the request and response, a test that failed before and passes now, or an existing screenshot. If you attach media, verify that it opens from the PR.

## Recording on the Linux host

Follow the shared verification skill for `m3d.sh record start`, `m3d.sh record stop`, `wd.ts shot`, and `m3d.sh close-inspector`. Its launch creates isolated app data for each run.

## Pitfalls learned (don't re-step on these)

- Never run a host-wide `pkill -f "<pattern>"` or `killall` on a shared machine. A bracket-glob such as `[r]eview` or `[t]auri` only spares your own shell. It still kills matching processes from other worktrees and repos, and `ScopedKillGuard` blocks it (AojdevStudio/agents-config#193).
  - To cancel this worktree's review gate, run `bun ~/.agents/skills/review-gate/scripts/review-receipt.ts stop`.
  - To stop any other process you started, kill its exact PID (`kill <pid>`). First confirm that its `/proc/<pid>/cwd` (Linux) or `lsof -a -p <pid> -d cwd` (macOS) points into your worktree.
  - Kill a whole process group (`kill -- -<pgid>` or `pkill -g <pgid>`) only for a group you created yourself, for example with `setsid`, so that every member is a descendant of your own command. Kill a parent's children (`pkill -P <ppid>`) only when you started that parent and it runs only your work.
  - Never kill the group or children of a shared parent, such as a terminal server, an agent runtime, or a CI runner. A process from another worktree can join it after you check and before the kill runs. When you are not sure, kill each checked PID on its own.

## Pull requests

- Merge when CI is green on the final commit. No separate owner approval or explainer video is needed. Leave branch protection and repository settings alone. If a required check blocks the merge, report its name.
- Give Pullfrog one pass. Fix real bugs it finds, skip style notes, and do not wait for a second review. After a fix, check CI on the new commit.
- Merge permission excludes releases, tags, TestFlight, App Store steps, secrets, money, and deletions.
- The `Flow models` CI job runs every TLA+ model in `.github/flow-models.txt` on every PR (`scripts/ci/flow-models.ts`). Each Passes config must hold and each Fails config must break. When a change touches a flow whose steps can run in another order (async work, retries, restarts, two devices, two processes), add or update its model and list entry in the same PR.

2026-12-29 — “get stuff proved that it's done, it works, push it out” ([owner direction relayed by Forge, message 1180](t3-thread://v2/362b80a8-9948-4e42-90f5-a5e8393b1719/mcp:launch:0093cc9e6a49b0b3b873e2b4639f3e54ea0cb5b94b450fd017df04bdef541b59)).
