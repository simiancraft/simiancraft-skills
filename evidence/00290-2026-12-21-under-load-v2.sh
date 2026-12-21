#!/usr/bin/env bash
# Runs the five interactions cases repeatedly: several runs at once on an otherwise free machine,
# then one after another on a single processor that two spinning shells also hold. Prints each
# run's exit code, each case's verdict and time, and the times the waits and click attempts took.
# v2: reads the times from the wording the waits case prints since 0b92418 ("took N ms").
# usage (from the root of a checkout): under-load-v2.sh <install node_modules> <runs at once> <loaded runs>
set -u
INSTALL=$1; ATONCE=${2:-8}; N=${3:-6}; CPU=97
ROOT=$(pwd -P); S=skills/playwright-harness/smoke; OUT=$(mktemp -d)
CASES="$S/interactions-locators.case.mjs $S/interactions-actions.case.mjs $S/interactions-waits.case.mjs $S/interactions-assertions.case.mjs $S/interactions-patterns.case.mjs"
echo "head: $(git rev-parse HEAD); processor $CPU of $(nproc)"
report() { # label, file, exit code
  echo "$1 [exit $3]"
  grep -E '^(ok  |FAIL)' "$2" | sed -E 's#playwright-harness/smoke/interactions-##' | tr '\n' ';' | sed 's/;$/\n/'
  grep -E '^ {6}threw' "$2" | sed "s#$ROOT#<checkout>#g"
  echo "    printed times (ms), six click-and-wait totals then networkidle: $(grep -oE 'took [0-9]+ ms' "$2" | grep -oE '[0-9]+' | tr '\n' ' ')"
}
echo; echo "== $ATONCE runs at once =="
for n in $(seq 1 "$ATONCE"); do ( node $S/run.mjs "$INSTALL" $CASES > "$OUT/at-once-$n.txt" 2>&1; echo $? > "$OUT/at-once-$n.rc" ) & done; wait
pass=0; for n in $(seq 1 "$ATONCE"); do rc=$(cat "$OUT/at-once-$n.rc"); [ "$rc" = 0 ] && pass=$((pass+1)); report "at once, run $n" "$OUT/at-once-$n.txt" "$rc"; done
echo "at once: $pass of $ATONCE runs exited 0"
echo; echo "== one processor shared with two spinning shells =="
taskset -c $CPU bash -c 'while :; do :; done' & A=$!
taskset -c $CPU bash -c 'while :; do :; done' & B=$!
trap 'kill $A $B 2>/dev/null' EXIT
pass=0
for n in $(seq 1 "$N"); do
  taskset -c $CPU node $S/run.mjs "$INSTALL" $CASES > "$OUT/loaded-$n.txt" 2>&1; rc=$?
  [ "$rc" = 0 ] && pass=$((pass+1)); report "loaded, run $n" "$OUT/loaded-$n.txt" "$rc"
done
echo "loaded: $pass of $N runs exited 0"
