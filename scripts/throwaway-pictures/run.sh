#!/bin/zsh
# Simulator pictures of the phone app on a GitHub-hosted Mac. .github/workflows/throwaway-phone-pictures.yml runs the stages.
#   run.sh prove   a simulator here can open an app at all
#   run.sh build   builds the phone app of the newest branch below that is not on main yet
#   run.sh walk    walks through that branch's screens on an iPhone and an iPad, and keeps the pictures
set -euo pipefail
here=${0:A:h}
repo=${here:h:h}
work=${RUNNER_TEMP:?}/m3d-pictures
proof=$work/proof
host=studio.example.ts.net
address=127.0.0.2
port=47391
mkdir -p $proof

# The branches, newest first, each with the tests that show it. A rerun of the job takes the branch that is there then.
walks=(feat/phone-demo-replies testDemo fix/phone-small-gaps testGaps feat/phone-pairing-help-privacy testSettings)

# within <seconds> <command...>: macOS has no `timeout`.
within() { perl -e 'alarm shift; exec @ARGV or die "exec: $!"' "$@" }
say() { print -r -- "$(date +%T) $*" | tee -a $proof/result.txt }
boot() {
  xcrun simctl boot $1 2> /dev/null || true
  within 420 xcrun simctl bootstatus $1 -b > /dev/null || { say "FAIL: the simulator did not finish booting"; exit 1; }
}
picture() { sips -s format jpeg -s formatOptions 75 -Z 1200 "$1" --out "$2" > /dev/null }

case $1 in
prove)
  xcrun simctl create m3d-proof-iphone "iPhone 17 Pro" > $work/iphone
  xcrun simctl create m3d-proof-ipad "iPad Air 11-inch (M4)" > $work/ipad
  say "macOS $(sw_vers -productVersion), $(xcodebuild -version | head -1), iPhone 17 Pro and iPad Air 11-inch"
  boot $(<$work/iphone)
  within 180 xcrun simctl launch $(<$work/iphone) com.apple.Preferences > /dev/null || { say "FAIL: a simulator here cannot open an app"; exit 1; }
  # A new simulator is still busy after it says it has booted. Once, a hosted Mac took more than a minute here.
  for try in 1 2 3; do
    sleep 10
    within 90 xcrun simctl io $(<$work/iphone) screenshot $work/first.png > /dev/null 2>&1 && break
    say "the simulator's screen did not answer, try $try"
    rm -f $work/first.png
  done
  [[ -s $work/first.png ]] || { say "FAIL: the simulator's screen cannot be read"; exit 1; }
  # The build needs the memory.
  xcrun simctl shutdown $(<$work/iphone)
  ;;

build)
  for branch tests in $walks; do
    git -C $repo rev-parse --quiet --verify origin/$branch > /dev/null || continue
    git -C $repo merge-base --is-ancestor origin/$branch origin/main && continue
    print -r -- $tests > $work/tests
    say "$branch at $(git -C $repo rev-parse origin/$branch)"
    git -C $repo worktree add --detach $work/app origin/$branch > /dev/null
    break
  done
  [[ -s $work/tests ]] || { say "FAIL: none of the branches is there"; exit 1; }
  # Only these pictures' own tests: the others have nothing to do with them.
  rm -f $work/app/src-mobile/gen/apple/UITests/*.swift
  cp $here/PhonePictures.swift $work/app/src-mobile/gen/apple/UITests/
  ( cd $work/app && bun install --frozen-lockfile > /dev/null )
  $work/app/scripts/mobile/sim-proof.sh build $(<$work/iphone) $work/built || { say "FAIL: the app did not build"; tail -40 $work/built/build.log || true; tail -20 $work/built/tauri.log || true; exit 1; }
  say "built"
  ;;

walk)
  tests=$(<$work/tests)
  # A made-up name on this machine only, with a certificate only these simulators trust.
  sudo ifconfig lo0 alias $address
  print -r -- "$address $host" | sudo tee -a /etc/hosts > /dev/null
  sudo dscacheutil -flushcache
  tls=$work/tls && mkdir -p $tls
  openssl req -x509 -newkey rsa:2048 -nodes -days 30 -subj "/CN=Throwaway test root" -keyout $tls/root.key -out $tls/root.pem \
    -addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign,cRLSign" 2> /dev/null
  openssl req -newkey rsa:2048 -nodes -subj "/CN=$host" -keyout $tls/host.key -out $tls/host.csr 2> /dev/null
  print -r -- "subjectAltName=DNS:$host
basicConstraints=CA:FALSE
keyUsage=digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth" > $tls/host.ext
  openssl x509 -req -in $tls/host.csr -CA $tls/root.pem -CAkey $tls/root.key -CAcreateserial -days 30 -extfile $tls/host.ext -out $tls/host.pem 2> /dev/null

  failed=0
  for kind in iphone ipad; do
    device=$(<$work/$kind)
    # A new Mac for each device, so neither sees what the other did.
    M3D_DEVICE=$device bun $here/mac.ts $host $tls/host.key $tls/host.pem $address > $work/mac.log 2> $work/mac.err &
    mac=$!
    trap 'kill $mac 2> /dev/null || true' EXIT
    for i in {1..90}; do grep -q '^ready' $work/mac.log && break; sleep 1; done
    answer=$(curl -s -o /dev/null -w '%{http_code}' --cacert $tls/root.pem https://$host:$port/api/v1/computer) || true
    [[ $answer == 401 ]] || { say "FAIL: the stand-in Mac answered '$answer', not 401"; tail -5 $work/mac.err || true; exit 1; }
    boot $device
    xcrun simctl keychain $device add-root-cert $tls/root.pem

    only=(${(f)"$(grep -oE "func ${tests}[0-9A-Za-z]+" $here/PhonePictures.swift | cut -c6-)"})
    within 1200 xcodebuild -project $work/app/src-mobile/gen/apple/materialize-3d-mobile.xcodeproj \
      -scheme materialize-3d-mobile_iOS -derivedDataPath $work/built/derived -destination "id=$device" \
      CODE_SIGN_IDENTITY=- CODE_SIGN_STYLE=Manual DEVELOPMENT_TEAM= \
      -only-testing:materialize-3d-mobile_UITests/PhonePictures/${^only} -resultBundlePath $work/$kind.xcresult \
      test-without-building > $work/$kind.log || true
    xcrun xcresulttool export attachments --path $work/$kind.xcresult --output-path $work/$kind-pictures > /dev/null || true
    bun $here/pictures.ts $work/$kind-pictures | while IFS=$'\t' read -r file title; do
      if [[ $file == *.txt ]]; then cp "$work/$kind-pictures/$file" "$proof/$kind $title.log"; else picture "$work/$kind-pictures/$file" "$proof/$kind $title.jpg"; fi
    done || true
    for test in $only; do
      if grep -qE "Test Case '-\[[A-Za-z_0-9.]+ $test\]' passed" $work/$kind.log; then say "PASS on the $kind: $test"; else say "FAIL on the $kind: $test"; failed=1; fi
    done
    grep -hE "error: -" $work/$kind.log | sed -E "s#/[^ ]*/##g" | tee -a $proof/result.txt || true
    kill $mac 2> /dev/null || true
    wait $mac 2> /dev/null || true
    xcrun simctl shutdown $device
  done
  exit $failed
  ;;
esac
