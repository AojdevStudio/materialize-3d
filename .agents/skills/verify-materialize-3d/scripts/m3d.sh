#!/usr/bin/env bash
# Lifecycle for one Materialize 3D verification run on a Linux host with Xvfb,
# tauri-driver, and WebKitWebDriver (the Linux host). Drive the app with wd.ts.
#
#   m3d.sh up              build, start Xvfb + Vite + tauri-driver, print the run dir
#   m3d.sh doctor          read-only health check of the active run
#   m3d.sh close-inspector close the docked WebKit inspector (needs a wd.ts session)
#   m3d.sh file-dialog <abs-path>  answer the open native "Open File" or "Save File" dialog with <abs-path>
#   m3d.sh record start    start an ffmpeg x11grab of the run's display
#   m3d.sh record stop     stop it; the MP4 lands in <run>/evidence/
#   m3d.sh down            stop everything this run started, delete scratch state, keep evidence
#
# Env: M3D_RUNS (default ~/m3d-verify), M3D_DISPLAY (reuse an existing X display
# such as :99 to watch over VNC; default starts a private Xvfb).
set -euo pipefail

ROOT=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
RUNS=${M3D_RUNS:-$HOME/m3d-verify}
CURRENT=$RUNS/current
DRIVER_PORT=4444
NATIVE_PORT=4445
SCREEN=1600x1000

die() { echo "m3d: $*" >&2; exit 1; }
port_busy() { ss -ltnH "sport = :$1" | grep -q .; }
pid_of() { cat "$CURRENT/pids/$1" 2>/dev/null || true; }
alive() { [[ -n "$1" ]] && kill -0 "$1" 2>/dev/null; }

# The Vite port, bundle id, and binary come from the app's own config. `up` reads
# them after its tool check, so a host without jq still gets the one-line refusal.
app_facts() {
  local conf=$ROOT/src-tauri/tauri.conf.json dev_url name
  dev_url=$(jq -r .build.devUrl "$conf")
  [[ $dev_url =~ :([0-9]+)/?$ ]] || die "cannot read the port from devUrl $dev_url in $conf"
  VITE_PORT=${BASH_REMATCH[1]}
  IDENTIFIER=$(jq -r .identifier "$conf")
  # The app is the package's default-run binary. The crate also builds the bake-off's slicer, so the first binary is
  # not always the app.
  name=$(cargo metadata --no-deps --format-version 1 --manifest-path "$ROOT/src-tauri/Cargo.toml" \
    | jq -r '.packages[0] as $p | ($p.default_run // ([$p.targets[] | select(.kind == ["bin"]) | .name] | first)) // empty')
  [[ -n $name ]] || die "cargo metadata names no binary in $ROOT/src-tauri/Cargo.toml"
  BINARY=$ROOT/src-tauri/target/debug/$name
}

wait_for() {
  local check=$1 limit=$2
  for ((i = 0; i < limit * 4; i++)); do eval "$check" >/dev/null 2>&1 && return 0; sleep 0.25; done
  return 1
}

# Starts a command in its own session so `down` can kill exactly its process group.
spawn() {
  local name=$1; shift
  setsid "$@" >"$RUN/logs/$name.log" 2>&1 < /dev/null &
  echo $! >"$RUN/pids/$name"
}

stop_group() {
  local pid; pid=$(pid_of "$1")
  alive "$pid" || return 0
  kill -TERM -- "-$pid" 2>/dev/null || true
  wait_for "! kill -0 $pid" 5 || kill -KILL -- "-$pid" 2>/dev/null || true
}

