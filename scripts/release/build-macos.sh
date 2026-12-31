#!/usr/bin/env bash
# Builds the signed, notarized Materialize 3D DMG for Apple Silicon from a clean
# checkout of a release tag, then checks it the way Gatekeeper will.
#
# Run it on an Apple Silicon Mac that holds a Developer ID Application identity
# in a dedicated keychain. Nothing here runs in pull request CI. Credentials come
# from the environment and are never printed:
#   RELEASE_KEYCHAIN            path to the keychain that holds the identity
#   RELEASE_KEYCHAIN_PASSWORD   its password
#   APPLE_API_KEY_ID            App Store Connect API key id (notarytool)
#   APPLE_API_ISSUER_ID         its issuer id
#   APPLE_API_PRIVATE_KEY       the .p8 key content
#   TAURI_SIGNING_PRIVATE_KEY           the updater's minisign private key
#   TAURI_SIGNING_PRIVATE_KEY_PASSWORD  its password
# The app also needs the usage data project, which every copy of it carries, so neither value is a secret:
#   VITE_POSTHOG_KEY            PostHog project key
#   VITE_POSTHOG_HOST           PostHog host, such as https://us.i.posthog.com
# ALLOW_UNTAGGED=1 permits a rehearsal build from a commit without the tag. Only
# a rehearsal may set TAURI_CONFIG, which changes the config built into the app
# (for example, a local update feed for an update test).
#
# RELEASE_PHASE splits the run across two Macs, so the compile can run on one that
# holds no secret:
#   all      (the default) compile, sign, notarize, and package in one run.
#   compile  needs no secret, only the two usage data values. Builds the unsigned app, checks it, and writes it with
#            the frontend build to dist-release/unsigned/, with manifest.json.
#   sign     needs the secrets, UNSIGNED_APP_DIR, the folder compile wrote, and
#            UNSIGNED_MANIFEST_SHA256, the manifest digest compile printed last. It
#            copies the folder to one only this run can write and checks the copy:
#            manifest.json hashes to that digest, names HEAD and this version, and
#            is no rehearsal build unless ALLOW_UNTAGGED=1, every check passed, and
#            every file hashes to its manifest value. Then it signs and packages that
#            copy exactly as `all` does. It never compiles.
#
# Output in dist-release/: Materialize-3D-<version>-macos-arm64.dmg with a .sha256
# file, and the update assets: Materialize-3D-<version>-macos-arm64.app.tar.gz
# (the final notarized app), its .sig and .sha256, and latest.json, the feed
# installed apps read once the release is published as Latest. The build never
# enables the e2e verification harness.
set -euo pipefail
set +x

die() { echo "release: $*" >&2; exit 1; }
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$root"

[[ "$(uname -s)/$(uname -m)" == Darwin/arm64 ]] || die "run on an Apple Silicon Mac"
phase="${RELEASE_PHASE:-all}"
case "$phase" in
  all | compile) ;;
  sign)
    [[ -n "${UNSIGNED_APP_DIR:-}" && -n "${UNSIGNED_MANIFEST_SHA256:-}" ]] \
      || die "RELEASE_PHASE=sign needs UNSIGNED_APP_DIR and UNSIGNED_MANIFEST_SHA256"
    ;;
  *) die "RELEASE_PHASE must be all, compile, or sign, not $phase" ;;
