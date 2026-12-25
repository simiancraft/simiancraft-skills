#!/usr/bin/env bash
# Runs every scene of 00307-2026-12-25-lift-e2e.sh at two checkouts side by side and writes one
# transcript per checkout plus a summary.
#   00307-2026-12-25-lift-e2e-capture.sh <base checkout> <head checkout> <output directory>
set -u
HERE=$(cd "$(dirname "$0")" && pwd); BASE=$1; HEAD=$2; OUT=$3
SCENES='S W R P N Q L C D'
T=$(mktemp -d); mkdir -p "$OUT"
for sc in $SCENES; do
  (timeout 400 "$HERE/00307-2026-12-25-lift-e2e.sh" "$BASE" "$sc" > "$T/base-$sc.txt" 2>&1) &
  (timeout 400 "$HERE/00307-2026-12-25-lift-e2e.sh" "$HEAD" "$sc" > "$T/head-$sc.txt" 2>&1) &
done; wait
b=$(git -C "$BASE" rev-parse HEAD); h=$(git -C "$HEAD" rev-parse HEAD)
for side in base head; do
  if [ $side = base ]; then c=$b; else c=$h; fi
  f="$OUT/00307-2026-12-25-lift-e2e-at-$side-${c:0:7}.txt"
  {
    echo "# The burn-down driver, unmodified, against a stand-in tracker: a dead letter lifted while a run is going"
    echo "# checkout: $c ($side); bun $(bun --version); captured $(date -u +%Y-%m-%dT%H:%M:%SZ)"
    echo "# one run of: 00307-2026-12-25-lift-e2e.sh <checkout> <scene>, for scenes $SCENES"
    echo "# <W> is the scene's fixture directory, <skills> the checkout's skills folder, <A> the pull request's first commit, <B> a later commit"
    for sc in $SCENES; do echo; echo "==================== scene $sc ===================="; cat "$T/$side-$sc.txt"; done
  } > "$f"
done
{
  echo "# Summary of 00307-2026-12-25-lift-e2e.sh over scenes $SCENES"
  echo "# base $b"
  echo "# head $h"
  echo "# captured $(date -u +%Y-%m-%dT%H:%M:%SZ); every figure below is read from the two transcripts"
  echo
  printf '%-5s %-5s %-8s %-11s %-13s %-15s %-7s %-34s %-8s\n' scene at resumed not-resumed 'issue 7' 'pull request 9' merges 'turns (prover/reviewer/coder/revise)' unknown
  for sc in $SCENES; do for side in base head; do f="$T/$side-$sc.txt"
    end=$(sed -n '/^end:/,$p' "$f" | tail -n +1)
    printf '%-5s %-5s %-8s %-11s %-13s %-15s %-7s %-34s %-8s\n' "$sc" "$side" \
      "$(grep -o "naming 'resumed mid-run': [0-9]*" "$f" | grep -o '[0-9]*$')" \
      "$(grep -o "lifted': [0-9]*" "$f" | grep -o '[0-9]*$')" \
      "$(printf '%s\n' "$end" | grep -o 'issue 7: [A-Z]*' | tail -1 | cut -d' ' -f3)" \
      "$(printf '%s\n' "$end" | grep -o 'pull request 9: [A-Z]*' | tail -1 | cut -d' ' -f4)" \
      "$(printf '%s\n' "$end" | grep -o '[0-9]* merge commit' | tail -1 | cut -d' ' -f1)" \
      "$(printf '%s\n' "$end" | grep -o 'prover [0-9]*, reviewer [0-9]*, coder [0-9]*, coder-revise [0-9]*' | tail -1 | grep -o '[0-9]*' | paste -sd/)" \
      "$(printf '%s\n' "$end" | grep -o 'did not know: [0-9]*' | tail -1 | grep -o '[0-9]*$')"
  done; done
  echo
  echo "lines that differ between the base's and the head's run of a scene (the first line, which names the commit, aside):"
  for sc in $SCENES; do
    printf '  %s: %s\n' "$sc" "$(diff <(tail -n +2 "$T/base-$sc.txt") <(tail -n +2 "$T/head-$sc.txt") | grep -c '^[<>]')"
  done
  echo
  echo "harness notes (a wait that ran out, a lift with no label to remove), by run:"
  (cd "$T" && grep -HE '^  \((the|issue [0-9]+ carries)' *.txt | sed 's/\.txt:/: /; s/^/  /') || echo "  none"
} > "$OUT/00307-2026-12-25-lift-e2e-summary.txt"
cat "$OUT/00307-2026-12-25-lift-e2e-summary.txt"
