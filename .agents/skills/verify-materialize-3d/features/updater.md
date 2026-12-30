# Updater

The app checks at launch, every four hours until a verified package is ready, and on request in Settings. A check downloads and verifies a newer package before the studio offers it. One click on `Update to <version>` starts the install. The app waits for builds, saves the open project and drafts, installs the prepared package, and restarts.

## Sub-features

- After setup, `update-banner` holds the top-right `update-now` button. It stays hidden during checks and when the app is current.
- Settings → Updates shows check and download progress. Only a download with a known length shows a percentage. The offer shows `update-version`, the running version, `update-notes` if supplied, and **Later**. Later hides the studio button for this package until relaunch. Settings can still install it.
- During install, `update-now` reads "Updating…" and is disabled. The panel shows the version, indeterminate progress, and any release notes. When `update:waiting` reports a positive count, `update-progress` names the one identifiable running project or falls back to the count. A turn and a slice can each hold a pass. A turn waiting on sign-in gives its pass back until it resumes.
- On failure, the alert shows `update-error`. Dismiss a launch error and use **Try again** in Settings → Updates to repeat the check. A previous verified offer is still available if the manual check failed. Retrying a failed install uses the prepared package. **Dismiss** or **Later** hides the studio alert.

## Driving it with wd.ts

Preconditions:

- A debug build. Export `M3D_E2E_UPDATE_FEED=<url of latest.json>` before `$S/m3d.sh up`. The debug binary then asks that URL instead of the GitHub release feed (`updater` in `src-tauri/src/updater.rs`). A release build never compiles the override. The override changes only the feed, so the archive must still carry a signature the build trusts.
- A local feed. Run a bun server on 127.0.0.1 that answers `/latest.json` with `version`, `notes`, `pub_date`, and `platforms["linux-x86_64"]` holding `signature` and the archive `url`, and answers that `url` with the archive bytes. For the archive, the signature, and the version, use `ARCHIVE`, `ARCHIVE_SIG`, and `SIGNED_VERSION` from the tests in `src-tauri/src/updater.rs`. Do not copy them into a tracked file. To offer no update, announce a `version` no higher than the running one.
- To let the check verify the package, make the build trust the key that signed that archive. Export `TAURI_CONFIG='{"plugins":{"updater":{"pubkey":"<KEY_A>"}}}'` before `up`, with the value of `KEY_A` from the same tests. It is a throwaway key whose private half was never kept. `cargo build` embeds it, so set the variable before the build and confirm it with `grep -c <40 characters from the middle of KEY_A> src-tauri/target/debug/materialize-3d`, which prints `1`. Every minisign key starts with the same prefix, so a slice from the start proves nothing. Without it the build trusts the release key, and the download is rejected.
- The feed server can read `ARCHIVE` and `ARCHIVE_SIG` from `src-tauri/src/updater.rs` at start and serve the announced version from a file, so one server covers every state: write `9.9.9` or `0.0.1` to the file, or stop the server for the failed check **(observed 2026-11-03)**. Keep it as a scratch file outside the checkout.

Finish [setup](./setup.md) before checking the studio controls. These steps describe the current UI. The older Linux observations below concern the debug environment.

- **Ready.** Announce 9.9.9 and run `$S/wd.ts wait "[data-testid=update-now]" 30000`. Check that the top-right button reads "Update to 9.9.9" on both the start screen and an open project.
- **Notes and Later.** Click `[data-testid=settings-open]`, then `text=Updates`. Check the versions and `[data-testid=update-notes]` against the feed. Click `[data-testid=update-later]`, then `[aria-label="Close"]`. Verify the button is gone. Relaunch with `$S/wd.ts end` and `$S/wd.ts session` and check it returns.
- **Up to date.** Announce a version no higher than the running one. In Settings → Updates, click **Check again**. Check the running version, check time and absence of release notes. Delay the feed response to see the indeterminate check. Offer a new signed package with a slow download to see the download progress.
- **Check failure.** Stop the feed server and recheck. Verify "Could not check for updates." and the backend message. Restart the server and click **Try again**. A rejected signature also fails during the check, before an install button appears.
- **Waiting.** Start a long build in one project and open another. Click `[data-testid=update-now]` once. Check that `[data-testid=update-progress]` names the building project and that `[role=progressbar]` has no `aria-valuenow`. Edit the draft before the build finishes. With a runnable signed package, verify the same project and draft reopen.
- **Install failure.** If the save or install fails, check for `Materialize 3D <new> did not install.`, **Try again**, and **Later**. Verify the running version stays usable.
- **Install and restart (observed 2026-11-01, again 2026-11-03).** With nothing running, click `[data-testid=update-now]`. The install writes the archive over the binary. On Linux the test archive is not a runnable app, so the restart fails and the WebDriver session ends with "session deleted because of page crash or hang". That is the expected end of the run.

## Gotchas

- A feed announcing the running version or lower gives "up to date". Only a higher version counts.
- `M3D_E2E_UPDATE_FEED` and `TAURI_CONFIG` are read by the process that `up` starts, so export them before `up`. `TAURI_CONFIG` takes effect through the build. `up` rebuilt the binary in about 10 seconds when the variable changed, in both directions **(observed 2026-11-01)**. `m3d.sh doctor` cannot tell which key the binary trusts, so use the `grep -c` check above.
- A successful install on Linux writes the archive over `src-tauri/target/debug/materialize-3d`. Delete that file before the next `up` so `cargo build` makes a real binary again. `file src-tauri/target/debug/materialize-3d` tells the two apart.
- The install closes the update gate until the restart. A send asked for during that window is refused with "An update is installing, and the app restarts when it is done. Send this again after it opens." A failed install reopens the gate. The Linux debug run cannot hold that window open, so this is confirmed from `src-tauri/src/sidecar.rs` and its tests, not live.
- The macOS release path, with a real signed archive and restart acceptance, is separate from this Linux debug recipe. See [Verify the installed Mac app](../../../../docs/verify-on-mac.md).
