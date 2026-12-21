#!/usr/bin/env bash
# Usage: compare-captures-v2.sh <evidence commit>   (run inside any clone that has the commit)
# For each stored probe that was run unchanged at 3829ea5 and again at 306a580, prints how many of
# the lines that do not vary between runs (RESULT lines, and the line naming the probe and its
# commit) differ, and the lines themselves, with commit ids replaced by a placeholder. Where the
# earlier transcript holds blocks for several commits, only its 3829ea5 blocks are compared. Reads
# the transcripts with git show.
set -u
E=$1; P=evidence/00283-2026-12-20
OLD=3829ea5f87db40c7d1f2d2fc162d5d561a1af6fc; NEW=306a5800bd460967a743ce6bf66d1540e53184ce
block() {
  git show "$E:$P-$1.txt" | awk -v sha="$2" -v whole="$3" '
    /^probe-.* at [0-9a-f]{40}/ { on = index($0, sha) > 0 }
    (on || whole == "whole") && /^(RESULT|probe-)/' | sed -E 's/[0-9a-f]{40}/<commit>/g'
}
total=0
while read -r old new whole; do
  d=$(diff <(block "$old" "$OLD" "${whole:-}") <(block "$new" "$NEW" "${whole:-}"))
  n=$(printf '%s\n' "$d" | grep -c '^[<>]')
  total=$((total + n))
  echo "$(block "$new" "$NEW" "${whole:-}" | wc -l) lines compared, $n differ: $old.txt against $new.txt"
  [ "$n" -gt 0 ] && printf '%s\n' "$d" | grep '^[<>]' | sed 's/^</    at 3829ea5: /; s/^>/    at 306a580: /'
done <<'PAIRS'
probe-detached-after-at-3829ea5 probe-detached-after-at-306a580
probe-detached-held-at-3829ea5 probe-detached-held-at-306a580
probe-detached-no-user-manager-at-3829ea5 probe-detached-no-user-manager-at-306a580
probe-detached-held-no-user-manager-at-3829ea5 probe-detached-held-no-user-manager-at-306a580
probe-stop-at-3829ea5 probe-stop-at-306a580
probe-driver-ended-at-3829ea5 probe-driver-ended-at-306a580
probe-driver-killed-child-ignores-term-at-3829ea5 probe-driver-killed-child-ignores-term-at-306a580
probe-driver-plain-at-3829ea5 probe-driver-plain-at-306a580
probe-service-stop-at-3829ea5 probe-service-stop-at-306a580
probe-service-stop-run-at-3829ea5 probe-service-stop-run-at-306a580
probe-bindsto-names-at-3829ea5 probe-bindsto-names-at-306a580 whole
PAIRS
echo "lines that differ in all: $total"
