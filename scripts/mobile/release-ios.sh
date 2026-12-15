#!/usr/bin/env bash
# Builds the iPhone and iPad app for the App Store in one command, on an Apple Silicon Mac that holds the Apple
# Distribution identity and the App Store profile "Materialize3D AppStore com.aojdevstudio.materialize3d.mobile".
#
#   scripts/mobile/release-ios.sh <build-number>            archive, export, and check
#   scripts/mobile/release-ios.sh <build-number> --upload   the same, then upload to App Store Connect
#
# 1. Archives the device app with that build number. The version is package.json's. Usage data goes to the PostHog
#    project that VITE_POSTHOG_KEY and VITE_POSTHOG_HOST name, so the run stops at once without them. The app's CSP
#    lets the window reach that host, and only for this build.
# 2. Exports the archive for the App Store, signed by hand with the identity and profile above.
# 3. Fails if the app's executable names a folder of the build machine: /Users/, /Volumes/, or this user's name. The
#    Rust code's panic messages hold the path of each source file, so the archive remaps the cargo, rustup, and checkout
#    folders to short neutral ones.
# 4. Only with --upload: uploads the checked IPA with altool, with API key H2JLZC2472. The issuer id comes from BWS
#    through hush, and the key file from altool's usual private_keys folder. Nothing here prints either.
#
# Output lands in dist-release/ios/<build-number>/: the archive, the export with its IPA, and a log for each step.
set -euo pipefail
set +x

die() { echo "release-ios: $*" >&2; exit 1; }
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

build=${1:-}
[[ $build =~ ^[1-9][0-9]*$ ]] || die "usage: scripts/mobile/release-ios.sh <build-number> [--upload]"
upload=false
case ${2:-} in
  '') ;;
  --upload) upload=true ;;
  *) die "unknown option ${2}" ;;
