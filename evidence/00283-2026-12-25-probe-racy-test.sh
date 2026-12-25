#!/usr/bin/env bash
# Probe for issue 279: how often does skills/fix-github-issue/lib/agent.timeout.test.ts fail with
# nothing in the tree changed? The file is run whole, one run after another, as `bun test` runs it
# inside the gate, and the tests that failed are counted by title.
#
#   bash probe-racy-test.sh <checkout> [runs]
#
# bun prints a failed test's line twice (where it ran, and in its summary); a run counts once.
# Nothing is deleted; each run's output is left under $TMPDIR.
set -u
checkout=$1; runs=${2:-10}
file=skills/fix-github-issue/lib/agent.timeout.test.ts
echo "probe-racy-test at $(git -C "$checkout" rev-parse HEAD), $runs runs of: bun test $file"
echo "detail load average when the probe began: $(cut -d' ' -f1-3 /proc/loadavg), on $(nproc) processors"
out=$(mktemp -d)
failed=0
for r in $(seq "$runs"); do
  (cd "$checkout" && env -u CLAUDECODE -u CLAUDE_CODE_ENTRYPOINT NO_COLOR=1 bun test "$file" > "$out/$r.txt" 2>&1)
  rc=$?
  [ "$rc" -ne 0 ] && failed=$((failed + 1))
  echo "detail run $r: exit code $rc; $(grep -E '^ *[0-9]+ (pass|fail)$' "$out/$r.txt" | tr -s ' \n' ' ')"
  grep -E '^\(fail\) ' "$out/$r.txt" | sort -u | sed 's/^/detail run '"$r"':   /'
  if [ "$rc" -ne 0 ] && [ "$failed" -eq 1 ]; then
    echo "detail run $r, the first failure as bun printed it:"
    awk '/^error:/{on=1} on{print "    " $0} /^\(fail\)/{on=0}' "$out/$r.txt"
  fi
done
echo "RESULT runs that failed: $failed of $runs"
for f in "$out"/*.txt; do grep -E '^\(fail\) ' "$f" | sed -E 's/ \[[0-9.]+m?s\]$//' | sort -u; done | sort | uniq -c | sed -E 's/^ *([0-9]+) \(fail\) (.*)$/RESULT failed in \1 of '"$runs"' runs: \2/'
exit 0
