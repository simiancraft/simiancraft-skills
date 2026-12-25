#!/usr/bin/env bash
# The optimization case on a busy processor: the run and two spinning shells are all pinned to one
# processor, so the browser, the captures, and the encodes share about a third of it. Prints the
# case's result line, its figures for the final GIF, and its browser read. The spinning shells are
# stopped by the process ids recorded when they were started.
#
# usage (from the root of a checkout): under-load.sh <install>/node_modules <processor> [<processor> ...]
set -u
install=$1; shift
echo "head $(git rev-parse HEAD); node $(node --version); $(nproc) processors"
for cpu in "$@"; do
  work=$(mktemp -d /tmp/under-load-241-XXXXXX)
  taskset -c "$cpu" sh -c 'while :; do :; done' & a=$!
  taskset -c "$cpu" sh -c 'while :; do :; done' & b=$!
  start=$(date +%s)
  TMPDIR="$work" taskset -c "$cpu" node skills/playwright-harness/smoke/run.mjs "$install" skills/playwright-gif-capture/smoke/optimization.case.mjs > "$work/run.txt" 2>&1
  code=$?
  kill "$a" "$b"; wait "$a" "$b" 2>/dev/null
  echo; echo "== processor $cpu, beside two spinning shells: exit $code after $(( $(date +%s) - start )) s"
  grep -E '^(ok|FAIL) |threw|^\s+(budget|start|dimensions|duration|fps|colours|dither|final|the final GIF frames|deep-fried control|browser): |cases:' "$work/run.txt" | sed -E "s#$work/##g; s#pw-smoke-[A-Za-z0-9]{6}#<scratch>#g" | cut -c1-330
done
