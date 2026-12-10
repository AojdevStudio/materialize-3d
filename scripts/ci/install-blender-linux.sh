#!/usr/bin/env bash
# Installs the pinned Blender into the runner's tool cache, for the Blender engine's real-Blender test, and exports
# M3D_TEST_BLENDER, which turns that test on. Idempotent: a verified install is reused. The tarball is kept in
# BLENDER_DOWNLOADS, which the workflow caches, so a run with a warm cache downloads nothing. The system libraries
# Blender loads come from scripts/ci/install-tauri-libs.sh, which the Linux job runs first.
set -euo pipefail

version=5.2.3
series=5.2
sha256=78486c018b4443efe5e75ab54c290ed8c15abafd249b862c2c9ce2530a918eec
asset=blender-${version}-linux-x64.tar.xz
# Blender's own server first, then a mirror. Every copy must have the pinned sha256.
sources=(https://download.blender.org/release https://ftp.nluug.nl/pub/graphics/blender/release)
downloads="${BLENDER_DOWNLOADS:?}"
root="${RUNNER_TOOL_CACHE:?}/blender/${version}"
blender="${root}/blender-${version}-linux-x64/blender"

if [[ ! -x "$blender" ]]; then
  mkdir -p "$downloads"
  tarball="${downloads}/${asset}"
  if ! echo "${sha256}  ${tarball}" | sha256sum -c --status - 2>/dev/null; then
    rm -f "$tarball"
    for source in "${sources[@]}"; do
      curl -fsSL --retry 3 -o "$tarball" "${source}/Blender${series}/${asset}" && break
      echo "no ${asset} from ${source}" >&2
    done
    echo "${sha256}  ${tarball}" | sha256sum -c -
  fi
  rm -rf "$root" && mkdir -p "$root"
  tar -xJf "$tarball" -C "$root"
fi

# Read the whole version text first: grep -q exits at the first match, and the SIGPIPE that leaves Blender with
# would fail this step under pipefail.
said="$("$blender" --version 2>&1)"
grep -q "^Blender ${version}" <<<"$said"
echo "M3D_TEST_BLENDER=${blender}" >> "${GITHUB_ENV:?}"
