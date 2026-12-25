#!/usr/bin/env bash
# Probe for issue 279: does a test of skills/fix-github-issue/lib/agent.timeout.test.ts still pass
# when everything it starts shares one processor with shells that do nothing but spin?
#
#   bash test-on-one-processor-v2.sh <checkout> <spinning shells> <runs> [test name pattern]
#
# Version 2 of test-on-one-processor.sh. Two things differ: the processor is taken from
# PROBE_PROCESSOR (5 when unset), so that several probes can run at once on processors of their own,
# and each run prints how long it took and, where one test is run by name, the line bun printed for
# that test with its time.
#
# `bun test` is pinned to the processor with `taskset`, and so is everything it starts; the given
# number of shells spin on the same processor for the length of the probe. With a name pattern the
# one test is run by name (`-t`); without one the whole file is run. bun prints a failed test's line
# twice; a title counts once per run. Nothing is deleted; each run's output is left under $TMPDIR.
set -u
checkout=$1; spin=$2; runs=$3; name=${4:-}
cpu=${PROBE_PROCESSOR:-5}
file=skills/fix-github-issue/lib/agent.timeout.test.ts
echo "test-on-one-processor at $(git -C "$checkout" rev-parse HEAD): $runs runs beside $spin spinning shells, of: bun test $file${name:+ -t '$name'}"
echo "detail load average when the probe began: $(cut -d' ' -f1-3 /proc/loadavg), on $(nproc) processors; processor $cpu"
spinners=()
for _ in $(seq "$spin"); do taskset -c "$cpu" sh -c 'while :; do :; done' & spinners+=($!); done
out=$(mktemp -d)
failed=0
for r in $(seq "$runs"); do
  began=${EPOCHREALTIME/./}
  if [ -n "$name" ]; then
    (cd "$checkout" && env -u CLAUDECODE -u CLAUDE_CODE_ENTRYPOINT NO_COLOR=1 taskset -c "$cpu" bun test "$file" -t "$name" > "$out/$r.txt" 2>&1)
  else
    (cd "$checkout" && env -u CLAUDECODE -u CLAUDE_CODE_ENTRYPOINT NO_COLOR=1 taskset -c "$cpu" bun test "$file" > "$out/$r.txt" 2>&1)
  fi
  rc=$?
  s=$(( (${EPOCHREALTIME/./} - began) / 100000 ))
  [ "$rc" -ne 0 ] && failed=$((failed + 1))
  echo "detail run $r: exit code $rc; $(grep -E '^ *[0-9]+ (pass|fail)$' "$out/$r.txt" | tr -s ' \n' ' '); the run took $((s / 10)).$((s % 10)) s"
  [ -n "$name" ] && grep -E '^\(pass\) ' "$out/$r.txt" | sed 's/^/detail run '"$r"':   /'
  grep -E '^\((fail)\) ' "$out/$r.txt" | sort -u | sed 's/^/detail run '"$r"':   /'
  grep -E '^      at <anonymous> ' "$out/$r.txt" | sed -E 's#\(.*/(skills/[^)]*)\)#(\1)#' | sort -u | sed 's/^ */detail run '"$r"':   failed assertion /'
done
for s in "${spinners[@]}"; do kill "$s" 2>/dev/null; done
echo "RESULT runs that failed: $failed of $runs"
for f in "$out"/*.txt; do grep -E '^\(fail\) ' "$f" | sed -E 's/ \[[0-9.]+m?s\]$//' | sort -u; done | sort | uniq -c | sed -E 's/^ *([0-9]+) \(fail\) (.*)$/RESULT failed in \1 of '"$runs"' runs: \2/'
exit 0
