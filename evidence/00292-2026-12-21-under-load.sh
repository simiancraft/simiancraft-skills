#!/usr/bin/env bash
# Runs the two WebGL cases repeatedly: with the machine as it is, then held to one processor that
# two spinning shells also hold, then several runs at once (so several browsers ask for the GPU
# together). Tallies exit codes and prints any case that failed.
# usage (from the root of a checkout): under-load.sh <install node_modules> <runs> <at once>
set -u
INSTALL=$1; N=${2:-10}; PAR=${3:-6}; CPU=$(( $(nproc) - 1 ))
ROOT=$(pwd -P); S=skills/playwright-harness/smoke
CASES="$S/webgl-default.case.mjs $S/webgl-angle.case.mjs"
echo "head: $(git rev-parse HEAD); processor $CPU of $(nproc); $N runs each way; $PAR at once"
one() { # label, command prefix...
  local label=$1; shift; local pass=0
  for n in $(seq 1 "$N"); do
    start=$(date +%s.%N)
    out=$("$@" node $S/run.mjs "$INSTALL" $CASES 2>&1); code=$?
    [ "$code" = 0 ] && pass=$((pass+1))
    echo "$label run $n [exit $code] $(printf '%s\n' "$out" | grep -E '^[0-9]+ cases' | sed 's/ (playwright.*//') in $(awk -v a="$start" -v b="$(date +%s.%N)" 'BEGIN {printf "%.1f", b - a}') s; renderers: $(printf '%s\n' "$out" | grep -c 'SwiftShader driver)"$') SwiftShader, $(printf '%s\n' "$out" | grep -c 'UNMASKED_RENDERER_WEBGL: "ANGLE (NVIDIA') NVIDIA"
    printf '%s\n' "$out" | grep -E -A2 '^FAIL' | cut -c1-300 | sed "s#$ROOT#<checkout>#g"
  done
  echo "$label: $pass of $N runs exited 0"; echo
}
echo; echo "== the machine as it is =="
one plain env
echo "== one processor shared with two spinning shells =="
taskset -c $CPU bash -c 'while :; do :; done' & A=$!
taskset -c $CPU bash -c 'while :; do :; done' & B=$!
trap 'kill $A $B 2>/dev/null' EXIT
one shared taskset -c $CPU
kill $A $B 2>/dev/null
echo "== $PAR runs at once =="
pids=(); tmp=$(mktemp -d)
for n in $(seq 1 "$PAR"); do ( node $S/run.mjs "$INSTALL" $CASES > "$tmp/$n.txt" 2>&1; echo $? > "$tmp/$n.code" ) & pids+=($!); done
wait "${pids[@]}"; pass=0
for n in $(seq 1 "$PAR"); do code=$(cat "$tmp/$n.code"); [ "$code" = 0 ] && pass=$((pass+1)); echo "at-once run $n [exit $code] $(grep -E '^[0-9]+ cases' "$tmp/$n.txt" | sed 's/ (playwright.*//'); renderers: $(grep -c 'SwiftShader driver)"$' "$tmp/$n.txt") SwiftShader, $(grep -c 'UNMASKED_RENDERER_WEBGL: "ANGLE (NVIDIA' "$tmp/$n.txt") NVIDIA"; grep -E -A2 '^FAIL' "$tmp/$n.txt" | cut -c1-300 | sed "s#$ROOT#<checkout>#g"; done
echo "at once: $pass of $PAR runs exited 0"
