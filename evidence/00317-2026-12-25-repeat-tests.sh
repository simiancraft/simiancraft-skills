#!/usr/bin/env bash
# Repeats each focused test file on the checkout as committed and tallies the runs that fail.
# Run from the root of a checkout: bash repeat-tests.sh [runs per file, default 150]
# The checkout's absolute path is printed as <checkout>.
runs=${1:-150}
here=$(pwd -P)
{
  echo "# repeated runs of each focused test file, nothing edited"
  echo "# commit checked out: $(git rev-parse HEAD)"
  echo "# bun $(bun --version); captured $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "# $(nproc) processors; load average at the start: $(cut -d' ' -f1-3 /proc/loadavg)"
  echo "# the checkout's absolute path is printed as <checkout>"
  echo "\$ git status --porcelain"
  git status --porcelain
  echo "[end of status]"
  echo
  for file in \
    skills/burn-down-github-issues/loop.opening.test.ts \
    skills/fix-github-issue/lib/pool.test.ts \
    skills/burn-down-github-issues/lib/admission.test.ts \
    skills/burn-down-github-issues/loop.source.test.ts; do
    failed=0
    names=$(mktemp)
    first=""
    for i in $(seq 1 "$runs"); do
      out=$(bun test "$file" 2>&1)
      rc=$?
      if [ "$rc" -ne 0 ]; then
        failed=$((failed + 1))
        echo "$out" | grep '^(fail)' | sed -E 's/ \[[0-9.]+m?s\]$//' | sort -u >>"$names"
        [ -z "$first" ] && first="run $i, exit $rc:
$out"
      fi
    done
    echo "\$ bun test $file    (repeated $runs times)"
    echo "runs that failed: $failed of $runs"
    if [ "$failed" -gt 0 ]; then
      echo "failing tests, with the number of runs each failed in:"
      sort "$names" | uniq -c
      echo "--- output of the first failing run ---"
      echo "$first"
      echo "--- end ---"
    fi
    rm -f "$names"
    echo
  done
  echo "# load average at the end: $(cut -d' ' -f1-3 /proc/loadavg)"
} | sed "s#$here#<checkout>#g"
