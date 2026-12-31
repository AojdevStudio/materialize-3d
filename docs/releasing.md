# Release Materialize 3D for macOS

Releases are built on an Apple Silicon Mac by `scripts/release/build-macos.sh`, outside GitHub Actions. Signing and notarization credentials never reach a pull request job.

The commands below describe the release procedure. They do not report a completed build or acceptance run.

## The weekly release train

A release train runs [Steps](#steps) 1 to 7 with no person. It is the Swamp workflow `m3d-release` in `AojdevStudio/materialize-3d-meta` (`swamp/workflows/workflow-m3d-release.yaml`, documented in `swamp/README.md` there). `swamp serve` on the Mac mini runs it every Tuesday at 10:00 America/Chicago. Ossie approved weekly, fully automatic publishing on 2026-12-12. The steps below stay the procedure for a release a person cuts, and the train follows them.

What a run does:

1. It decides the week. Before a release is tagged, the run skips when required CI on `main` is red, or when nothing user-facing landed since the Latest release. A `feat`, `fix`, or `perf` commit is user-facing only when it changes a file built into the app: `src/`, `src-tauri/`, or `sidecar/` (tests excluded), `index.html`, or `vite.config.ts`. Any `feat` makes a minor bump. Otherwise it is a patch. Once the tag exists, a red `main` no longer pauses the release, because the build comes from the tag, whose CI was green.
2. It opens the bump PR `chore(release): v<version>` with `docs/releases/v<version>.md` written from the commit subjects between the Latest tag and the bump. It merges the PR once the required checks and the review bot pass.
3. It tags the bump commit and builds the tag with `build-macos.sh`. It runs the [installed GUI checklist](verify-on-mac.md) on that exact DMG. A headless agent drives the installed app in a fresh test HOME, and the step checks the agent's record of every case itself.
4. It publishes only when the build record names the tag's commit, the acceptance record passes for the built DMG's SHA-256, and all four update files match the hashes the build recorded. It creates the release with `--latest=false` and checks the four published files byte for byte (step 6). Then it marks the release Latest and checks that the Latest feed serves the new `latest.json`.
5. It opens the site PR (step 7) with the version, the DMG SHA-256, and the Bambu Studio build and minimum macOS read from the tag. It merges the PR once its checks and the review bot pass.
6. It stores the acceptance record and the published-download proof in `cycles/release-train/release-v<version>/` of the meta repo. It writes one line per run on the meta repo's "Release train log" issue. In the meta repo's `swamp/` folder, `swamp workflow history search --workflow m3d-release` lists every run, and `swamp workflow history get <run-id>` shows each step of one run. `swamp workflow history get m3d-release` shows only the latest run.

Every step checks whether it already finished for the planned version, so a rerun after any stop resumes where it stopped. It never tags, publishes, or opens a PR twice. The planned version comes from the Latest release, `main`'s `package.json`, and the train's own bump PR and markers, never from the newest git tag.

The train changes only the release it created. On a rerun it finishes that release's upload, and it marks that release Latest. When the Latest feed does not serve the new version within 10 minutes, it marks the previous release Latest again and stops. It never deletes a tag or a release, and it never edits a release it did not create.

These cases stop the train every week until a person acts, and `swamp/README.md` in the meta repo says what to do:

- a rollback, or a rollback that started and did not finish
- a recorded acceptance failure
- a closed, unmerged train bump PR or site PR
- a release or tag for the planned version that the train did not create

An acceptance run that stops without a verdict is retried the next week.

The [required software acceptance record](#required-software-acceptance-record) gates a train release exactly as it gates a release a person cuts. The train meets each item this way:

- **Quarantine.** The DMG is built on this Mac and never downloaded, so it has no quarantine attribute. As the checklist allows, the record states that no macOS confirmation appeared and that this Mac built the DMG. A person who cuts a release here gets the same result.
- **Recording.** The record keeps a watchable video of the Materialize 3D window and of the Bambu Studio window, each recorded by window, not by display. Other apps' windows and notifications cannot appear in it.
- **No print.** Bambu Studio ignores the test HOME and sees the console account's signed-in account and printer. The agent's brief forbids every print and send control, and the step checks that the Bambu Studio printer bindings did not change. That is a rule and a check, not a technical block.

A rehearsal runs the same workflow with `--input mode=rehearse --input version=<version>`. It builds with `ALLOW_UNTAGGED=1` from a local bump commit and runs the full acceptance. It pushes no tag, creates no release, and opens no PR.

## What you need

- An Apple Silicon Mac on macOS 26.0 or later with Xcode command line tools, Bun, and Rust.
- A keychain that holds a Developer ID Application identity, and its password.
- An App Store Connect API key for `notarytool`: key id, issuer id, and the `.p8` content.
- The updater signing key: BWS secrets `MATERIALIZE3D_TAURI_UPDATER_PRIVATE_KEY` and `MATERIALIZE3D_TAURI_UPDATER_KEY_PASSWORD`. The build reads them as `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`. Its public key is `plugins.updater.pubkey` in `src-tauri/tauri.conf.json`. This minisign key is separate from the Developer ID certificate. Never generate a new one for a release: installed apps accept only updates signed by the key they were built with.

- The usage data project's key and host, `VITE_POSTHOG_KEY` (BWS `MATERIALIZE_3D_POSTHOG_PROJECT_KEY`) and `VITE_POSTHOG_HOST` (`https://us.i.posthog.com`), the same project as the iPhone app. Every copy of the app carries both, so neither is a secret. The build stops without them, because such an app never asks about usage data and counts nothing.

### Release keychain input limits

`build-macos.sh` requires nonempty `RELEASE_KEYCHAIN` and `RELEASE_KEYCHAIN_PASSWORD`. Both values must contain only printable ASCII, with no single quotes, double quotes, or backslashes. The keychain path must not start with a dash and must name an existing file.

The script passes the unlock command to `security -i` on standard input. The complete command, including its quoting, spaces, and final newline, must be shorter than 1024 bytes. Preflight rejects unsupported characters, an overlong command, or a leading dash without printing the input values. Unlock failures report only the exit status.

Do not rotate or rewrite user credentials to satisfy these limits. If existing credentials cannot meet them, record the unmet prerequisite and stop the release build.

## Steps

1. Set the version in `package.json` and `src-tauri/Cargo.toml`. `src-tauri/tauri.conf.json` reads it from `package.json`. Update only the root `materialize-3d` package entry in `src-tauri/Cargo.lock`. Keep dependency versions unchanged. Leave `site/src/release.ts` for step 7, because the site offers the last published release. Run `bun scripts/release/release-facts.ts --published`. It fails when any copy of a release fact differs from its source, or when the site does not describe the release GitHub marks Latest, which means step 7 of the last release was missed. The site's version, DMG, Bambu Studio build, and minimum macOS are checked against that release and the source at its tag, not against `main`. Fix that first, before you tag. CI runs the check without `--published`. Prepare `docs/releases/v<version>.md` with source capabilities and publication requirements, then land the version change through a pull request. Keep the final source commit, DMG checksum, and measured acceptance results out of tracked source. They go in the release body and in the acceptance record in the meta repo (step 5).
2. Tag the merged commit on `main` and push the tag:

   ```bash
   git switch main && git pull --ff-only
   V="$(jq -r .version package.json)"
   git tag "v$V" && git push origin "v$V"
   ```

3. In a clean checkout of the tag, have the authorized secret source inject the existing credentials into the shell environment. Set `RELEASE_KEYCHAIN` to the existing release keychain path. Do not type secret values into commands, enable shell tracing, or print the environment. With those values already supplied, export the variable names and run the script:

   ```bash
   set +x
   unset ALLOW_UNTAGGED
   export RELEASE_KEYCHAIN RELEASE_KEYCHAIN_PASSWORD
   export APPLE_API_KEY_ID APPLE_API_ISSUER_ID APPLE_API_PRIVATE_KEY
   export TAURI_SIGNING_PRIVATE_KEY TAURI_SIGNING_PRIVATE_KEY_PASSWORD
   export VITE_POSTHOG_KEY VITE_POSTHOG_HOST
   scripts/release/build-macos.sh
   ```

   With `ALLOW_UNTAGGED` unset, the script refuses a dirty tree, an untagged commit, mismatched versions, or a `TAURI_CONFIG` override. Never use the rehearsal override for the final build. It signs the sidecar first, with the hardened runtime and the JIT entitlement, then the app around it, and notarizes and staples both the app and the DMG. The app's staple covers the sidecar. Then it checks Gatekeeper acceptance, the architecture, and the absence of build-machine paths in both executables. It runs `scripts/release/check-no-e2e-harness.ts`, the same check CI runs, which refuses every `M3D_E2E_*` name the Rust source reads in either executable and every scripted-dialog global in the frontend build. It runs `scripts/release/check-app-bundle.sh`: the exact file list of the app bundle, the minimum macOS from `tauri.conf.json`, and the sidecar's signature and its only entitlement. It writes `dist-release/Materialize-3D-<version>-macos-arm64.dmg` and a `.sha256` file.

   The script also writes the update assets from the same stapled app, after the bundle check and before the DMG:

   - `Materialize-3D-<version>-macos-arm64.app.tar.gz`, the update archive. The script unpacks it and checks the signature, the staple, and the bundle file list again.
   - `Materialize-3D-<version>-macos-arm64.app.tar.gz.sig`, its minisign signature, bound to the version. The script stops when the signature's key id differs from the public key in `tauri.conf.json`.
   - `Materialize-3D-<version>-macos-arm64.app.tar.gz.sha256`.
   - `latest.json`, the update feed: version, notes, date, signature, and the archive's download URL on the `v<version>` release. `scripts/release/latest-json.ts` writes it and holds the update banner's notes.

   The script stops when either updater secret is missing or signing fails.

   The compile can run on a different Mac from the one that holds the keys. On the compile Mac, `RELEASE_PHASE=compile` needs no secret, only the usage data project's key and host. It runs the same preflight without the keychain checks, builds the app, checks the frontend build and both executables for the e2e harness and for that Mac's home and checkout paths, and writes `dist-release/unsigned/` with the app, the frontend build, and `manifest.json`. The caller sets the compile's priority and job count. The release train runs it at `nice -n 19` with `CARGO_BUILD_JOBS=4`. The manifest holds the commit, the version, the build mode (whether `ALLOW_UNTAGGED=1` or `TAURI_CONFIG` was set), the host, the rustc, cargo, bun, and SDK versions, the check results, and the SHA-256 and permission bits of every file. The compile's last output line is the SHA-256 of `manifest.json`. Copy the folder to the signing Mac, and carry that line apart from it. There, `RELEASE_PHASE=sign UNSIGNED_APP_DIR=<folder> UNSIGNED_MANIFEST_SHA256=<digest>` with the secrets copies the folder to one only that run can write, and checks and signs only the copy. It refuses unless `manifest.json` hashes to the digest, names `HEAD` and this version, and is no rehearsal build (unless the sign also runs with `ALLOW_UNTAGGED=1`), every check passed, and every file hashes to its manifest value with none extra or missing. The model in `scripts/release/flow/SignOnly.tla` proves this order signs only the checked build. Then it signs, notarizes, checks, and packages the app exactly as above, and it never compiles. Without `RELEASE_PHASE`, the script does both in one run.

4. Run the [installed GUI checklist](verify-on-mac.md) on that exact DMG. Keep the sliced 3MF and its hash, the Bambu Studio P2S 0.4 mm proof, and the GUI recording.
5. Complete the required software acceptance record below. Store it, its evidence, and the build's `.sha256` files in the meta repo's cycle folder, `cycles/<cycle>/release-v<version>/` in `AojdevStudio/materialize-3d-meta`, not on the release. Then write the release body, `dist-release/release-notes-short.md`. A visitor must see at once which file to download, so the body stays short and the full notes stay in `docs/releases/v<version>.md`, linked from the body. Put the exact tagged source commit and the final DMG checksum only in the body's collapsed part and in the record. Do not edit tracked notes to insert them. Keep shared release tags unchanged. If source or packaging changes, build and test a new candidate. Required software checks and release approval gate publication.

   The body has this shape, copied from the v0.3.1 release:

   ```markdown
   ## Download

   ### [⬇ Download Materialize 3D for Mac](https://github.com/AojdevStudio/materialize-3d/releases/download/v<version>/Materialize-3D-<version>-macos-arm64.dmg)

   For Macs with Apple Silicon (M1 or newer) on macOS 26.0 or later.

   Open the file, then drag Materialize 3D into Applications. <one line on what the first launch does>

   ## What's new in <version>

   - <the change most people notice>
   - <the second>
   - <the third>

   <one line for each earlier version that reads the update banner, as v0.3.1 does for 0.3.0 and 0.2.2>

   [Full release notes](https://github.com/AojdevStudio/materialize-3d/blob/v<version>/docs/releases/v<version>.md)

   <details>
   <summary>The other files below</summary>

   You only need the Mac download above. The other files are for the app's automatic updates and for the source code.

   DMG SHA-256: `<full SHA-256 of the DMG>`
   Signed and notarized by Apple. Built from commit `<short commit of the tag>`.
   </details>
   ```

   After they pass, publish only the DMG and the three update files. Never upload the `.sha256` files, the acceptance record, or its evidence. Each file gets a label with gh's `file#label` form, so the release page says which one to download. Run this from the tag's checkout:

   ```bash
   V="$(jq -r .version package.json)"
   gh release create "v$V" --verify-tag --title "Materialize 3D $V" --notes-file dist-release/release-notes-short.md \
     "dist-release/Materialize-3D-$V-macos-arm64.dmg#Materialize-3D-$V-mac.dmg  (download this one)" \
     "dist-release/latest.json#latest.json  (for automatic updates, skip)" \
     "dist-release/Materialize-3D-$V-macos-arm64.app.tar.gz#updater-archive.tar.gz  (for automatic updates, skip)" \
     "dist-release/Materialize-3D-$V-macos-arm64.app.tar.gz.sig#updater-signature.sig  (for automatic updates, skip)"
   ```

   A label changes only what the page shows. The files keep the names the build wrote. Never rename them, because `latest.json` and installed apps fetch them by those names.

   Publishing a release as **Latest** is what updates installed apps. Each installed app reads `https://github.com/AojdevStudio/materialize-3d/releases/latest/download/latest.json` at launch, and offers the update when that version is newer than its own. A draft or a prerelease never reaches installed apps. To hold a release back, publish it as a draft or prerelease, or leave the earlier release marked Latest until the download check below passes.

   The first release that contains the updater must still be installed by hand from its DMG. Only later releases arrive as updates.

6. Download the published files from the actual release. The release must hold exactly four files, with the labels above. Compare the downloaded DMG's full SHA-256 with the build's `.sha256` file and with the DMG SHA-256 in the release body. Compare the downloaded archive's full SHA-256 with its build checksum. Compare the downloaded `latest.json` and `.sig` byte for byte with the files in `dist-release/`. Then confirm that the Latest feed URL serves the same `latest.json`. `diff` prints nothing only when the release holds exactly the four files with these labels. Stop on any mismatch, missing file, or extra file. Store this published-download proof with the acceptance record in the meta repo.

   ```bash
   V="$(jq -r .version package.json)"
   gh release view "v$V" -R AojdevStudio/materialize-3d --json assets --jq '.assets[] | "\(.name) | \(.label)"' | sort > assets.txt
   sort > expected.txt <<EOF
   latest.json | latest.json  (for automatic updates, skip)
   Materialize-3D-$V-macos-arm64.app.tar.gz | updater-archive.tar.gz  (for automatic updates, skip)
   Materialize-3D-$V-macos-arm64.app.tar.gz.sig | updater-signature.sig  (for automatic updates, skip)
   Materialize-3D-$V-macos-arm64.dmg | Materialize-3D-$V-mac.dmg  (download this one)
   EOF
   diff expected.txt assets.txt && rm expected.txt assets.txt
   mkdir -p dist-release/published && cd dist-release/published
   gh release download "v$V" -R AojdevStudio/materialize-3d
   shasum -a 256 "Materialize-3D-$V-macos-arm64.dmg"
   cat "../Materialize-3D-$V-macos-arm64.dmg.sha256"
   gh release view "v$V" -R AojdevStudio/materialize-3d --json body --jq .body | grep 'DMG SHA-256'
   shasum -a 256 "Materialize-3D-$V-macos-arm64.app.tar.gz"
   cat "../Materialize-3D-$V-macos-arm64.app.tar.gz.sha256"
   cmp latest.json ../latest.json
   cmp "Materialize-3D-$V-macos-arm64.app.tar.gz.sig" "../Materialize-3D-$V-macos-arm64.app.tar.gz.sig"
   curl -fsSL https://github.com/AojdevStudio/materialize-3d/releases/latest/download/latest.json | cmp - ../latest.json
   ```

   The last command passes only after the release is published as Latest.

7. Point the site at the published release. In `site/src/release.ts`, set `version` to the new version and `sha256` to the DMG SHA-256 from the release body. If the release changed the Bambu Studio build or the minimum macOS, also set `bambuStudio` and `minimumMacOS` there, and the Bambu Studio build in `site/index.html` and `docs/install-macos.md`. Then run:

   ```bash
   bun scripts/release/release-facts.ts --published
   ```

   It fails until the site describes the release GitHub marks Latest. Land the change through a pull request. A merge to `main` deploys the site, so merge it only after step 6 passes.

## Required software acceptance record

The completed record is a publication gate. Store it in the meta repo's cycle folder, `cycles/<cycle>/release-v<version>/`, with its recordings, screenshots, and logs. It never goes on the release. Keep it outside tracked source so recording the final bytes cannot change their source commit. Do not publish with missing or failed required software checks. A rehearsal result cannot replace a final tagged DMG test.

Record the exact source tag and commit, DMG filename and full SHA-256, and installed bundle version. Identify each machine, macOS version, chip, isolation option, effective HOME and `PATH`, and whether that machine built the DMG.

Include every result required by the [installed GUI checklist](verify-on-mac.md): the provider and model, the prompt and its follow-ups, the sliced 3MF's path and full SHA-256, Bambu Studio 02.09.02.65 P2S 0.4 mm proof, and each persistence, interruption, failure, and recovery result. Report failures and unrun checks with reasons. State all remaining limits.

## Complete installed GUI acceptance

Follow [Verify the installed Mac app](verify-on-mac.md) on the built DMG. Its native verification section covers the signed CuaDriver route exercised on the mini. Use real input and native dialogs. Record a missing tool or permission as an unmet prerequisite rather than substituting the debug e2e endpoint.

A fresh standard account logged into a desktop is the strongest GUI isolation option. An isolated HOME and test keychain under an existing console login are a separate option. Label the GUI evidence with the option used. Neither an isolated HOME nor a fresh account proves an independent-machine test. Both GUI options require fresh app data, only the system `PATH`, and no checkout runtime dependencies.

`.agents/skills/verify-materialize-3d/scripts/mac.ts` launches an e2e debug bundle, not the release installed from the DMG.
