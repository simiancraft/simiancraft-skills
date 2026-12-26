#!/usr/bin/env bash
# What a merge of the base into the branch brought, read from four commits with git alone; nothing
# is checked out and nothing is written. Run it from any clone that holds all four.
#
#   bash <this file> <old base> <old head> <new base> <new head>
set -u
OB=$(git rev-parse "$1"); OH=$(git rev-parse "$2"); NB=$(git rev-parse "$3"); NH=$(git rev-parse "$4")
lib=skills/fix-github-issue/lib
own="$lib/staleness.ts $lib/staleness.test.ts skills/fix-github-issue/references/pipeline.md skills/prove-work-on-github/references/freshness-and-reproof.md"
echo "old base $OB"; echo "old head $OH"; echo "new base $NB"; echo "new head $NH"
echo "new head's parents: $(git rev-parse "$NH^1") $(git rev-parse "$NH^2")"
echo "old head is an ancestor of the new head: $(git merge-base --is-ancestor "$OH" "$NH" && echo yes || echo no)"
echo "new base is an ancestor of the new head: $(git merge-base --is-ancestor "$NB" "$NH" && echo yes || echo no)"

echo; echo "1. The change, as git diff --numstat <base> <head>: old pair, then new pair"
git diff --numstat "$OB" "$OH"; echo "--"; git diff --numstat "$NB" "$NH"
a=$(git diff "$OB" "$OH" | git patch-id --stable | cut -d' ' -f1)
b=$(git diff "$NB" "$NH" | git patch-id --stable | cut -d' ' -f1)
echo "patch id, old pair: $a"; echo "patch id, new pair: $b"; echo "equal: $([ "$a" = "$b" ] && echo yes || echo no)"

echo; echo "2. The change's own files: the same blob at the old head and the new head?"
for f in $own; do
  x=$(git rev-parse "$OH:$f"); y=$(git rev-parse "$NH:$f")
  [ "$x" = "$y" ] && echo "same       $f" || echo "DIFFERENT  $f"
done
echo "lines of pipeline.md that differ between the old head and the new head:"
git diff -U0 "$OH" "$NH" -- skills/fix-github-issue/references/pipeline.md | grep -E '^(@@|[+-][^+-])'

echo; echo "3. What the merge brought to the head: $(git diff --name-only "$OH" "$NH" | wc -l) paths"
git diff --name-only "$OH" "$NH" | awk -F/ '{ print $1 "/" $2 }' | sort | uniq -c
echo "among them lockfile, manifest, lint, type, and workflow configuration: $(git diff --name-only "$OH" "$NH" | grep -cE '^(bun\.lock|bun\.lockb|package\.json|biome\.jsonc?|tsconfig.*\.json|\.github/)')"

echo; echo "4. What staleness.ts imports, and whether the merge changed it"
git show "$NH:$lib/staleness.ts" | grep -E "^import .* from '\./" | while read -r line; do
  file=$(echo "$line" | sed -E "s/.*from '\.\/([^']+)'.*/\1/")
  x=$(git rev-parse "$OH:$lib/$file"); y=$(git rev-parse "$NH:$lib/$file")
  echo "$([ "$x" = "$y" ] && echo 'same      ' || echo 'DIFFERENT ') $lib/$file   ($line)"
done

echo; echo "5. Production files that name the freshness functions at the new head, and whether the merge changed them"
names='importClosure|walkImports|staleAgainstBase|behindBeyondNoise'
git grep -lE "$names" "$NH" -- 'skills/*.ts' | sed "s/^$NH://" | grep -v '\.test\.ts$' | while read -r f; do
  x=$(git rev-parse -q --verify "$OH:$f" || echo absent); y=$(git rev-parse "$NH:$f")
  echo "$([ "$x" = "$y" ] && echo 'same      ' || echo 'DIFFERENT ') $f"
done
echo "lines the merge added or removed that name one of them: $(git diff "$OH" "$NH" | grep -E '^[+-]' | grep -cE "$names")"
echo "the lines that name them, old head against new head (the text with its line number removed):"
for c in "$OH" "$NH"; do
  git grep -nE "$names" "$c" -- 'skills/*.ts' | grep -v '\.test\.ts:' | grep -v "$lib/staleness.ts" | sed -E "s/^$c://; s/:[0-9]+:/: /" | sha256sum | cut -c1-16
done
