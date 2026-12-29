#!/usr/bin/env bash
# Installs the validated Bambu Studio CLI into the runner's tool cache and
# exports BAMBU_STUDIO_CLI for later steps. Idempotent: a verified install is
# reused. The AppImage is extracted, so FUSE is not needed, but the CLI still
# loads system libraries. scripts/ci/install-tauri-libs.sh installs them, and
# the Linux job runs it first.
set -euo pipefail

version=02.09.02.65
asset=BambuStudio_ubuntu24.04-v${version}-20261208142859.AppImage
sha256=7a94fed5e851157dd6ec18877a7657dd6d6407284c592736d3144555ed5bc04c
root="${RUNNER_TOOL_CACHE:?}/bambu-studio/${version}"
cli="${root}/squashfs-root/AppRun"

if [[ ! -x "$cli" ]]; then
  rm -rf "$root" && mkdir -p "$root" && cd "$root"
  curl -fsSL -o bambu.AppImage "https://github.com/bambulab/BambuStudio/releases/download/v${version}/${asset}"
  echo "${sha256}  bambu.AppImage" | sha256sum -c -
  chmod +x bambu.AppImage
  ./bambu.AppImage --appimage-extract >/dev/null
  rm bambu.AppImage
fi

# Read the whole help text first: grep -q exits at the first match, and the
# SIGPIPE that leaves Bambu Studio with would fail this step under pipefail.
help="$("$cli" --help 2>&1)"
grep -q "BambuStudio-${version}" <<<"$help"
echo "BAMBU_STUDIO_CLI=${cli}" >> "${GITHUB_ENV:?}"
