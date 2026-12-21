#!/usr/bin/env bash
# Runs the five interactions cases through the shipped runner with a playwright-only install,
# keeps their screenshots, then runs every installed case with an install that also has what the
# camera and GIF cases need. Start it from the root of a checkout.
# usage: smoke-runs.sh <playwright-only node_modules> <full node_modules> <dir for screenshots>
set -u
ONLY=$1; FULL=$2; SHOTS=$3
ROOT=$(pwd -P)
S=skills/playwright-harness/smoke
scrub() { sed -e "s#$ROOT#<checkout>#g" -e "s#$ONLY#<playwright-only>/node_modules#g" -e "s#$FULL#<full>/node_modules#g"; }
echo "head: $(git rev-parse HEAD); node $(node --version); $(uname -sm)"
echo "playwright-only install: $(cd "$ONLY/.." && npm ls --all 2>/dev/null | tail -n +2 | tr '\n' ' ')"
echo "@playwright/test in it: $([ -e "$ONLY/@playwright/test" ] && echo present || echo absent)"
echo
echo '$ node skills/playwright-harness/smoke/run.mjs <playwright-only>/node_modules \'
echo "    $S/interactions-locators.case.mjs $S/interactions-actions.case.mjs $S/interactions-waits.case.mjs \\"
echo "    $S/interactions-assertions.case.mjs $S/interactions-patterns.case.mjs"
out=$(node $S/run.mjs "$ONLY" $S/interactions-locators.case.mjs $S/interactions-actions.case.mjs $S/interactions-waits.case.mjs $S/interactions-assertions.case.mjs $S/interactions-patterns.case.mjs 2>&1); rc=$?
printf '%s\n' "$out" | scrub; echo "[exit $rc]"
printf '%s\n' "$out" | sed -n 's/^ *screenshot: //p' | while read -r p; do
  case=$(basename "$(dirname "$p")"); cp "$p" "$SHOTS/${case#interactions-}-$(basename "$p")"
done
echo
echo '$ node skills/playwright-harness/smoke/run.mjs <full>/node_modules     (every installed case)'
node $S/run.mjs "$FULL" 2>&1 | scrub | grep -Ev '^ {6}(ffmpeg |[0-9 ]+[0-9.]+ )' ; echo "[exit ${PIPESTATUS[0]}]"
