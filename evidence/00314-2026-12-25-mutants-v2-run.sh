#!/usr/bin/env bash
# Runs 00314-2026-12-25-mutants-v2.ts over one or more clean checkouts of the same commit, one slice
# of the edit list per checkout, and prints one transcript.
# Usage: 00314-2026-12-25-mutants-v2-run.sh <checkout> [<checkout> ...]
# Each checkout must have had `bun install --frozen-lockfile`. Checkout paths are printed as
# <checkout-N> and the home directory as <home>.
set -u
here=$(cd "$(dirname "$0")" && pwd -P)
work=$(mktemp -d)
count=$#
start=$(date +%s)
index=0
pids=()
for checkout in "$@"; do
  bun "$here/00314-2026-12-25-mutants-v2.ts" "$checkout" "$index" "$count" >"$work/slice$index.out" 2>&1 &
  pids+=("$!")
  index=$((index + 1))
done
for pid in "${pids[@]}"; do wait "$pid"; done
end=$(date +%s)

{
  echo "commit: $(git -C "$1" rev-parse HEAD)"
  echo "bun: $(bun --version)"
  echo "date: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "command: 00314-2026-12-25-mutants-v2-run.sh <checkout-0> ... <checkout-$((count - 1))> ($count slices, one checkout each)"
  echo "wall time: $((end - start)) seconds"
  echo "each edit: tsc --noEmit, then the four test files (work-lanes, resume, review-freshness, pressure) as four processes, CLAUDECODE unset"
  echo "paths: checkouts are shown as <checkout-N>, the home directory as <home>"
  echo
  echo "# baselines (one per slice)"
  grep -h '^RESULT baseline' "$work"/slice*.out
  echo
  echo "# edits"
  grep -h '^RESULT' "$work"/slice*.out | grep -v '^RESULT baseline' | sort -k2,2V
  echo
  grep -h '^COUNT' "$work"/slice*.out
  echo "TOTAL edits=$(grep -h '^RESULT' "$work"/slice*.out | grep -vc '^RESULT baseline') killed=$(grep -h '^RESULT [^ ]* killed' "$work"/slice*.out | wc -l) survived=$(grep -h '^RESULT [^ ]* SURVIVED' "$work"/slice*.out | wc -l) broken=$(grep -h '^RESULT [^ ]* BROKEN' "$work"/slice*.out | wc -l) type-errors=$(grep -h '^RESULT' "$work"/slice*.out | grep -vc ' tsc=0 ')"
  echo
  echo "# anything a slice printed that is not a RESULT, COUNT, commit, or slice line"
  grep -hv '^RESULT\|^COUNT\|^commit:\|^slice:' "$work"/slice*.out || echo "(nothing)"
  echo
  echo "# checkouts after the pass"
  index=0
  for checkout in "$@"; do
    echo "<checkout-$index>: $(git -C "$checkout" status --porcelain | wc -l) changed or untracked paths, HEAD $(git -C "$checkout" rev-parse HEAD)"
    index=$((index + 1))
  done
} | {
  script="cat"
  index=0
  args=()
  for checkout in "$@"; do
    args+=(-e "s#$(cd "$checkout" && pwd -P)#<checkout-$index>#g")
    index=$((index + 1))
  done
  sed "${args[@]}" -e "s#$HOME#<home>#g"
}
rm -f "$work"/slice*.out
rmdir "$work"
