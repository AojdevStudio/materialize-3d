# Updater

The app checks quietly at launch and every four hours. It downloads and verifies an offered update in the background. When the feed names a newer version, a banner at the top of the chat column offers **Update now** and **Later**. **Update now** joins that download if needed, waits for builds and slices, saves drafts, installs, and restarts in the same project. Nothing installs without that click. A failed check, download, or install leaves the running app as it was. A failure after the install, such as a restart that does not come up, is not covered.

## Sub-features

- `update-banner` covers the strip at the top of the chat column. While an update is offered, `update-banner` has `role=status`, `update-version` reads "Materialize 3D <new> is available.", the next span reads "You have <current>.", and a "What's new" `<details>` holds `update-notes` when the feed sends notes. The buttons are `update-now` ("Update now") and `update-later` ("Later").
- `update-installing` covers the banner after the click. `update-now` reads "Updating…", both buttons are disabled, the notes are hidden, and `update-progress` reads "Downloading… The app restarts when the update is installed." until progress is known, then "Downloading… <n> of <m> MB The app restarts when the update is installed." (or "Downloading… <n> MB The app restarts when the update is installed." when the feed sends no length) or the waiting text below.
- `update-waiting` covers the wait for the agent's work. A turn that runs, and a slice Rust runs for it, each hold the update off with a pass of their own, so the count can be 2. A turn whose tool waits on a sign-in gives its pass back while it waits (`Busy.parked` in `sidecar/src/busy.ts`), so an update can install then, and the turn goes on after the restart. `update-progress` reads "Waiting for 1 build to finish. Then the update installs and the app restarts." (or "Waiting for <n> builds to finish. ..." for more than one). The text comes from `waitingMessage` in `src/update/store.ts`, fed by the `update:waiting` event.
- `update-error` covers the failed state. `update-banner` then has `role=alert`. After a failed check, its heading reads "Could not check for updates." and its only button reads "Dismiss". After a failed install, the heading reads "Materialize 3D <new> did not install." and the buttons read "Try again" and "Later". `update-error` holds the plain-language message and the next span reads "The current version keeps running." The error buttons have no testid, so use `text=Dismiss`, `text=Try again`, or `text=Later`.
- `update-later` hides the banner for this launch only. The flag lives in the window, so the next launch asks again. **Dismiss** on the error banner does the same.

## How to get to it (user POV)

- Click the gear, **Updates**, then **Check for updates**. The macOS application menu’s **Check for Updates…** opens that section and checks immediately. Click **Update now** in Settings or the banner, or **Update** in the sidebar, to install in one click.
- Launch the app. When a newer version exists, the banner appears at the top of the chat column with no user action.

## Driving it with wd.ts

Preconditions:

- A debug build. Export `M3D_E2E_UPDATE_FEED=<url of latest.json>` before `$S/m3d.sh up`. The debug binary then asks that URL instead of the GitHub release feed (`updater` in `src-tauri/src/updater.rs`). A release build never compiles the override. The override changes only the feed, so the archive must still carry a signature the build trusts.
- A local feed. Run a Bun server on 127.0.0.1 that answers `/latest.json` with `version`, `notes`, `pub_date`, and `platforms["linux-x86_64"]` holding `signature` and the archive `url`, and answers that `url` with the archive bytes. To offer no update, announce a `version` no higher than the running one.

### Fixed signature fixture

- For the non-runnable archive, signature and version, use `ARCHIVE`, `ARCHIVE_SIG` and `SIGNED_VERSION` from the tests in `src-tauri/src/updater.rs`. Do not copy them into a tracked file.
- To let the install verify, make the build trust the key that signed that archive. Export `TAURI_CONFIG='{"plugins":{"updater":{"pubkey":"<KEY_A>"}}}'` before `up`, with the value of `KEY_A` from the same tests. It is a throwaway key whose private half was never kept. `cargo build` embeds it, so set the variable before the build and confirm it with `grep -c <40 characters from the middle of KEY_A> src-tauri/target/debug/materialize-3d`, which prints `1`. Every minisign key starts with the same prefix, so a slice from the start proves nothing. Without it the build trusts the release key, and the download is rejected.
- The feed server can read `ARCHIVE` and `ARCHIVE_SIG` from `src-tauri/src/updater.rs` at start and serve the announced version from a file, so one server covers every state: write `9.9.9` or `0.0.1` to the file, or stop the server for the failed check **(observed 2026-11-03)**. Keep it as a scratch file outside the checkout.

### Runnable Linux replacement

For a working restart, generate a fresh test key pair in the disposable verification job. Run from the job's `src/` directory with the normal build dependencies installed. Keep the private key outside the checkout and the feed's served files. Use only the debug configuration below.