esac
[[ "$(uname -s)/$(uname -m)" == Darwin/arm64 ]] || die "run on an Apple Silicon Mac"
# Without the key, the app never asks about usage data. The host is an origin, which the CSP below takes as it is.
[[ -n ${VITE_POSTHOG_KEY:-} ]] || die "set VITE_POSTHOG_KEY to the PostHog project key the app sends usage data with"
[[ ${VITE_POSTHOG_HOST:-} =~ ^https://[A-Za-z0-9.-]+$ ]] || die "set VITE_POSTHOG_HOST to the PostHog host, an https:// address with no path"
export VITE_POSTHOG_KEY VITE_POSTHOG_HOST
# An upload needs `hush exec -n`, which hush 0.0.4 lacks. Find out before the build, not after it.
if $upload; then
  grep -q -- --no-stdin <<<"$(hush exec --help 2>/dev/null)" || die "the hush on PATH has no exec -n. Use hush 0.1.0 or newer"
fi

apple="$root/src-mobile/gen/apple"
archive="$apple/build/materialize-3d-mobile_iOS.xcarchive"
info="$apple/materialize-3d-mobile_iOS/Info.plist"
# One release at a time in a checkout, since every run uses the same archive path and the same tracked Info.plist.
mkdir -p "$root/dist-release/ios"
lock="$root/dist-release/ios/.lock"
mkdir "$lock" 2>/dev/null || die "another release runs in this checkout. If none does, remove $lock"
# A backup here means a run was cut off before it put Info.plist back, so that goes first.
backup="$root/dist-release/ios/Info.plist.before"
if [[ -f $backup ]]; then
  if ! { cp "$backup" "$info" && rm "$backup"; }; then
    rmdir "$lock"
    die "could not put back $info from $backup"
  fi
  echo "release-ios: put back $info from a run that was cut off"
fi
out="$root/dist-release/ios/$build"
# Tauri writes the build number into the tracked Info.plist. The checkout gets its own copy back however the run ends,
# from the copy this run made, and the lock goes even when that fails.
backed_up=false
finish() {
  local status=$?
  if $backed_up && ! { cp "$backup" "$info" && rm "$backup"; }; then
    echo "release-ios: could not put back $info" >&2
    status=1
  fi
  rmdir "$lock"
  exit "$status"
}
trap finish EXIT
# bash runs these traps only after the foreground step ends, so the lock is held while the archive still runs.
trap 'exit 143' TERM
trap 'exit 130' INT
rm -rf "$out"
mkdir -p "$out"
profile="Materialize3D AppStore com.aojdevstudio.materialize3d.mobile"

# Each prefix is one rustc flag, and rustc reads the flags split at spaces.
cargo_home=${CARGO_HOME:-$HOME/.cargo}
rustup_home=${RUSTUP_HOME:-$HOME/.rustup}
for folder in "$cargo_home" "$rustup_home" "$root"; do
  [[ $folder != *' '* ]] || die "the build path $folder has a space, which a rustc flag cannot hold"
done
# Only the iOS target, so build scripts and proc macros, which run on this Mac and ship nothing, keep their paths.
export CARGO_TARGET_AARCH64_APPLE_IOS_RUSTFLAGS="--remap-path-prefix=$cargo_home=/cargo --remap-path-prefix=$rustup_home=/rustup --remap-path-prefix=$root=/m3d"

# The window may reach the PostHog host of this build too. The checked-in CSP names only the app's own addresses.
csp=$(plutil -extract app.security.csp raw -o - "$root/src-mobile/tauri.conf.json")
[[ $csp == *"connect-src "* ]] || die "the CSP in src-mobile/tauri.conf.json has no connect-src"
csp=${csp/connect-src /connect-src $VITE_POSTHOG_HOST }

echo "release-ios: archiving build $build"
# An archive left by an earlier run is never exported by mistake.
rm -rf "$archive"
cp "$info" "$backup"
backed_up=true
(
  # The repo holds two Tauri apps, and `bun tauri` runs from the repo root, so it is told which one.
  cd "$root/src-mobile"
  TAURI_APP_PATH="$root/src-mobile" bun tauri ios build --no-sign --archive-only --export-method app-store-connect --ci \
    -c "{\"bundle\":{\"iOS\":{\"bundleVersion\":\"$build\"}},\"app\":{\"security\":{\"csp\":\"$csp\"}}}"
) >"$out/archive.log" 2>&1 || die "the archive failed. See $out/archive.log"
[[ -d $archive ]] || die "the archive is missing at $archive. See $out/archive.log"
mv "$archive" "$out/app.xcarchive"

echo "release-ios: exporting with $profile"
cat >"$out/ExportOptions.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>method</key><string>app-store-connect</string>
<key>teamID</key><string>8A4Y276VK7</string>
<key>signingStyle</key><string>manual</string>
<key>signingCertificate</key><string>Apple Distribution</string>
<key>provisioningProfiles</key><dict>
  <key>com.aojdevstudio.materialize3d.mobile</key><string>$profile</string>
</dict>
<key>destination</key><string>export</string>
<key>uploadSymbols</key><false/>
</dict></plist>
PLIST
xcodebuild -exportArchive -archivePath "$out/app.xcarchive" -exportOptionsPlist "$out/ExportOptions.plist" \
  -exportPath "$out/export" >"$out/export.log" 2>&1 || die "the export failed. See $out/export.log"
ipa=$(find "$out/export" -maxdepth 1 -name '*.ipa' | head -1)
[[ -n $ipa ]] || die "the export made no IPA. See $out/export.log"

echo "release-ios: checking the app"
unpacked="$out/unpacked"
unzip -q "$ipa" -d "$unpacked"
app=$(find "$unpacked/Payload" -maxdepth 1 -name '*.app' | head -1)
plist="$app/Info.plist"
[[ $(/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' "$plist") == "$build" ]] || die "the IPA's build number is not $build"
executable="$app/$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$plist")"
strings -a "$executable" >"$out/strings.txt"
failed=false
for needle in /Users/ /Volumes/ "/$(id -un)/"; do
  hits=$(grep -c -F -- "$needle" "$out/strings.txt" || true)
  echo "release-ios: $hits strings hold $needle"
  [[ $hits == 0 ]] || failed=true
done
$failed && die "the app names a folder of the build machine. See $out/strings.txt"
echo "release-ios: $ipa is ready, version $(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$plist") ($build)"

if ! $upload; then exit 0; fi
echo "release-ios: uploading"
# hush gives the issuer id to the inner shell only, which passes it to altool as an argument. It never reaches this
# script or a log.
# shellcheck disable=SC2016
hush exec -n --key APPLE_API_ISSUER_ID -- /bin/sh -c \
  'exec xcrun altool --upload-app -f "$1" -t ios --apiKey H2JLZC2472 --apiIssuer "$APPLE_API_ISSUER_ID"' sh "$ipa" \
  >"$out/upload.log" 2>&1 || die "the upload failed. See $out/upload.log"
grep -q 'UPLOAD SUCCEEDED' "$out/upload.log" || die "altool did not report a successful upload. See $out/upload.log"
echo "release-ios: uploaded build $build"
