#!/usr/bin/env bash
# Usage: compare-captures-v3.sh <evidence commit>   (run inside any clone that has the commit)
# For each stored probe that was run unchanged at 7cb7f4e (with main at d9b6ce5) and again at
# 719d240 (with main at 35eac14), prints how many of the lines that do not vary between runs
# (RESULT lines, and the line naming the probe and its commit) differ, and the lines themselves,
# with commit ids replaced by a placeholder. The blocks of a transcript are in the same order in
# both captures, so the lines are compared in order. Reads the transcripts with git show.
set -u
E=$1; P=evidence/00283-2026-12-25
lines() { git show "$E:$P-$1.txt" | grep -E '^(RESULT|probe-|command-exit-time|test-on-one-processor)' | sed -E 's/[0-9a-f]{40}/<commit>/g; s/ +$//'; }
total=0
while read -r old new; do
  d=$(diff <(lines "$old") <(lines "$new"))
  n=$(printf '%s\n' "$d" | grep -c '^[<>]')
  total=$((total + n))
  echo "$(lines "$new" | wc -l) lines compared, $n differ: $old.txt against $new.txt"
  [ "$n" -gt 0 ] && printf '%s\n' "$d" | grep '^[<>]' | sed 's/^</    earlier: /; s/^>/    now:     /'
done <<'PAIRS'
probe-detached-before-at-d9b6ce5 probe-detached-before-at-35eac14
probe-detached-after-at-7cb7f4e probe-detached-after-at-719d240
probe-detached-held-at-7cb7f4e probe-detached-held-at-719d240
probe-detached-no-user-manager-at-7cb7f4e probe-detached-no-user-manager-at-719d240
probe-detached-held-no-user-manager-at-7cb7f4e probe-detached-held-no-user-manager-at-719d240
probe-unit-after-return-at-7cb7f4e probe-unit-after-return-at-719d240
probe-stop-at-7cb7f4e probe-stop-at-719d240
service-stop-held-at-7cb7f4e service-stop-held-at-719d240
service-stop-reads-fail-at-7cb7f4e service-stop-reads-fail-at-719d240
first-show-fails-at-7cb7f4e first-show-fails-at-719d240
probe-driver-ended-at-7cb7f4e probe-driver-ended-at-719d240
probe-driver-killed-child-ignores-term-at-7cb7f4e probe-driver-killed-child-ignores-term-at-719d240
probe-driver-plain-at-7cb7f4e probe-driver-plain-at-719d240
probe-service-stop-at-7cb7f4e probe-service-stop-at-719d240
probe-service-stop-run-at-7cb7f4e probe-service-stop-run-at-719d240
probe-bindsto-names-at-7cb7f4e probe-bindsto-names-at-719d240
command-exit-time-at-7cb7f4e command-exit-time-at-719d240
PAIRS
echo "lines that differ in all: $total"
