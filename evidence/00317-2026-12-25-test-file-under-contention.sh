#!/usr/bin/env bash
# Repeats one test file of the checkout it is started in, as committed, three ways: unpinned, pinned
# to one processor, and pinned to one processor beside spinning shells on that same processor. It
# prints how many runs failed and which tests.
#
#   00317-2026-12-25-test-file-under-contention.sh [runs, default 200] [processor, default 5] [test file]
runs=${1:-200}; cpu=${2:-5}; file=${3:-skills/fix-github-issue/lib/pool.test.ts}
here=$(pwd -P)
echo "# $file, repeated $runs times per row, nothing edited"
echo "# commit checked out: $(git rev-parse HEAD); git status --porcelain prints $(git status --porcelain | wc -l) line(s)"
echo "# bun $(bun --version); captured $(date -u +%Y-%m-%dT%H:%M:%SZ); $(nproc) processors; load average at the start: $(cut -d' ' -f1-3 /proc/loadavg)"
row() { # row <label> <command prefix...>
  local label=$1 failed=0 i out names; shift; names=$(mktemp)
  for i in $(seq 1 "$runs"); do
    out=$("$@" bun test "$file" 2>&1) || { failed=$((failed + 1)); echo "$out" | grep '^(fail)' | sed -E 's/ \[[0-9.]+m?s\]$//' | sort -u >> "$names"; echo "$out" > "$names.first.$failed"; }
  done
  echo; echo "$label"
  echo "  runs that failed: $failed of $runs"
  if [ "$failed" -gt 0 ]; then
    echo "  failing tests, with the number of runs each failed in:"; sort "$names" | uniq -c | sed 's/^/  /'
    echo "  the expectation that failed in the first failing run:"; grep -B2 -A14 'error: expect' "$names.first.1" | sed "s#$here#<checkout>#g" | head -n 40 | sed 's/^/    | /'
  fi
}
spin() { local n=$1 i; SPINNERS=(); for i in $(seq 1 "$n"); do taskset -c "$cpu" sh -c 'while :; do :; done' & SPINNERS+=($!); done; }
calm() { local p; for p in "${SPINNERS[@]}"; do kill "$p" 2>/dev/null; wait "$p" 2>/dev/null; done; }
row "unpinned"
row "pinned to processor $cpu" taskset -c "$cpu"
spin 2; row "pinned to processor $cpu beside 2 spinning shells on it" taskset -c "$cpu"; calm
spin 8; row "pinned to processor $cpu beside 8 spinning shells on it" taskset -c "$cpu"; calm
echo; echo "# load average at the end: $(cut -d' ' -f1-3 /proc/loadavg)"
