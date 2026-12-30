# CI checks and runners

On Linux, run the ordinary review gate on a clean commit. Push normally, then run
`bun scripts/ci/local-proof.ts publish` in the same checkout before opening the PR.
For an existing PR, publish immediately after pushing. If CI gets there first, it runs the checks itself.

The gate records the commands it finished under Git's private directory. The publisher checks the shared receipt
and posts the SHA and check names as one `m3d/local-v1` commit status. Only the newest status in that context
counts. CI requires success from the repository owner on the PR head and checks that the merge tree has the same
contents. Missing, unreadable or mismatched proof gives no credit. Fork and Dependabot PRs always run without credit.
No receipt, logs or credentials go in the status.

CI always builds from a fresh checkout and runs the real Blender integration, desktop usage test and Flow models.
It runs every unproved Linux check, including both ordinary unit suites. Mac tests and the release build have their
own platform requirements. The [overlap table](ci-overlap.md) records the baseline.

All five workflows run on main at 07:23 UTC every night. Only that run puts the web and sidecar tests under CPU load.
The main alert tracks pushes and schedules independently, so a passing push cannot clear a failing nightly run.
The repository is public and uses standard free GitHub-hosted runners for Linux and untrusted Mac builds.

| Job (check-run name) | Runner | Host | Labels |
|---|---|---|---|
| `Linux build and checks` | a GitHub-hosted runner | GitHub | `ubuntu-latest` |
| `Mobile app checks` | a GitHub-hosted runner | GitHub | `ubuntu-latest` |
| `macOS desktop build gate` | `mac-mini-m4-materialize-3d-cad` | the Mac mini (Apple M4, macOS 26) | `self-hosted`, `macOS`, `ARM64`, `m3d-mac-vz` |
| `macOS desktop build gate` for forks and Dependabot | a GitHub-hosted runner | GitHub | `macos-latest` |
| `Landing site` and `Tests under CPU load` | a GitHub-hosted runner | GitHub | `ubuntu-latest` |
| `TLA+ models match the code`, `Flow models`, and Pullfrog | a GitHub-hosted runner | GitHub | `ubuntu-latest` |
| `Kani proofs of the print info helpers` | a GitHub-hosted runner | GitHub | `ubuntu-latest` |
| `Main branch alert` | a GitHub-hosted runner | GitHub | `ubuntu-latest` |

The `Main branch alert` checks each workflow after a push or nightly run on `main` finishes and every six hours. If a check fails, the alert opens one issue and assigns it to the repository owner. It lists the failed runs and closes the issue when no failures remain.

