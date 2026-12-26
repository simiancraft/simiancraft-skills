#!/usr/bin/env bash
# Finds test cases whose result depends on how long the pool's yield takes against a timer.
#
# `refillingPool` yields before each start and each ask (`yieldToStop` in
# skills/fix-github-issue/lib/shell.ts: `await Bun.sleep(0)`, then a `setImmediate` turn). This
# script copies one commit's tree to a temporary directory, changes that one `Bun.sleep(0)` to
# `Bun.sleep(N)` for each N given, and runs the named test files RUNS times per N. A case that
# orders its events by a timer of its own passes at N = 0 and fails once the yield outlasts the
# timer; a case that holds its events on promises passes at every N.
#
#   00317-2026-12-25-stretched-yield.sh <commit> [RUNS, default 5] [N..., default 0 1 2 5 20]
#
# Run from the root of a checkout that has its dependencies installed (the copy links the
# checkout's node_modules). The checkout itself is not edited. TEST_FILES names other files.
set -u
commit=$(git rev-parse "$1"); runs=${2:-5}; shift; shift 2>/dev/null
[ $# -gt 0 ] || set -- 0 1 2 5 20
files=${TEST_FILES:-skills/fix-github-issue/lib/pool.test.ts skills/burn-down-github-issues/loop.opening.test.ts}
here=$(pwd -P)
copy=$(mktemp -d "${TMPDIR:-/tmp}/stretched-yield-XXXXXX")
git archive "$commit" | tar -x -C "$copy"
ln -s "$here/node_modules" "$copy/node_modules"
shell=$copy/skills/fix-github-issue/lib/shell.ts
echo "# the pool's yield stretched to N ms, at $commit"
echo "# bun $(bun --version); captured $(date -u +%Y-%m-%dT%H:%M:%SZ); $(nproc) processors; load average at the start: $(cut -d' ' -f1-3 /proc/loadavg)"
echo "# the copy of the tree is printed as <copy>; each file is run $runs time(s) per N"
echo "# lines of yieldToStop that read 'await Bun.sleep(0);' in the commit: $(grep -c '^  await Bun.sleep(0);$' "$shell")"
cp "$shell" "$copy/shell.ts.committed"
for n in "$@"; do
  sed "s/^  await Bun.sleep(0);\$/  await Bun.sleep($n);/" "$copy/shell.ts.committed" > "$shell"
  echo; echo "N = $n   (yieldToStop now reads: $(grep -n '^  await Bun.sleep(' "$shell" | head -n 1 | sed 's/^[0-9]*: *//'))"
  for file in $files; do
    if [ ! -e "$copy/$file" ]; then echo "  $file: not in this commit"; continue; fi
    failed=0; names=$(mktemp)
    for i in $(seq 1 "$runs"); do
      out=$(cd "$copy" && timeout -s KILL 120 bun test "$file" 2>&1); rc=$?
      if [ "$rc" -ne 0 ]; then
        failed=$((failed + 1))
        echo "$out" | grep '^(fail)' | sed -E 's/ \[[0-9.]+m?s\]$//' | sort -u >> "$names"
        [ "$rc" -eq 137 ] && echo "(never ended; stopped at 120 s)" >> "$names"
      fi
    done
    echo "  $file: runs that failed: $failed of $runs"
    [ "$failed" -gt 0 ] && sort "$names" | uniq -c | sed 's/^/    /'
    rm -f "$names"
  done
done
cp "$copy/shell.ts.committed" "$shell"
echo; echo "# load average at the end: $(cut -d' ' -f1-3 /proc/loadavg)"
