#!/usr/bin/env bash
# Runs moving-subject and person repeatedly on one processor that two spinning shells also hold,
# to see whether the reads and the verdict depend on timing. usage: under-load.sh <install node_modules> <runs>
set -u
INSTALL=$1; N=${2:-6}; CPU=97
ROOT=$(pwd -P)
echo "head: $(git rev-parse HEAD); processor $CPU of $(nproc); two spinning shells pinned to it"
taskset -c $CPU bash -c 'while :; do :; done' & A=$!
taskset -c $CPU bash -c 'while :; do :; done' & B=$!
trap 'kill $A $B 2>/dev/null' EXIT
pass=0
for n in $(seq 1 "$N"); do
  echo; echo "-- run $n --"
  taskset -c $CPU node skills/playwright-harness/smoke/run.mjs "$INSTALL" \
    skills/playwright-camera-mask-testing/smoke/moving-subject.case.mjs \
    skills/playwright-camera-mask-testing/smoke/person.case.mjs \
    skills/playwright-camera-mask-testing/smoke/empty-scene.case.mjs 2>&1 \
    | sed "s#$ROOT#<checkout>#g" | grep -vE '^ {6}(screenshot:|ffmpeg )|^scratch:|^link:|^import'
  [ "${PIPESTATUS[0]}" = 0 ] && pass=$((pass+1))
  echo "[exit ${PIPESTATUS[0]}]"
done
echo; echo "$pass of $N runs exited 0"
