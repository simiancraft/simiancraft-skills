#!/usr/bin/env bash
# Runs the two WebGL cases through the shipped runner with a playwright-only install and keeps
# their canvas screenshots; then the must-fail WebGL case (its screenshot is kept too); then every
# installed case with an install that also has what the camera and GIF cases need (the camera
# cases' per-frame table rows and ffmpeg lines are left out of that listing); then every must-fail
# case in smoke/broken. Start it from the root of a checkout on a host with a GPU.
# usage: smoke-runs.sh <playwright-only node_modules> <full node_modules> <dir for screenshots>
set -u
ONLY=$1; FULL=$2; SHOTS=$3
ROOT=$(pwd -P)
S=skills/playwright-harness/smoke
scrub() { sed -e "s#$ROOT#<checkout>#g" -e "s#$ONLY#<playwright-only>/node_modules#g" -e "s#$FULL#<full>/node_modules#g"; }
keep() { sed -n 's/^ *screenshot: //p' | while read -r p; do cp "$p" "$SHOTS/$(basename "$(dirname "$p")")-$(basename "$p")"; done; }
echo "head: $(git rev-parse HEAD); node $(node --version); $(uname -sm)"
echo "GPU: $(nvidia-smi --query-gpu=name,driver_version --format=csv,noheader 2>/dev/null || echo 'nvidia-smi not found')"
echo "DISPLAY=${DISPLAY:-(unset)} WAYLAND_DISPLAY=${WAYLAND_DISPLAY:-(unset)} XDG_SESSION_TYPE=${XDG_SESSION_TYPE:-(unset)}"
echo "playwright-only install: $(cd "$ONLY/.." && npm ls --all 2>/dev/null | tail -n +2 | tr '\n' ' ')"
echo
echo '$ node skills/playwright-harness/smoke/run.mjs <playwright-only>/node_modules skills/playwright-harness/smoke/webgl-default.case.mjs skills/playwright-harness/smoke/webgl-angle.case.mjs'
out=$(node $S/run.mjs "$ONLY" $S/webgl-default.case.mjs $S/webgl-angle.case.mjs 2>&1); rc=$?
printf '%s\n' "$out" | scrub; echo "[exit $rc]"
printf '%s\n' "$out" | keep
echo
echo '$ node skills/playwright-harness/smoke/run.mjs <playwright-only>/node_modules skills/playwright-harness/smoke/broken/webgl-software-as-hardware.case.mjs'
out=$(node $S/run.mjs "$ONLY" $S/broken/webgl-software-as-hardware.case.mjs 2>&1); rc=$?
printf '%s\n' "$out" | scrub; echo "[exit $rc]"
printf '%s\n' "$out" | keep
echo
echo '$ node skills/playwright-harness/smoke/run.mjs <full>/node_modules     (every installed case)'
node $S/run.mjs "$FULL" 2>&1 | scrub | grep -Ev '^ {6}(ffmpeg |[0-9 ]+[0-9.]+ +[0-9])' ; echo "[exit ${PIPESTATUS[0]}]"
echo
echo '$ node skills/playwright-harness/smoke/run.mjs <playwright-only>/node_modules skills/playwright-harness/smoke/broken     (the must-fail cases)'
node $S/run.mjs "$ONLY" $S/broken 2>&1 | scrub | grep -E '^(ok  |FAIL|[0-9]+ cases)' ; echo "[exit ${PIPESTATUS[0]}]"
