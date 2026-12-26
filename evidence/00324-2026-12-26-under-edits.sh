#!/usr/bin/env bash
# under-edits.sh <a clean checkout of the head> <ids, comma separated>
#
# For each named edit of mutants.ts (beside this script): the edit is applied to the checkout,
# tracker-probe.ts is run there over the real gh (tracker-run.sh), the file is restored, and the
# scenes whose result differs from the unedited run are printed (scene-diff.ts). The unedited run
# is made first. Shows what an edit the tests let through does to the head's behaviour.
set -u
here=$(cd "$(dirname "$0")" && pwd -P)
checkout=$(cd "$1" && pwd -P)
f() { ls "$here"/*"$1" | head -1; }
work=$(mktemp -d)
echo "commit: $(git -C "$checkout" rev-parse HEAD)"
echo "gh: $(gh --version | head -1)"
echo "bun: $(bun --version)"
bash "$(f tracker-run.sh)" "$checkout" "$(f tracker-probe.ts)" > "$work/unedited.txt" 2>&1
echo "the unedited run: $(grep -c '^[SWXYF][0-9]*[abc]*\. ' "$work/unedited.txt") scenes; $(grep 'probe exit' "$work/unedited.txt")"
echo
cd "$checkout" && NO_COLOR=1 ONLY=$2 \
  RUN="bash '$(f tracker-run.sh)' . '$(f tracker-probe.ts)' > '$work/edited.txt' 2>&1; bun '$(f scene-diff.ts)' '$work/unedited.txt' '$work/edited.txt'" \
  bun "$(f mutants.ts)"
