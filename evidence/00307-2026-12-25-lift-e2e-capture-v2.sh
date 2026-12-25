#!/usr/bin/env bash
# Runs every scene of 00307-2026-12-25-lift-e2e-v2.sh at three checkouts and writes one transcript
# per checkout plus a summary. The scenes of one checkout run side by side; the checkouts run one
# after another.
#   00307-2026-12-25-lift-e2e-capture-v2.sh <base checkout> <reviewed checkout> <head checkout> <output directory>
set -u
HERE=$(cd "$(dirname "$0")" && pwd); BASE=$1; REVIEWED=$2; HEAD=$3; OUT=$4
SCENES='S W R P N Q L C D A B H U X Z O M K Y F T'
T=$(mktemp -d); mkdir -p "$OUT"
checkout_of() { case "$1" in base) echo "$BASE" ;; reviewed) echo "$REVIEWED" ;; head) echo "$HEAD" ;; esac; }
for side in base reviewed head; do
  for sc in $SCENES; do
    (timeout 400 "$HERE/00307-2026-12-25-lift-e2e-v2.sh" "$(checkout_of $side)" "$sc" > "$T/$side-$sc.txt" 2>&1) &
  done; wait
done
for side in base reviewed head; do
  c=$(git -C "$(checkout_of $side)" rev-parse HEAD)
  f="$OUT/00307-2026-12-25-lift-e2e-v2-at-$side-${c:0:7}.txt"
  {
    echo "# The burn-down driver, unmodified, against a stand-in tracker: a dead letter lifted while a run is going"
    echo "# checkout: $c ($side); bun $(bun --version); captured $(date -u +%Y-%m-%dT%H:%M:%SZ)"
    echo "# one run of: 00307-2026-12-25-lift-e2e-v2.sh <checkout> <scene>, for scenes $SCENES"
    echo "# <W> is the scene's fixture directory, <skills> the checkout's skills folder, <A> the pull request's first commit, <B> a later commit"
    for sc in $SCENES; do echo; echo "==================== scene $sc ===================="; cat "$T/$side-$sc.txt"; done
  } > "$f"
done
{
  echo "# Summary of 00307-2026-12-25-lift-e2e-v2.sh over scenes $SCENES"
  for side in base reviewed head; do echo "# $side $(git -C "$(checkout_of $side)" rev-parse HEAD)"; done
  echo "# captured $(date -u +%Y-%m-%dT%H:%M:%SZ); every figure below is read from the three transcripts"
  echo "# turns are appraiser/prover/reviewer/coder/coder-revise; 'unknown' counts tracker calls the stand-in did not know"
  echo
  printf '%-5s %-9s %-8s %-11s %-9s %-15s %-7s %-10s %-8s %-6s\n' scene at resumed not-resumed 'issue 7' 'pull request 9' merges turns unknown exit
  for sc in $SCENES; do for side in base reviewed head; do f="$T/$side-$sc.txt"
    end=$(sed -n '/^end:/,$p' "$f")
    printf '%-5s %-9s %-8s %-11s %-9s %-15s %-7s %-10s %-8s %-6s\n' "$sc" "$side" \
      "$(grep -o "naming 'resumed mid-run': [0-9]*" "$f" | grep -o '[0-9]*$')" \
      "$(grep -o "lifted': [0-9]*" "$f" | grep -o '[0-9]*$')" \
      "$(printf '%s\n' "$end" | grep -o 'issue 7: [A-Z]*' | tail -1 | cut -d' ' -f3)" \
      "$(printf '%s\n' "$end" | grep -o 'pull request 9: [A-Z]*' | tail -1 | cut -d' ' -f4)" \
      "$(printf '%s\n' "$end" | grep -o '[0-9]* merge commit' | tail -1 | cut -d' ' -f1)" \
      "$(printf '%s\n' "$end" | grep -o 'appraiser [0-9]*, prover [0-9]*, reviewer [0-9]*, coder [0-9]*, coder-revise [0-9]*' | tail -1 | grep -o '[0-9]*' | paste -sd/)" \
      "$(printf '%s\n' "$end" | grep -o 'did not know: [0-9]*' | tail -1 | grep -o '[0-9]*$')" \
      "$(grep -o 'the driver exited with status [0-9]*' "$f" | grep -o '[0-9]*$' | paste -sd,)"
  done; done
  for pair in 'base head' 'reviewed head' 'base reviewed'; do
    set -- $pair
    echo
    echo "lines that differ between the $1 run and the $2 run of a scene (the first line, which names the commit, aside):"
    for sc in $SCENES; do
      printf '  %s: %s\n' "$sc" "$(diff <(tail -n +2 "$T/$1-$sc.txt") <(tail -n +2 "$T/$2-$sc.txt") | grep -c '^[<>]')"
    done
  done
  echo
  echo "harness notes (a wait that ran out, a lift with no label to remove), by run:"
  (cd "$T" && grep -HE '^  \((the|issue [0-9]+ carries)' *.txt | sed 's/\.txt:/: /; s/^/  /') || echo "  none"
} > "$OUT/00307-2026-12-25-lift-e2e-v2-summary.txt"
cat "$OUT/00307-2026-12-25-lift-e2e-v2-summary.txt"
