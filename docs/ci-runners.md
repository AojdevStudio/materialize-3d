# Self-hosted CI runners

The macOS jobs run on a Mac Ossie owns. Every other job runs on a GitHub-hosted runner, which is free because the repository is public. The Linux jobs need no local hardware or state, so they moved off `dev-substrate` on 2026-12-02. The hosted jobs keep the same fork and Dependabot conditions, so a fork's pull request still never gets the repository's secrets.

| Job (check-run name) | Runner | Host | Labels |
|---|---|---|---|
| `Linux build and checks` | a GitHub-hosted runner | GitHub | `ubuntu-latest` |
| `Mobile app checks` | a GitHub-hosted runner | GitHub | `ubuntu-latest` |
| `macOS desktop build gate` | `mac-mini-m4-materialize-3d-cad` | the Mac mini (Apple M4, macOS 26) | `self-hosted`, `macOS`, `ARM64`, `m3d-mac-vz` |
| `Landing site` | `mac-mini-m4-materialize-3d-cad` | the Mac mini | `self-hosted`, `macOS`, `ARM64`, `m3d-mac-vz` |
| `TLA+ models match the code`, `PR body contract`, and Pullfrog | a GitHub-hosted runner | GitHub | `ubuntu-latest` |
| `Merge danger` | a GitHub-hosted runner | GitHub | `ubuntu-24.04` |

The `Landing site` job runs on the Mac mini, and its tests launch the Google Chrome installed there. The runner names and the `m3d-linux-kvm` and `m3d-mac-vz` labels date from the CAD runtime jobs, which are gone. They stay so that no runner has to be registered again.

## Keeping fork pull requests off these machines

The repository is public, so a pull request from a fork could try to run code on these runners. A user-owned repository has no runner groups to limit which workflows may use a runner, and a fork's pull request runs the workflow files from its own head, so a fork can delete an `if:` or add its own self-hosted workflow. Three guards stand in the way:

1. **The fork approval policy.** No workflow run from a fork starts until a maintainer approves it. A maintainer approves a fork's run only after reading every change under `.github/`; agents never approve one. This is the guard that holds against a fork that edits the workflows.
2. **The same-repo condition.** Build jobs run only on a push to `main` or a pull request whose head branch is in this repository. The PR body job uses `pull_request_target`, checks out only the default branch, and admits only same-repository, non-Dependabot pull requests. Pullfrog's app can dispatch fork PR reviews on the default branch, so `workflow_dispatch` alone is not a trust check. Before checkout or the Pullfrog action, `actions/github-script@v8` parses the prompt from an environment variable. It requires a JSON envelope with `~pullfrog: true`, `event.is_pr: true`, a safe positive integer `event.issue_number`, and `event.authorPermission` of `admin`, `maintain`, or `write`. It rejects Dependabot as either the dispatch actor or the original triggerer. It then reads the actual PR through GitHub's API and requires a head in this repository and an author other than `dependabot[bot]`. A malformed or unsupported prompt or a failed API call fails the job before checkout. Provider credentials remain scoped to the Pullfrog action step. The build condition is:

   ```yaml
   if: >-
     github.actor != 'dependabot[bot]' && (
     github.event_name == 'push' ||
     (github.event_name == 'pull_request' && github.event.pull_request.head.repo.full_name == github.repository
     && github.event.pull_request.user.login != 'dependabot[bot]'))
   ```

   An approved fork run that leaves the workflow alone still skips every self-hosted job. The same `if:` also refuses Dependabot, both as the event's actor and as the pull request's author (`github.actor != 'dependabot[bot]'` and `github.event.pull_request.user.login != 'dependabot[bot]'`). The runners run as a host user whose `gh` login the runner guard reads, so code from a dependency update must not run there. A Dependabot pull request therefore never gets these check-runs. A person takes such a change onto their own branch and opens that pull request, where they all run. A new self-hosted job must carry the same condition.
3. **The runner guard.** `scripts/ci/runner-guard.sh` runs on each runner host every 5 minutes and stops that host's runner when the policy is not `all_external_contributors`. Its header comment says how it reads the policy, retries a failed read, and why a CI job cannot do this check. The retries exist because on 2026-10-03 two single failed reads, at 21:57 and 22:04 UTC, stopped dev-substrate's runner under the first version of the guard. Only a confirmed policy other than `all_external_contributors` stops the runner, and that stop also disables boot start (`systemctl disable --now` on Linux, `launchctl disable` then `bootout` on the mini) so a reboot cannot bring the runner back before the next allowed-policy read. Failed reads leave the runner as it is (they do not start, stop, enable, or disable it) and exit 5, so the timer records a failed check. When the policy reads `all_external_contributors` again and the runner process is not running, the guard enables it if needed and starts it (`systemctl enable --now` on dev-substrate, `launchctl enable` plus `bootstrap` or `kickstart` on the mini) and exits 0 only after it can confirm the process is running (a non-zero systemd `MainPID`, or launchd `state = running` with a non-zero `pid`). A loaded launchd job whose process has exited is kicked, not bootstrapped again. If you need the runner left down while the policy is still `all_external_contributors`, disable the timer or the guard daemon too, or the next successful check will start it. Remaining limits:
   - A runner is unguarded for up to 5 minutes after the policy changes. After a confirmed stop, a reboot leaves the runner down. After a normal boot while the unit is still enabled, the runner can run until the first successful guard check (about 30 seconds on dev-substrate, or until `RunAtLoad` on the mini).
   - A GitHub outage longer than the retries leaves the runner as it is and exits 5, so a policy change during that outage is not acted on until the next successful read, and a confirmed stop stays disabled.
   - On dev-substrate a job runs as the same user as the guard and its `gh` login, so it could tamper with the guard while it runs. On the mini the job runs as the CI user `macci`, which cannot read the guard's home or its `gh` login. The guard keeps fork jobs from starting; it cannot contain one that already has.