# Installs JS deps without touching tracked files. `tauri` rejects a JS
# @tauri-apps/plugin-dialog whose version differs from the Rust crate.
ensure_deps() {
  local want
  want=$(awk '/^name = "tauri-plugin-dialog"/{getline; gsub(/[^0-9.]/, ""); print}' "$ROOT/src-tauri/Cargo.lock")
  dialog_version() { jq -r .version "$ROOT/node_modules/@tauri-apps/plugin-dialog/package.json" 2>/dev/null || true; }
  [[ "$(dialog_version)" == "$want" ]] && return 0
  (cd "$ROOT" && bun install --no-save) >"$RUN/logs/deps.log" 2>&1 || die "dependency install failed; see $RUN/logs/deps.log"
  [[ "$(dialog_version)" == "$want" ]] \
    || die "bun.lock installs @tauri-apps/plugin-dialog $(dialog_version), but Cargo.lock has tauri-plugin-dialog $want"
}

up() {
  [[ -e "$CURRENT" ]] && die "run already active at $(readlink -f "$CURRENT"); run 'm3d.sh down' first"
  local missing=()
  for tool in Xvfb tauri-driver WebKitWebDriver xdotool ffmpeg bun cargo jq ss curl setsid keyctl dbus-run-session gnome-keyring-daemon; do
    command -v "$tool" >/dev/null || missing+=("$tool")
  done
  ((${#missing[@]} == 0)) || die "missing ${missing[*]}; this host cannot run verification (use the Linux host)"
  app_facts
  for port in $VITE_PORT $DRIVER_PORT $NATIVE_PORT; do
    port_busy "$port" && die "port $port is in use by another instance; refusing to double-drive it"
  done

  RUN=$RUNS/$(date +%Y%m%d-%H%M%S)
  mkdir -p "$RUN"/{evidence,logs,pids,xdg/data/keyrings,xdg/config,xdg/cache}
  chmod 700 "$RUN"
  # An existing XDG collection directory prevents the ~/.gnome2/keyrings fallback.
  chmod 700 "$RUN/xdg/data/keyrings"
  RUN=$(cd "$RUN" && pwd)
  ln -sfn "$RUN" "$CURRENT"

  ensure_deps
  # tauri-build refuses to build the app until the bundled sidecar exists.
  echo "m3d: building the sidecar"
  "$ROOT/scripts/build-sidecar.sh" >"$RUN/logs/sidecar-build.log" 2>&1 \
    || die "the sidecar build failed; see $RUN/logs/sidecar-build.log"
  echo "m3d: cargo build (incremental; first build takes several minutes)"
  cargo build --manifest-path "$ROOT/src-tauri/Cargo.toml" >"$RUN/logs/cargo.log" 2>&1 \
    || die "cargo build failed; see $RUN/logs/cargo.log"

  local display=${M3D_DISPLAY:-}
  if [[ -z "$display" ]]; then
    local n=90
    while [[ -e /tmp/.X11-unix/X$n || -e /tmp/.X$n-lock ]]; do n=$((n + 1)); done
    display=:$n
    spawn xvfb Xvfb "$display" -screen 0 "${SCREEN}x24" -nolisten tcp
    wait_for "[[ -e /tmp/.X11-unix/X$n ]]" 10 || die "Xvfb $display did not start; see $RUN/logs/xvfb.log"
  fi

  (cd "$ROOT" && spawn vite bun run dev --port "$VITE_PORT" --strictPort)
  wait_for "curl -sf http://localhost:$VITE_PORT/" 60 || die "Vite not answering on :$VITE_PORT; see $RUN/logs/vite.log"

  # XDG_* isolates the sidecar's store and WebKit storage per run.
  # A private bus and Secret Service keep credentials out of the user's keyring.
  # The empty password unlocks only this disposable run's collection.
  # Keep a separate kernel session too, for before/after checks of older builds.
  # The app's Bambu Studio --help probe runs in its own temporary directory, but the
  # run dir as working directory still keeps any other stray output out of the checkout.
  (cd "$RUN" && DISPLAY=$display XDG_DATA_HOME=$RUN/xdg/data XDG_CONFIG_HOME=$RUN/xdg/config XDG_CACHE_HOME=$RUN/xdg/cache \
    spawn driver dbus-run-session -- bash -euc '
      printf "\n" | gnome-keyring-daemon --unlock --components=secrets --control-directory="$XDG_DATA_HOME/keyring-control"
      exec keyctl session - tauri-driver --port "$1" --native-port "$2"
    ' -- "$DRIVER_PORT" "$NATIVE_PORT")
  wait_for "curl -sf http://127.0.0.1:$DRIVER_PORT/status" 20 || die "tauri-driver not answering; see $RUN/logs/driver.log"

  jq -n --arg run "$RUN" --arg display "$display" --arg binary "$BINARY" --arg rev "$(git -C "$ROOT" rev-parse --short HEAD)" \
    --argjson driverPort "$DRIVER_PORT" --argjson vitePort "$VITE_PORT" \
    '{run: $run, display: $display, binary: $binary, rev: $rev, driverPort: $driverPort, vitePort: $vitePort}' >"$RUN/env.json"
  echo "m3d: ready  run=$RUN  display=$display  rev=$(jq -r .rev "$RUN/env.json")"
}

doctor() {
  [[ -e "$CURRENT/env.json" ]] || { echo "doctor: no active run at $CURRENT"; exit 1; }
  RUN=$(readlink -f "$CURRENT")
  app_facts
  local ok=0 display rev
  display=$(jq -r .display "$RUN/env.json"); rev=$(jq -r .rev "$RUN/env.json")
  check() { if eval "$2" >/dev/null 2>&1; then echo "  ok    $1"; else echo "  FAIL  $1"; ok=1; fi; }
  echo "doctor: run=$RUN display=$display built-rev=$rev checkout-rev=$(git -C "$ROOT" rev-parse --short HEAD)"
  check "checkout HEAD matches the built revision" "[[ $rev == $(git -C "$ROOT" rev-parse --short HEAD) ]]"
  check "binary exists" "[[ -x $BINARY ]]"
  [[ -e "$RUN/pids/xvfb" ]] && check "Xvfb $display (ours) alive" "alive $(pid_of xvfb)"
  check "display $display present" "[[ -e /tmp/.X11-unix/X${display#:} ]]"
  check "Vite (ours) alive and serving :$VITE_PORT" "alive $(pid_of vite) && curl -sf http://localhost:$VITE_PORT/"
  check "tauri-driver (ours) alive on :$DRIVER_PORT" "alive $(pid_of driver) && curl -sf http://127.0.0.1:$DRIVER_PORT/status"
  if [[ -s "$RUN/session" ]]; then
    check "WebDriver session $(cat "$RUN/session") answers" \
      "curl -sf http://127.0.0.1:$DRIVER_PORT/session/$(cat "$RUN/session")/url | jq -e '.value | strings'"
    check "sidecar store is inside the run dir" "[[ -e $RUN/xdg/data/$IDENTIFIER/state/store.sqlite ]]"
  else
    echo "  --    no WebDriver session yet (bun wd.ts session)"
  fi
  exit $ok
}

xdo() { DISPLAY=$(jq -r .display "$CURRENT/env.json") xdotool "$@"; }
viewport_height() { "$(dirname "$0")/wd.ts" eval "return innerHeight"; }

# Debug builds dock the WebKit inspector over the bottom 300px of the 1440x900
# window (lib.rs open_devtools); its close button sits at (15,614) on screen.
# The inspector docks a moment after page load and ignores clicks until painted,
# so wait for the docked viewport, then click until the viewport is full height.
close_inspector() {
  wait_for '[[ $(viewport_height) == 600 ]]' 10 || { echo "m3d: no docked inspector (viewport $(viewport_height))"; return 0; }
  for _ in 1 2 3 4 5; do
    sleep 1
    xdo mousemove 15 614 click 1
    wait_for '[[ $(viewport_height) == 900 ]]' 2 && { echo "m3d: inspector closed; viewport 1440x900"; return 0; }
  done
  die "inspector still docked (viewport height $(viewport_height))"
}

# Answers the open native GTK "Open File" or "Save File" dialog by typing an
# absolute path into it, the way a user does. GTK autocompletes only while the
# cursor is at the end of the text, and a common-prefix completion mangles fast
# typing, so the path is typed in front of a placeholder that is deleted afterwards.
# It never re-reads the dialog, so it cannot observe the outcome. The caller proves
# it through the webview, for example design-toolbar appears.
file_dialog() {
  local path=${1:-} title=""
  [[ "$path" == /* ]] || die "file-dialog needs an absolute path"
  # Answer whichever native dialog is open: GTK titles it "Open File" or "Save File".
  for _ in $(seq 1 20); do
    if xdo search --onlyvisible --name '^Open File$' >/dev/null 2>&1; then title="Open File"; break; fi
    if xdo search --onlyvisible --name '^Save File$' >/dev/null 2>&1; then title="Save File"; break; fi
    sleep 0.5
  done
  [[ -n $title ]] || die "no Open File or Save File dialog on the display"
  if [[ $title == "Open File" ]]; then
    [[ -e "$path" ]] || die "the Open File dialog needs an existing file: $path"
  else
    # An existing target makes GTK ask to replace it in a second dialog this helper does not answer.
    [[ ! -e "$path" ]] || die "the Save File dialog needs a new file name: $path exists"
    [[ -d "$(dirname "$path")" ]] || die "the Save File dialog needs an existing directory: $(dirname "$path")"
  fi
  sleep 1
  if [[ $title == "Open File" ]]; then
    xdo key ctrl+l
    sleep 0.3
  fi
  xdo key ctrl+a
  xdo type "#"
  xdo key Home
  xdo type --delay 20 "$path"
  xdo key End BackSpace
  sleep 0.3
  xdo key Return
  echo "m3d: submitted $path to the $title dialog"
}

record() {
  RUN=$(readlink -f "$CURRENT")
  case ${1:-} in
    start)
      alive "$(pid_of ffmpeg)" && die "already recording"
      spawn ffmpeg ffmpeg -y -f x11grab -video_size "$SCREEN" -framerate 15 -i "$(jq -r .display "$RUN/env.json")" \
        -pix_fmt yuv420p "$RUN/evidence/recording.mp4"
      echo "m3d: recording $RUN/evidence/recording.mp4" ;;
    stop)
      local pid; pid=$(pid_of ffmpeg)
      alive "$pid" && kill -INT -- "-$pid" && wait_for "! kill -0 $pid" 10
      echo "m3d: saved $RUN/evidence/recording.mp4" ;;
    *) die "usage: m3d.sh record start|stop" ;;
  esac
}

down() {
  [[ -e "$CURRENT" ]] || { echo "m3d: no active run"; return 0; }
  RUN=$(readlink -f "$CURRENT")
  if [[ -s "$RUN/session" ]]; then
    curl -sf -X DELETE "http://127.0.0.1:$DRIVER_PORT/session/$(cat "$RUN/session")" >/dev/null || true
  fi
  local pid; pid=$(pid_of ffmpeg)
  alive "$pid" && kill -INT -- "-$pid" && wait_for "! kill -0 $pid" 10
  for name in ffmpeg driver vite xvfb; do stop_group "$name"; done
  rm -rf "$RUN/xdg" "$RUN/pids" "$RUN/session"
  rm -f "$CURRENT"
  echo "m3d: down; evidence kept at $RUN/evidence"
}

case ${1:-} in
  up) up ;;
  doctor) doctor ;;
  record) record "${2:-}" ;;
  close-inspector) close_inspector ;;
  file-dialog) file_dialog "${2:-}" ;;
  down) down ;;
  *) sed -n '2,14p' "$0"; exit 2 ;;
esac
