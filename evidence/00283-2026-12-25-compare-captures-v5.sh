#!/usr/bin/env bash
# Usage: compare-captures-v5.sh <evidence commit>   (run inside any clone that has the commit)
# For each stored probe that was run unchanged at 6b079b7 and again at a0cc7f1 (main at 35eac14 both
# times), prints how many of the lines that do not vary between runs (RESULT lines, and the line
# naming the probe and its commit) differ, and the lines themselves, with commit ids replaced by a
# placeholder. Blocks (from a `$ ` line to the next) are compared in order. Where the two captures
# hold different sets of blocks, the third word says which are compared: `head` keeps the blocks
# that name the capture's own head, and `first5` keeps the first five. Reads with git show.
set -u
E=$1; P=evidence/00283-2026-12-25
OLD=6b079b7175087f015749ed59f1391ba766ae57e5; NEW=a0cc7f1c47b4e27fd62f9be98d98f2f2d4b23630
naming() { awk -v c="$1" '/^\$ /{ if (keep) printf "%s", buf; buf=""; keep=0; started=1 } started { buf = buf $0 "\n"; if (index($0, c)) keep=1 } END { if (keep) printf "%s", buf }'; }
first() { awk -v n="$1" '/^\$ /{ b++ } b >= 1 && b <= n'; }
pick() { case $1 in all) cat ;; head) naming "$2" ;; first5) first 5 ;; esac; }
lines() { git show "$E:$P-$1.txt" | pick "$2" "$3" | grep -E '^(RESULT|probe-|command-exit-time|test-on-one-processor)' | sed -E 's/[0-9a-f]{40}/<commit>/g; s/ +$//'; }
total=0; compared=0
while read -r old new how; do
  d=$(diff <(lines "$old" "$how" "$OLD") <(lines "$new" "$how" "$NEW"))
  n=$(printf '%s\n' "$d" | grep -c '^[<>]')
  c=$(lines "$new" "$how" "$NEW" | wc -l)
  total=$((total + n)); compared=$((compared + c))
  echo "$c lines compared ($how), $n differ: $old.txt against $new.txt"
  [ "$n" -gt 0 ] && printf '%s\n' "$d" | grep '^[<>]' | sed 's/^</    earlier: /; s/^>/    now:     /'
done <<'PAIRS'
probe-detached-before-at-35eac14-02 probe-detached-before-at-35eac14-03 all
probe-detached-after-at-6b079b7 probe-detached-after-at-a0cc7f1 all
probe-detached-held-at-6b079b7 probe-detached-held-at-a0cc7f1 all
probe-detached-no-user-manager-at-6b079b7 probe-detached-no-user-manager-at-a0cc7f1 all
probe-detached-held-no-user-manager-at-6b079b7 probe-detached-held-no-user-manager-at-a0cc7f1 all
probe-unit-after-return-at-6b079b7 probe-unit-after-return-at-a0cc7f1 all
probe-stop-at-6b079b7 probe-stop-at-a0cc7f1 all
service-stop-held-at-6b079b7 service-stop-held-at-a0cc7f1 all
service-stop-reads-fail-at-6b079b7 service-stop-reads-fail-at-a0cc7f1 all
first-show-fails-at-6b079b7 first-show-fails-at-a0cc7f1 all
probe-driver-ended-at-6b079b7 probe-driver-ended-at-a0cc7f1 all
probe-driver-killed-child-ignores-term-at-6b079b7 probe-driver-killed-child-ignores-term-at-a0cc7f1 all
probe-driver-plain-at-6b079b7 probe-driver-plain-at-a0cc7f1 all
probe-service-stop-at-6b079b7 probe-service-stop-at-a0cc7f1 all
probe-service-stop-run-at-6b079b7 probe-service-stop-run-at-a0cc7f1 all
service-names-at-6b079b7 service-names-at-a0cc7f1 all
service-ends-other-names-at-6b079b7 service-ends-other-names-at-a0cc7f1 all
service-stop-held-other-names-at-6b079b7 service-stop-held-other-names-at-a0cc7f1 all
bindsto-escapes-at-6b079b7 bindsto-escapes-at-a0cc7f1 all
PAIRS
echo "lines compared in all: $compared; lines that differ in all: $total"
