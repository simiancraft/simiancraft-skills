#!/usr/bin/env bash
# mutants-v3-slices.sh <checkout> [<checkout> ...]
#
# Runs 00304-2026-12-25-mutants-v3.ts (beside this script) once per checkout given, each on its own
# slice of the edits and all at the same time, then prints every slice's output in slice order and
# one tally summed from the slices' own tally lines. Each checkout must be a scratch checkout of the
# same commit: the mutation script edits production files in place while the tests run.
#
# The names of the checkouts are printed as <checkout 1>, <checkout 2>, and so on.
set -u
[ $# -ge 1 ] || { echo "usage: mutants-v3-slices.sh <checkout> [<checkout> ...]" >&2; exit 2; }
HERE=$(cd "$(dirname "$0")" && pwd -P)
T=$(mktemp -d)
N=$#
echo "mutants-v3-slices: $N slices of 00304-2026-12-25-mutants-v3.ts, one per checkout, at the same time"
i=0
for c in "$@"; do
  i=$((i + 1))
  C=$(cd "$c" && pwd -P)
  echo "checkout $i commit: $(git -C "$C" rev-parse HEAD); changed paths before: $(git -C "$C" status --porcelain | wc -l)"
  ( bun "$HERE/00304-2026-12-25-mutants-v3.ts" "$C" "$i/$N" > "$T/slice-$i.txt" 2>&1
    rc=$?
    echo "slice exit status: $rc" >> "$T/slice-$i.txt"
    sed -i -e "s#$C#<checkout $i>#g" "$T/slice-$i.txt" ) &
done
echo "$(git --version); bun $(bun --version)"
wait
i=0
for c in "$@"; do
  i=$((i + 1))
  echo
  echo "################ slice $i of $N"
  cat "$T/slice-$i.txt"
  echo "changed paths after: $(git -C "$c" status --porcelain | wc -l)"
done
echo
echo "################ all slices"
sum() { cat "$T"/slice-*.txt | awk -v key="$1" -F: 'index($0, key) == 1 { n += $2 } END { print n + 0 }'; }
echo "edits                      : $(sum '  edits                      ')"
echo "fail a test                : $(( $(sum '  killed by the focused files') + $(sum '  killed by the wider run    ') ))  (focused files $(sum '  killed by the focused files'), wider run only $(sum '  killed by the wider run    '))"
echo "pass every test            : $(sum '  SURVIVED                   ')"
echo "retired                    : $(sum '  RETIRED                    ')"
echo "never ended                : $(sum '  never ended                ')"
echo "not applied                : $(sum '  NOT APPLIED                ')"
echo "slices that exited 0       : $(grep -l '^slice exit status: 0$' "$T"/slice-*.txt | wc -l) of $N"
echo "edits that pass every test:"
cat "$T"/slice-*.txt | awk '/^  survivors:$/ { on = 1; next } on && /^    / { print; next } { on = 0 }'
