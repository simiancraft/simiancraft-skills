#!/usr/bin/env bash
# Runs the smoke suite at the checkout it is started from and prints everything it printed.
# usage: capture.sh <install node_modules> <playwright-only node_modules> <out dir>
# The checkout's absolute path is printed as <checkout>.
set -u
INSTALL=$1; BARE=$2; OUT=$3
ROOT=$(pwd -P)
red() { sed "s#$ROOT#<checkout>#g"; }
feeds() { find "${TMPDIR:-/tmp}" -maxdepth 1 -name 'pw-camera-feed-*' -newer "$OUT/.start" 2>/dev/null | wc -l; }
mkdir -p "$OUT"; touch "$OUT/.start"
echo "head: $(git rev-parse HEAD)"
echo "node $(node --version), bun $(bun --version), $(uname -sm)"
for p in playwright ffmpeg-static @mediapipe/selfie_segmentation; do
  echo "installed: $p $(node -p "require('$INSTALL/$p/package.json').version")"
done
for n in 1 2; do
  echo
  echo "== full run $n =="
  echo '$ node skills/playwright-harness/smoke/run.mjs <install>/node_modules'
  node skills/playwright-harness/smoke/run.mjs "$INSTALL" > "$OUT/run-$n.raw" 2>&1; code=$?
  red < "$OUT/run-$n.raw" | sed "s#$INSTALL#<install>/node_modules#g"
  echo "[exit $code]"
  echo "feed files left in the temporary directory by this script so far: $(feeds)"
done
echo
echo "== run 1 against run 2, scratch names and durations removed =="
norm() { sed -E 's#pw-smoke-[A-Za-z0-9]+#pw-smoke-X#g; s#\([0-9]+ ms\)#(N ms)#' "$1"; }
if diff <(norm "$OUT/run-1.raw") <(norm "$OUT/run-2.raw"); then echo "no line differs"; fi
echo
echo "== the must-fail directory =="
echo '$ node skills/playwright-harness/smoke/run.mjs <install>/node_modules skills/playwright-camera-mask-testing/smoke/broken'
node skills/playwright-harness/smoke/run.mjs "$INSTALL" skills/playwright-camera-mask-testing/smoke/broken > "$OUT/broken.raw" 2>&1; code=$?
red < "$OUT/broken.raw" | sed "s#$INSTALL#<install>/node_modules#g"
echo "[exit $code]"
echo "feed files left in the temporary directory by this script so far: $(feeds)"
echo
echo "== an install that holds playwright and nothing else =="
echo "packages there: $(ls "$BARE" | tr '\n' ' ')"
echo '$ node skills/playwright-harness/smoke/run.mjs <playwright-only>/node_modules'
node skills/playwright-harness/smoke/run.mjs "$BARE" > "$OUT/bare.raw" 2>&1; code=$?
red < "$OUT/bare.raw" | sed "s#$BARE#<playwright-only>/node_modules#g"
echo "[exit $code]"
echo
echo "== the kit's unit tests =="
echo '$ bun test skills/playwright-camera-mask-testing/smoke/kit.test.ts'
bun test skills/playwright-camera-mask-testing/smoke/kit.test.ts 2>&1 | red
echo "[exit ${PIPESTATUS[0]}]"