esac
if [[ "$phase" != compile ]]; then
  for var in RELEASE_KEYCHAIN RELEASE_KEYCHAIN_PASSWORD APPLE_API_KEY_ID APPLE_API_ISSUER_ID APPLE_API_PRIVATE_KEY \
    TAURI_SIGNING_PRIVATE_KEY TAURI_SIGNING_PRIVATE_KEY_PASSWORD; do
    [[ -n "${!var:-}" ]] || die "$var is not set"
  done
  # security -i has its own quoting and line parser. Reject ambiguous input and
  # keep the command below 1024 bytes rather than risk changing either argument.
  unlock_line="$(builtin printf 'unlock-keychain -p "%s" "%s"' "$RELEASE_KEYCHAIN_PASSWORD" "$RELEASE_KEYCHAIN")"
  (
    export LC_ALL=C
    for var in RELEASE_KEYCHAIN_PASSWORD RELEASE_KEYCHAIN; do
      value="${!var}"
      [[ "$value" != *[![:print:]]* && "$value" != *[\"\'\\]* ]] \
        || die "$var must use printable ASCII without quotes or backslashes for security -i"
    done
    [[ ${#unlock_line} -lt 1023 ]] \
      || die "security -i unlock command must be shorter than 1024 bytes including its newline"
  )
  [[ "$RELEASE_KEYCHAIN" != -* ]] || die "RELEASE_KEYCHAIN must not start with a dash"
  [[ -f "$RELEASE_KEYCHAIN" ]] || die "no keychain at $RELEASE_KEYCHAIN"
fi
if [[ "$phase" != sign ]]; then
  # Without them the app never asks about usage data and sends nothing.
  [[ -n "${VITE_POSTHOG_KEY:-}" ]] || die "set VITE_POSTHOG_KEY to the PostHog project key the app sends usage data with"
  [[ "${VITE_POSTHOG_HOST:-}" =~ ^https://[A-Za-z0-9.-]+$ ]] \
    || die "set VITE_POSTHOG_HOST to the PostHog host, an https:// address with no path, such as https://us.i.posthog.com"
  export VITE_POSTHOG_KEY VITE_POSTHOG_HOST
fi

# Every copy of a release fact matches its source, and the tree is exactly the tagged commit.
bun scripts/release/release-facts.ts || die "release facts differ"
version="$(bun -p "require('./package.json').version")"
conf() { bun -p "require('./src-tauri/tauri.conf.json').$1"; }
product="$(conf productName)"
identifier="$(conf identifier)"
main_binary="$(sed -n '/^\[package\]$/{n;s/^name = "\(.*\)"$/\1/p;}' src-tauri/Cargo.toml)"
sidecar_binary="$(basename "$(conf 'bundle.externalBin[0]')")"
# The Blender engine's server and bridge, which ship beside the sidecar.
read -r -a helpers <<<"$(conf "bundle.externalBin.slice(1).map((p) => p.split('/').pop()).join(' ')")"
[[ -n "$main_binary" ]] || die "cannot read the package name from src-tauri/Cargo.toml"
[[ -z "$(git status --porcelain)" ]] || die "working tree is not clean"
if [[ "${ALLOW_UNTAGGED:-}" != 1 ]]; then
  [[ "$(git rev-parse HEAD)" == "$(git rev-parse -q --verify "refs/tags/v$version^{commit}" || true)" ]] \
    || die "HEAD is not tag v$version"
fi
commit="$(git rev-parse HEAD)"
if [[ -n "${TAURI_CONFIG:-}" && "${ALLOW_UNTAGGED:-}" != 1 ]]; then
  die "TAURI_CONFIG is set: a release builds tauri.conf.json exactly as committed"
fi

if [[ "$phase" != compile ]]; then
  # The release keychain is unlocked for this shell's security session only. A
  # keychain that sits on the user's search list while locked in the desktop
  # session makes other apps raise unlock prompts, but codesign finds identities
  # only through that list. So each codesign call appends the keychain to the
  # list for the seconds it runs, and the caller's list is restored right after.
  original_list="$(security list-keychains -d user)"
  original_keychains=()
  while IFS= read -r line; do
    line="${line#"${line%%[![:space:]]*}"}"; line="${line#\"}"; line="${line%\"}"
    [[ -n "$line" ]] && original_keychains+=("$line")
  done <<<"$original_list"
  workdir="$(mktemp -d "${TMPDIR:-/tmp}/m3d-release.XXXXXX")"
  # Every step runs even when an earlier one fails, and each failure is reported
  # and fails the build: a release keychain left on the search list or unlocked,
  # or an API key left on disk, must not pass as a successful run.
  cleanup() {
    local rc=$? failed=0 now
    if ! security list-keychains -d user -s "${original_keychains[@]}" >/dev/null 2>&1; then
      echo "release: cleanup could not restore the keychain search list" >&2
      failed=1
    elif ! now="$(security list-keychains -d user 2>/dev/null)"; then
      echo "release: cleanup could not read back the keychain search list" >&2
      failed=1
    elif [[ "$now" != "$original_list" ]]; then
      echo "release: the keychain search list differs from the one the run started with" >&2
      failed=1
    fi
    if ! security lock-keychain "$RELEASE_KEYCHAIN" >/dev/null 2>&1; then
      echo "release: cleanup could not lock $RELEASE_KEYCHAIN" >&2
      failed=1
    fi
    if ! rm -rf "$workdir" || [[ -e "$workdir" ]]; then
      echo "release: cleanup could not delete $workdir, which holds the API key" >&2
      failed=1
    fi
    if [[ "$failed" == 1 && "$rc" == 0 ]]; then rc=1; fi
    exit "$rc"
  }
  trap cleanup EXIT
  # security -i can echo its input on either output stream, including on failure.
  builtin printf '%s\n' "$unlock_line" \
    | security -i >/dev/null 2>&1 || {
      rc=$?
      echo "release: keychain unlock failed (status $rc)" >&2
      exit "$rc"
    }
  identity="$(security find-identity -v -p codesigning "$RELEASE_KEYCHAIN" \
    | awk -F'"' '/Developer ID Application/ { print $2; exit }')"
  [[ -n "$identity" ]] || die "no Developer ID Application identity in $RELEASE_KEYCHAIN"
  team="$(sed -E 's/.*\(([A-Z0-9]{10})\)$/\1/' <<<"$identity")"
  sign() {
    local rc=0
    security list-keychains -d user -s "${original_keychains[@]}" "$RELEASE_KEYCHAIN"
    codesign --force --timestamp --keychain "$RELEASE_KEYCHAIN" --sign "$identity" "$@" || rc=$?
    security list-keychains -d user -s "${original_keychains[@]}"
    return "$rc"
  }

  keyfile="$workdir/AuthKey.p8"
  ( umask 077 && printf '%s\n' "$APPLE_API_PRIVATE_KEY" > "$keyfile" )
  notarize() {
    xcrun notarytool submit "$1" --key "$keyfile" --key-id "$APPLE_API_KEY_ID" --issuer "$APPLE_API_ISSUER_ID" --wait \
      | tee "$workdir/notary.txt"
    grep -q "status: Accepted" "$workdir/notary.txt" || die "notarization of $1 was not accepted"
  }
else
  # Compile holds no secret, so its temporary folder needs only removing.
  workdir="$(mktemp -d "${TMPDIR:-/tmp}/m3d-release.XXXXXX")"
  trap 'rm -rf "$workdir"' EXIT
fi

# Tauri builds the app bundle; this script signs, notarizes, and packages it.
target="${CARGO_TARGET_DIR:-$root/src-tauri/target}"
# Sign never builds here, so it leaves the local cargo bundle folder alone.
[[ "$phase" == sign ]] || rm -rf "$target/release/bundle"
bun install --frozen-lockfile
app="$target/release/bundle/macos/$product.app"
if [[ "$phase" == sign ]]; then
  # The app another Mac compiled. The run copies it to a folder only it can write,
  # checks that copy, and signs only that copy, so nothing changes it after the
  # check. The frontend build goes back to dist/, where the e2e harness check
  # below reads it.
  verified="$(mktemp -d "$workdir/unsigned.XXXXXX")"
  chmod 700 "$verified"
  ditto "$UNSIGNED_APP_DIR" "$verified"
  # --no-env-file: a stray .env must never set ALLOW_UNTAGGED and let a live sign take a rehearsal build.
  bun --no-env-file scripts/release/unsigned-manifest.ts verify "$verified" "$commit" "$version" "$UNSIGNED_MANIFEST_SHA256" \
    || die "$UNSIGNED_APP_DIR does not hold the build of $commit"
  app="$verified/$product.app"
  rm -rf "$root/dist"
  ditto "$verified/frontend" "$root/dist"
else
  # The updater key signs only the finished archive below, so the app build never sees it.
  RUSTFLAGS="--remap-path-prefix=$HOME=~" env -u VITE_M3D_E2E -u APPLE_SIGNING_IDENTITY \
    -u TAURI_SIGNING_PRIVATE_KEY -u TAURI_SIGNING_PRIVATE_KEY_PASSWORD bun tauri build --bundles app
  grep -rqF -- "$VITE_POSTHOG_KEY" "$root/dist" || die "the frontend build does not carry the usage data project key"
fi
bin="$app/Contents/MacOS/$main_binary"
sidecar="$app/Contents/MacOS/$sidecar_binary"

if [[ "$phase" == compile ]]; then
  # The checks that need this Mac's own build and paths: no e2e harness in the
  # frontend build or either executable, and neither executable embeds this
  # Mac's home or checkout path. Sign runs both again on the signed app.
  bun scripts/release/check-no-e2e-harness.ts "$app" || die "the build carries the e2e harness"
  for exe in "$bin" "$sidecar"; do
    strings "$exe" > "$workdir/strings.txt"
    for path in "$HOME" "$root"; do
      if grep -qF "$path" "$workdir/strings.txt"; then die "$exe embeds the build machine's path $path"; fi
    done
  done
  unsigned="$root/dist-release/unsigned"
  rm -rf "$unsigned"
  mkdir -p "$unsigned"
  ditto "$app" "$unsigned/$product.app"
  ditto "$root/dist" "$unsigned/frontend"
  echo "release: unsigned app $unsigned/$product.app"
  echo "release: commit $commit"
  # Its last line is the manifest digest, which the sign phase needs.
  bun --no-env-file scripts/release/unsigned-manifest.ts write "$unsigned" "$commit" "$version"
  exit 0
fi

echo "release: signing and notarizing the app"
# Inside out: the sidecar gets its own signature with the JIT entitlement, and
# the Blender engine's server and bridge their own with no entitlement, then the
# app's signature seals them with the rest of the bundle. One notarization covers
# all, and the staple on the app covers them, which as bare files could not carry
# their own.
for helper in "${helpers[@]}"; do
  sign --options runtime "$app/Contents/MacOS/$helper"
done
sign --options runtime --identifier "$identifier.sidecar" \
  --entitlements sidecar/entitlements.plist "$sidecar"
sign --options runtime "$app"
ditto -c -k --keepParent "$app" "$workdir/app.zip"
notarize "$workdir/app.zip"
xcrun stapler staple "$app"

echo "release: checking the app"
codesign --verify --deep --strict "$app"
details="$(codesign -dv --verbose=4 "$app" 2>&1)"
grep -q "^TeamIdentifier=$team$" <<<"$details" || die "app is not signed by team $team"
grep -q "flags=.*runtime" <<<"$details" || die "hardened runtime is off"
xcrun stapler validate "$app"
spctl --assess --type execute "$app"
[[ "$(lipo -archs "$bin")" == arm64 ]] || die "binary is not arm64-only"
plist="$app/Contents/Info.plist"
[[ "$(plutil -extract CFBundleShortVersionString raw "$plist")" == "$version" ]] || die "Info.plist version is not $version"
bun scripts/release/check-no-e2e-harness.ts "$app" || die "the build carries the e2e harness"
# grep reads a saved copy: piping strings into grep -q would fail on SIGPIPE
# under pipefail exactly when a match is found.
for exe in "$bin" "$sidecar"; do
  strings "$exe" > "$workdir/strings.txt"
  if grep -qF "$HOME" "$workdir/strings.txt"; then die "$exe embeds the build machine's home path"; fi
done
scripts/release/check-app-bundle.sh "$app" "$team"

# The update archive holds the app exactly as notarized and stapled above. Its
# minisign signature is what installed apps check before they replace
# themselves, and it binds the version, which tauri.conf.json requires.
echo "release: building and signing the update archive"
out="$root/dist-release"
mkdir -p "$out"
archive_name="Materialize-3D-$version-macos-arm64.app.tar.gz"
archive="$out/$archive_name"
rm -f "$archive" "$archive.sig" "$archive.sha256" "$out/latest.json"
COPYFILE_DISABLE=1 tar --no-mac-metadata --no-xattrs --no-acls --no-fflags -czf "$archive" \
  -C "$(dirname "$app")" "$(basename "$app")"
unpacked="$workdir/unpacked"
mkdir -p "$unpacked"
tar -xzf "$archive" -C "$unpacked"
codesign --verify --deep --strict "$unpacked/$product.app"
xcrun stapler validate "$unpacked/$product.app"
scripts/release/check-app-bundle.sh "$unpacked/$product.app" "$team"
bun tauri signer sign --app-version "$version" "$archive" >/dev/null || die "signing the update archive failed"
[[ -s "$archive.sig" ]] || die "the updater signer wrote no signature"
# A signature from any key but the one tauri.conf.json trusts would make every
# installed app refuse this update, so the key ids must match.
key_id() { base64 -d <<<"$1" | sed -n 2p | base64 -d | head -c 10 | tail -c 8 | xxd -p; }
trusted="$(key_id "$(bun -p "require('./src-tauri/tauri.conf.json').plugins.updater.pubkey")")"
[[ -n "$trusted" && "$(key_id "$(cat "$archive.sig")")" == "$trusted" ]] \
  || die "the update archive is not signed by the key in tauri.conf.json"
UPDATE_VERSION="$version" UPDATE_SIGNATURE="$(cat "$archive.sig")" \
  UPDATE_URL="https://github.com/AojdevStudio/materialize-3d/releases/download/v$version/$archive_name" \
  UPDATE_DATE="$(date -u +%Y-%m-%dT%H:%M:%SZ)" bun scripts/release/latest-json.ts > "$out/latest.json"
( cd "$out" && shasum -a 256 "$archive_name" > "$archive_name.sha256" )

echo "release: building, signing, and notarizing the DMG"
stage="$workdir/dmg"
mkdir -p "$stage"
ditto "$app" "$stage/$product.app"
ln -s /Applications "$stage/Applications"
dmg="$workdir/$product.dmg"
hdiutil create -volname "$product" -srcfolder "$stage" -fs HFS+ -format UDZO -ov "$dmg" >/dev/null
sign "$dmg"
notarize "$dmg"
xcrun stapler staple "$dmg"
xcrun stapler validate "$dmg"
spctl --assess --type open --context context:primary-signature "$dmg"

name="Materialize-3D-$version-macos-arm64.dmg"
cp "$dmg" "$out/$name"
( cd "$out" && shasum -a 256 "$name" > "$name.sha256" )
echo "release: $out/$name"
echo "release: commit $commit"
echo "release: signed by $identity"
cat "$out/$name.sha256"
echo "release: update assets $out/latest.json, $archive_name and its .sig"
cat "$out/$archive_name.sha256"
