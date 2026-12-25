#!/usr/bin/env bash
# Runs one test suite while CPU burners keep every core busy, and fails when the suite fails, a test that ran past its
# timeout included. The `Tests under CPU load` jobs (.github/workflows/load.yml) run it on every pull request and every
# push to main, so a test that passes only on a fast, idle machine fails there, not later on a shared runner (#384).
# It also fails when a test took more than half its limit (scripts/ci/test-margin.ts).
#
#   scripts/ci/load-repro.sh <burners per core> <web|sidecar> [runner arguments]
#
# The cores are the ones this process may use, so `taskset` pins the burners and the suite together. CI runs 10 burners
# per core, 40 on its 4 cores. The fixed repro for #384 is StudioApp's file beside 40 burners on 2 cores:
#
#   taskset -c 0-1 scripts/ci/load-repro.sh 20 web src/studio/StudioApp.test.tsx
#
# On dev-substrate (an idle 8-core i9-14900 VM) 7c4dde7 failed there with tests past 5 s, and the #384 fixes passed
# with no test above 3.2 s.
#
# Each burner is a direct child bash loop that stops by itself after an hour, however this script ends, and the script
# stops them on exit. The suite runs in the foreground, so Ctrl-C reaches it as it does the script. Run it with
# the dependencies installed (`bun install` at the root and in sidecar/).
set -euo pipefail

usage='usage: load-repro.sh <burners per core> <web|sidecar> [runner arguments]'
factor=${1:?$usage}
suite=${2:?$usage}
shift 2
[[ $factor =~ ^[1-9][0-9]{0,2}$ ]] || { echo "load-repro: burners per core must be a whole number from 1 to 999, not $factor" >&2; exit 2; }

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
reports=$(mktemp -d)
trap 'rm -rf "$reports"' EXIT
export TEST_MARGIN_REPORT=$reports/tests
case $suite in
  # Naming a reporter turns Vitest's own off, so name those too: `github-actions` puts failures on the pull request.
  web) cd "$root" && run=(bunx vitest run --reporter=default ${GITHUB_ACTIONS:+--reporter=github-actions} "--reporter=$root/scripts/ci/test-margin.ts") ;;
  sidecar) cd "$root/sidecar" && run=(bun test --reporter=junit "--reporter-outfile=$TEST_MARGIN_REPORT") ;;
  *) echo "load-repro: the suite is web or sidecar, not $suite" >&2; exit 2 ;;
esac

# nproc also honors OpenMP's thread limits, which are not the cores this process may use.
cores=$(env -u OMP_NUM_THREADS -u OMP_THREAD_LIMIT nproc)
burners=$((cores * factor))
trap 'kill $(jobs -p) 2>/dev/null || true; rm -rf "$reports"' EXIT
for ((i = 0; i < burners; i++)); do
  bash -c 'while ((SECONDS < 3600)); do :; done' &
done
# A run without its load proves nothing, so every burner must still spin when the suite starts and when it ends.
spinning() {
  local alive
  alive=$(jobs -rp | wc -l)
  ((alive == burners)) || { echo "load-repro: FAIL, $alive of $burners burners run $1" >&2; exit 1; }
}
# Let the burners reach the run queue before the first test starts.
sleep 3
spinning 'before the suite'
echo "load-repro: $burners CPU burners on $cores cores, load average $(cut -d' ' -f1 /proc/loadavg)"

started=$SECONDS
status=0
"${run[@]}" "$@" || status=$?
spinning 'after the suite'
echo "load-repro: $suite exit $status after $((SECONDS - started))s, $burners burners on $cores cores, load average $(cut -d' ' -f1 /proc/loadavg)"
# A suite that breaks before its tests run writes no report, and its own error says why.
if ((status == 0)) || [[ -f $TEST_MARGIN_REPORT ]]; then
  bun "$root/scripts/ci/test-margin.ts" "$suite" "$TEST_MARGIN_REPORT" || status=1
fi
if ((status == 0)); then echo 'load-repro: PASS'; else echo 'load-repro: FAIL'; fi
exit "$status"
