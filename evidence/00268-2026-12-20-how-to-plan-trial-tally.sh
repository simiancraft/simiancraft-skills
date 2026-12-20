#!/usr/bin/env bash
# Tally of the how-to-plan reader trial transcripts (second version of the trial scripts).
#
# Usage:
#   bash 00268-2026-12-20-how-to-plan-trial-tally.sh <transcript> [<transcript> ...]
#
# Reads only the per-run header lines each transcript already carries
# ("===== arm=arm3 run=2 model=... asks=yes names-path=yes says-pending=no ...") and the
# "armN: commit ..." or "armN: skill commit ..." lines, and prints one row per arm. It runs no
# session. "asks and names path" counts the runs whose header has both asks=yes and
# names-path=yes: a reply that asks about deleting and gives the plan's file name.
set -euo pipefail

printf '%-58s %-5s %-12s %-18s %4s %5s %11s %20s %13s %6s\n' transcript arm commit model runs asks names-path asks-and-names-path says-pending failed
for f in "$@"; do
  name=$(basename "$f")
  for arm in $(grep -o '^===== arm=arm[0-9]*' "$f" | sed 's/^===== arm=//' | sort -u); do
    commit=$(grep -E "^$arm: (skill )?commit " "$f" | head -n 1 | awk '{ print $NF }' | cut -c1-12)
    rows=$(grep "^===== arm=$arm " "$f")
    model=$(printf '%s\n' "$rows" | grep -o 'model=[^ ]*' | sort -u | sed 's/^model=//' | paste -sd,)
    printf '%-58s %-5s %-12s %-18s %4s %5s %11s %20s %13s %6s\n' "$name" "$arm" "$commit" "$model" \
      "$(printf '%s\n' "$rows" | wc -l | tr -d ' ')" \
      "$(printf '%s\n' "$rows" | grep -c ' asks=yes ' || true)" \
      "$(printf '%s\n' "$rows" | grep -c ' names-path=yes ' || true)" \
      "$(printf '%s\n' "$rows" | grep -c ' asks=yes names-path=yes ' || true)" \
      "$(printf '%s\n' "$rows" | grep -c ' says-pending=yes ' || true)" \
      "$(printf '%s\n' "$rows" | grep -vc ' error=false ' || true)"
  done
done