The policy, read back on 2026-10-03:

```bash
gh api repos/AojdevStudio/materialize-3d/actions/permissions/fork-pr-contributor-approval
# {"approval_policy":"all_external_contributors"}
```

Read it again before trusting these notes; nothing in CI changes it. Same-repository pull requests from people with write access do run on these machines; Dependabot's do not.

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

  Its log is `journalctl -u m3d-runner-guard.service`. It stops the runner with `sudo -n systemctl disable --now` and starts it with `sudo -n systemctl enable --now`, which needs `ossie`'s passwordless sudo for those verbs. A stop is confirmed only when the unit is inactive and `systemctl is-enabled` prints `disabled`. A start is confirmed only when the unit is active and `MainPID` is non-zero. To update it, install the script from the repo over the old one (`sudo install -o root -g root -m 0755 scripts/ci/runner-guard.sh /usr/local/libexec/m3d-runner-guard`); the next timer run uses it.

### Mac: the Mac mini

- Runner 2.338.2 in `/Users/macci/actions-runners/materialize-3d-cad/actions-runner`, as the CI user `macci`, which has no access to the desktop user's home, no sudo, and no GUI session (homelab#1910, since 2026-11-24). It runs from the system LaunchDaemon `com.aojdevstudio.ci-runner.materialize-3d-cad` (the signed app `CI Runner · Materialize CAD`). Its work folder is `/Volumes/AgentStorage/build/ci/macci/materialize-3d-cad/_work`. The old `aojdevstudio` LaunchAgent and its folder `~aojdevstudio/actions-runners/materialize-3d-cad-macos-arm64/` stay stopped as the rollback, with the `README.md` that follows the layout of the mini's other runners.
- Its `PATH` (`.path`) is `<runner>/_rust/cargo/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin`: cargo from the runner's own rustup home, `jq`, `codesign`, and `shasum` come from there.
- The jobs hold no Developer ID material and no release secrets. Release signing happens only in `scripts/release/build-macos.sh`. `actions/checkout` keeps the job's `GITHUB_TOKEN` in the checkout's Git config until its post-job cleanup, so code a job runs can read that token while the job runs.
- The runner named `mac-mini-m4-materialize-3d` in `~/actions-runners/materialize-3d-macos-arm64/` belongs to the archived repository (`AojdevStudio/materialize-3d-archive`) and takes no jobs from this one.
- Runner guard: `runner-guard.sh` sits beside the old runner's `README.md` and runs as `aojdevstudio` from the system LaunchDaemon `com.aojdevstudio.m3d-runner-guard` (`UserName` `aojdevstudio`, so it runs with nobody logged in, like the runner it guards; `RunAtLoad`, `StartInterval` 300, `PATH` with `/opt/homebrew/bin`, arguments `macos-daemon /Library/LaunchDaemons/com.aojdevstudio.ci-runner.materialize-3d-cad.plist`), logging to `~/Library/Logs/m3d-runner-guard.log`. The mini's active `gh` account is a different one, so the guard asks `gh auth token --user AojdevStudio` for the owner's token for its one call and never prints it. It reads the runner's launchd Label from the plist (`plutil -extract Label raw`). A confirmed stop calls `sudo -n launchctl disable system/<Label>` and then `bootout`, and is confirmed only when `sudo -n launchctl print` exits 113 ("Could not find service"), so a reboot does not reload the runner. A start calls `sudo -n launchctl enable`, then `bootstrap` if the job is gone or `kickstart` if it is loaded but not running, and is confirmed only when `print` shows a service-level `state = running` and a non-zero `pid` (a nested coalition's `state` is ignored). A failed `sudo` or any other `print` result proves nothing, so the guard says it could not confirm the stop or start. `bootout` returns before launchd has finished tearing the service down. The `macos` mode, for a runner that is a LaunchAgent in the desktop session, stays for a rollback. To update the guard, copy the script from the repo over `runner-guard.sh`; the next run of the daemon uses it.

### Registering a runner again

Registration needs a short-lived token. Pass it through the environment so it stays out of `argv` and the shell history:

```bash
gh api -X POST repos/AojdevStudio/materialize-3d/actions/runners/registration-token --jq .token \
  | ssh <host> 'IFS= read -r t; cd <runner dir> && ACTIONS_RUNNER_INPUT_TOKEN="$t" ./config.sh --unattended \
      --url https://github.com/AojdevStudio/materialize-3d --name <name> --labels <label> --work _work'
```

Then install the service. On Linux, `sudo ./svc.sh install ossie && sudo ./svc.sh start` is correct. On the Mac, do not use `svc.sh`: that installs a user LaunchAgent the guard cannot stop. Install and bootstrap the system LaunchDaemon (`com.aojdevstudio.ci-runner.materialize-3d-cad` in `/Library/LaunchDaemons`, as described above) and confirm it with `sudo launchctl print system/<Label>`. Reserve `./svc.sh install && ./svc.sh start` on the Mac for the explicit LaunchAgent rollback. Then check `gh api repos/AojdevStudio/materialize-3d/actions/runners`.
