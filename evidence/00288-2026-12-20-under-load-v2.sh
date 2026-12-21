#!/usr/bin/env bash
# Runs the moving-subject case repeatedly on one processor that two spinning shells also hold, and
# again with the machine idle, and tallies the largest slip each run printed against the limit.
# usage (from the root of a checkout): under-load-v2.sh <install node_modules> <runs>
set -u
INSTALL=$1; N=${2:-12}; CPU=97
ROOT=$(pwd -P)
CASE=skills/playwright-camera-mask-testing/smoke/moving-subject.case.mjs
LIMIT=$(node --input-type=module -e "const k = await import('$ROOT/skills/playwright-camera-mask-testing/smoke/kit.mjs'); console.log(k.MOTION_LIMITS.slip * 100)")
echo "head: $(git rev-parse HEAD); processor $CPU of $(nproc); slip limit $LIMIT%"
one() { # label, command prefix...
  local label=$1; shift
  local pass=0 worst=0
  for n in $(seq 1 "$N"); do
    out=$("$@" node skills/playwright-harness/smoke/run.mjs "$INSTALL" "$CASE" 2>&1); code=$?
    [ "$code" = 0 ] && pass=$((pass+1))
    # table rows: frame, media s, subject x, subject px, mask px, interior, edge, slip
    rows=$(printf '%s\n' "$out" | grep -E '^ {6} +[0-9]+ +[0-9.]+ +[0-9.]+ +[0-9]+ +[0-9]+ ')
    slips=$(printf '%s\n' "$rows" | awk '{gsub("%","",$8); printf "%s ", $8}')
    times=$(printf '%s\n' "$rows" | awk '{printf "%s ", $2}')
    xs=$(printf '%s\n' "$rows" | awk '{printf "%s ", $3}')
    max=$(printf '%s\n' "$rows" | awk '{gsub("%","",$8); if ($8+0>m) m=$8+0} END {printf "%.1f", m}')
    worst=$(awk -v a="$worst" -v b="$max" 'BEGIN {print (b>a)?b:a}')
    echo "$label run $n [exit $code] largest slip $max%"
    echo "    media s:   $times"
    echo "    subject x: $xs"
    echo "    slip %:    $slips"
    printf '%s\n' "$out" | grep -E '^FAIL|threw' | sed "s#$ROOT#<checkout>#g"
  done
  echo "$label: $pass of $N runs exited 0; largest slip in any run $worst% (limit $LIMIT%)"
  echo
}
echo; echo "== idle =="
one idle env
echo "== one processor shared with two spinning shells =="
taskset -c $CPU bash -c 'while :; do :; done' & A=$!
taskset -c $CPU bash -c 'while :; do :; done' & B=$!
trap 'kill $A $B 2>/dev/null' EXIT
one loaded taskset -c $CPU