The `macOS desktop build gate` runs nightly, on main pushes, forks and Dependabot, and on other PRs when they touch a path in `scripts/ci/mac-build-paths.ts`: Rust, build and CI scripts, workflows, package files, `vite.config.ts`, and the window and sidecar code that checks the platform or names the e2e harness. The `Which changes need the macOS build` job decides on a hosted runner, so a pull request the Linux job fully covers never waits for the Mac mini. GitHub counts the skipped job as passed. Because a Mac file system ignores case, the Linux job refuses any two tracked paths, folders, or module names that differ only in case (`scripts/ci/mac-build-paths.test.ts`).
- 2026-12-14, Ossie: "yes, open the PR for the Mac path filter" ([Arch sweep 2026-12-12](t3-thread://v2/362b80a8-9948-4e42-90f5-a5e8393b1719/mcp:launch:05f86bab408e1ac706ffaf2c3d12e47c951c6adc96b6a34a30c1a7144ae86898)).

2026-12-29 — “CI should be fast as possible and checking things we didn't check locally.” [Owner direction relayed by Forge](t3-thread://v2/362b80a8-9948-4e42-90f5-a5e8393b1719/mcp:launch:98e8a85353391c2c724f806a5938a6d4b0333a0865ef9b605a27cd09d7eb8ddc).

## Keeping fork pull requests off these machines

The repository is public, so a pull request from a fork could try to run code on these runners. A user-owned repository has no runner groups to limit which workflows may use a runner, and a fork's pull request runs the workflow files from its own head, so a fork can delete an `if:` or add its own self-hosted workflow. Three guards stand in the way:

1. **The fork approval policy.** No workflow run from a fork starts until a maintainer approves it. A maintainer approves a fork's run only after reading every change under `.github/`; agents never approve one. This is the guard that holds against a fork that edits the workflows.
2. **The same-repo condition.** The self-hosted Mac only runs trusted main or same-repository code. Pullfrog's app can dispatch fork PR reviews on the default branch, so `workflow_dispatch` alone is not a trust check. Before checkout or the Pullfrog action, `actions/github-script@v8` parses the prompt from an environment variable. It requires a JSON envelope with `~pullfrog: true`, `event.is_pr: true`, a safe positive integer `event.issue_number`, and `event.authorPermission` of `admin`, `maintain`, or `write`. It rejects Dependabot as either the dispatch actor or the original triggerer. It then reads the actual PR through GitHub's API and requires a head in this repository and an author other than `dependabot[bot]`. A malformed or unsupported prompt or a failed API call fails the job before checkout. Provider credentials remain scoped to the Pullfrog action step. The runner selector in `ci.yml` sends fork and Dependabot builds to hosted macOS, including when Dependabot is the actor or PR author. Keep this guard on all self-hosted jobs.

3. **The runner guard.** `scripts/ci/runner-guard.sh` runs on each runner host every 5 minutes and stops that host's runner when the policy is not `all_external_contributors`. Its header comment says how it reads the policy, retries a failed read, and why a CI job cannot do this check. The retries exist because on 2026-10-03 two single failed reads, at 21:57 and 22:04 UTC, stopped dev-substrate's runner under the first version of the guard. The guard never starts a runner. After it trips, read the policy, then restart the runner by hand (`sudo systemctl start <unit>` on dev-substrate, `launchctl bootstrap gui/$(id -u) <plist>` on the mini). Remaining limits:
   - A runner is unguarded for up to 5 minutes after the policy changes, about 6.5 minutes when that check's reads also fail, and for 30 seconds after dev-substrate boots.
   - A GitHub outage longer than the retries still stops the runner until a person restarts it.
   - A job runs as the same user as the guard and its `gh` login, so it could tamper with the guard while it runs. The guard keeps fork jobs from starting; it cannot contain one that already has.

The policy, read back on 2026-10-03:

```bash
gh api repos/AojdevStudio/materialize-3d/actions/permissions/fork-pr-contributor-approval
# {"approval_policy":"all_external_contributors"}
```

Read it again before trusting these notes; nothing in CI changes it. Same-repository pull requests from people with write access can run on the self-hosted Mac, but Dependabot's do not.

## Host setup

### Linux: `dev-substrate`

No workflow on `main` targets the `m3d-linux-kvm` label since 2026-12-02. A branch cut from an older `main` still does, so its pull request jobs still run here until it is rebased. The runner and its guard stay registered until no open branch needs them.

- Runner 2.337.0 in `/home/ossie/actions-runner-materialize-3d`, as the user `ossie`, installed with the runner's own `svc.sh` as the systemd service `actions.runner.AojdevStudio-materialize-3d.dev-substrate-materialize-3d.service`. The tarball's sha256 matched the one in the release notes.
- Bambu Studio for the slice test was installed into this runner's tool cache with `scripts/ci/install-bambu-linux.sh`. The hosted Linux job runs the same script and downloads it on each run.
- Runner guard: the script is installed root-owned at `/usr/local/libexec/m3d-runner-guard` and runs as `ossie` from the systemd timer `m3d-runner-guard.timer` (30 seconds after boot, then every 5 minutes), which starts `m3d-runner-guard.service`:

  ```ini
  # /etc/systemd/system/m3d-runner-guard.service
  [Service]
  Type=oneshot
  User=ossie
  Environment=HOME=/home/ossie
  ExecStart=/usr/local/libexec/m3d-runner-guard linux actions.runner.AojdevStudio-materialize-3d.dev-substrate-materialize-3d.service
  # /etc/systemd/system/m3d-runner-guard.timer
  [Timer]
  OnBootSec=30s
  OnUnitActiveSec=5min
  [Install]
  WantedBy=timers.target
  ```

  Its log is `journalctl -u m3d-runner-guard.service`. It stops the runner with `sudo -n systemctl stop`, which needs `ossie`'s passwordless sudo. To update it, install the script from the repo over the old one (`sudo install -o root -g root -m 0755 scripts/ci/runner-guard.sh /usr/local/libexec/m3d-runner-guard`); the next timer run uses it.

### Mac: the Mac mini

- Runner 2.337.0 in `~/actions-runners/materialize-3d-cad-macos-arm64/actions-runner`, as `aojdevstudio`, installed with `svc.sh` as the LaunchAgent `actions.runner.AojdevStudio-materialize-3d.mac-mini-m4-materialize-3d-cad` in the logged-in desktop session. A `README.md` beside it follows the layout of the mini's other runners.
- Its `PATH` (`.path`) is `/opt/homebrew/bin:~/.cargo/bin:/usr/bin:/bin:/usr/sbin:/sbin`: cargo from rustup, `jq`, `codesign`, and `shasum` come from there.
- The jobs hold no Developer ID material and no release secrets. Release signing happens only in `scripts/release/build-macos.sh`. `actions/checkout` keeps the job's `GITHUB_TOKEN` in the checkout's Git config until its post-job cleanup, so code a job runs can read that token while the job runs.
- The runner named `mac-mini-m4-materialize-3d` in `~/actions-runners/materialize-3d-macos-arm64/` belongs to the archived repository (`AojdevStudio/materialize-3d-archive`) and takes no jobs from this one.
- Runner guard: `runner-guard.sh` sits beside the runner's `README.md` and runs from the LaunchAgent `com.aojdevstudio.m3d-runner-guard` (`~/Library/LaunchAgents/com.aojdevstudio.m3d-runner-guard.plist`: `RunAtLoad`, `StartInterval` 300, `PATH` with `/opt/homebrew/bin`, arguments `macos <runner plist>`), logging to `~/Library/Logs/m3d-runner-guard.log`. The mini's active `gh` account is a different one, so the guard asks `gh auth token --user AojdevStudio` for the owner's token for its one call and never prints it. It reads the runner's launchd Label from the plist (`plutil -extract Label raw`; for this runner the Label matches the file name), stops the service with `launchctl bootout gui/<uid>/<Label>`, and waits up to 30 seconds for `launchctl print` to report the service gone. `bootout` returns before launchd has finished tearing the service down. When the stop cannot be confirmed, the guard says so and exits 3. To update it, copy the script from the repo over `runner-guard.sh`; the next run of the agent uses it.

### Registering a runner again

Registration needs a short-lived token. Pass it through the environment so it stays out of `argv` and the shell history:

```bash
gh api -X POST repos/AojdevStudio/materialize-3d/actions/runners/registration-token --jq .token \
  | ssh <host> 'IFS= read -r t; cd <runner dir> && ACTIONS_RUNNER_INPUT_TOKEN="$t" ./config.sh --unattended \
      --url https://github.com/AojdevStudio/materialize-3d --name <name> --labels <label> --work _work'
```

Then install the service (`sudo ./svc.sh install ossie && sudo ./svc.sh start` on Linux, `./svc.sh install && ./svc.sh start` on the Mac) and check `gh api repos/AojdevStudio/materialize-3d/actions/runners`.