```bash
J=$(cd .. && pwd)
umask 077
bun tauri signer generate --ci -p '' -w "$J/scripts/test.key" >/dev/null
export TAURI_CONFIG="$(jq -cn --arg pubkey "$(cat "$J/scripts/test.key.pub")" '{plugins:{updater:{pubkey:$pubkey}}}')"
scripts/build-sidecar.sh
TAURI_CONFIG="$(jq -c '.version="9.9.9"' <<<"$TAURI_CONFIG")" \
  cargo build --manifest-path src-tauri/Cargo.toml --bin materialize-3d
cp src-tauri/target/debug/materialize-3d "$J/scripts/new-app"
bun tauri signer sign -f "$J/scripts/test.key" -p '' --app-version 9.9.9 "$J/scripts/new-app" >/dev/null
rm "$J/scripts/test.key"
```

Serve only the copied `new-app` bytes and the manifest. Set the manifest version to `9.9.9` and its signature to the trimmed contents of `new-app.sig`. Keep the exported `TAURI_CONFIG` when running `$S/m3d.sh up` so it rebuilds the original version with the same public key. Confirm the running version is lower before clicking Update. Remove the disposable job during cleanup.

### Checks

- **Banner at launch (observed 2026-11-01, again 2026-11-03).** With the feed announcing 9.9.9, run `$S/wd.ts wait "[data-testid=update-banner]" 30000`. `update-banner` has `role=status`, `$S/wd.ts text "[data-testid=update-version]"` reads "Materialize 3D 9.9.9 is available.", the next span reads "You have 0.2.2.", and `$S/wd.ts text "[data-testid=update-now]"` reads "Update now".
- **Notes (observed 2026-11-01).** Run `$S/wd.ts click "[data-testid=update-banner] summary"`. `text=What's new` matches it too, since `text=` quotes a label with an apostrophe. `$S/wd.ts text "[data-testid=update-notes]"` reads the feed's `notes`.
- **Later (observed 2026-11-01, again 2026-11-03).** Run `$S/wd.ts click "[data-testid=update-later]"` and `$S/wd.ts gone "[data-testid=update-banner]"`. Relaunch with `$S/wd.ts end` and `$S/wd.ts session`. `$S/wd.ts wait "[data-testid=update-banner]" 30000` finds the banner again.
- **Manual check (observed 2026-12-29).** Click `[data-testid=settings-open]`, `text=Updates` and `text=Check for updates`. The installed version stays visible. A slow feed shows “Checking for updates…”. A current version shows “You're up to date”. A newer one shows “Version 9.9.9 is ready” and “Update now”. Click `text=Close`, then `[data-testid=update-later]`. The sidebar’s `.sidebar-update button` stays visible.
- **Up to date.** With the feed announcing a version no higher than the running one, relaunch. No banner shows.
- **Failed check.** An offline launch shows no banner. A manual check against an unavailable feed shows a connection error and `text=Try again`. Restore the feed and click it to check again.
- **Rejected signature.** Without the test key override, click `[data-testid=update-now]`. The alert says the app could not verify the update and offers Try again. The running binary must stay unchanged.
- **Waiting for a turn.** From the code, not a run. On a build that trusts `KEY_A`, send a request that runs for minutes, such as a part that the agent builds and slices, and click `[data-testid=update-now]` while `[data-testid=working]` shows. While the turn runs, `update-progress` reads "Waiting for <n> build(s) to finish. Then the update installs and the app restarts." with n of 1 or more. A turn that ends during the download installs without the waiting text, so send again if that happens. A turn needs an inference login, see [studio](./studio.md).
- **Working restart (observed 2026-12-29).** Use the runnable Linux replacement above. Wait for the verification log, type an unsent draft and click the sidebar’s Update once. Run `cmp "$J/scripts/new-app" src-tauri/target/debug/materialize-3d`, then check the new window for the project and draft. WebDriver loses its original session on restart.
- **Install and restart (observed 2026-11-01, again 2026-11-03).** With nothing running, click `[data-testid=update-now]`. The install writes the archive over the binary. On Linux the test archive is not a runnable app, so the restart fails and the WebDriver session ends with "session deleted because of page crash or hang". That is the expected end of the run.

## Gotchas

- A feed announcing the running version or lower gives "up to date". Only a higher version counts.
- `M3D_E2E_UPDATE_FEED` and `TAURI_CONFIG` are read by the process that `up` starts, so export them before `up`. `TAURI_CONFIG` takes effect through the build. `up` rebuilt the binary in about 10 seconds when the variable changed, in both directions **(observed 2026-11-01)**. `m3d.sh doctor` cannot tell which key the binary trusts, so use the `grep -c` check above.
- A successful install on Linux writes the archive over `src-tauri/target/debug/materialize-3d`. Delete that file before the next `up` so `cargo build` makes a real binary again. `file src-tauri/target/debug/materialize-3d` tells the two apart.
- The install closes the update gate until the restart. A send asked for during that window is refused with "An update is installing, and the app restarts when it is done. Send this again after it opens." A failed install reopens the gate. The Linux debug run cannot hold that window open, so this is confirmed from `src-tauri/src/sidecar.rs` and its tests, not live.
- The macOS release path, with a real signed archive and restart acceptance, is separate from this Linux debug recipe. See [Verify the installed Mac app](../../../../docs/verify-on-mac.md).
