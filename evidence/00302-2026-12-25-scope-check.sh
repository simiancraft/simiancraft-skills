#!/usr/bin/env bash
# What the change touched and what it left alone, read from two commits with git show; nothing is
# checked out and nothing is written. Run it from any checkout that holds both commits.
#
#   bash <this file> <base commit> <head commit>
set -u
base=$1
head=$2
lib=skills/fix-github-issue/lib/staleness.ts
doc=skills/fix-github-issue/references/pipeline.md

echo "base $(git rev-parse "$base")"
echo "head $(git rev-parse "$head")"

echo
echo "== files the change touches (added, removed, file)"
git diff --numstat "$base" "$head"

echo
echo "== top-level functions of $lib: same text at both commits?"
body() { git show "$1:$lib" | awk -v name="$2" '
  $0 ~ "^(export )?function " name "[(<]" { on = 1 }
  on { print }
  on && /^}/ { exit }'; }
names=$( { git show "$base:$lib"; git show "$head:$lib"; } | sed -nE 's/^(export )?function ([A-Za-z0-9_]+).*/\2/p' | sort -u)
for name in $names; do
  b=$(body "$base" "$name" | sha1sum | cut -c1-12)
  h=$(body "$head" "$name" | sha1sum | cut -c1-12)
  empty=$(printf '' | sha1sum | cut -c1-12)
  if [ "$b" = "$empty" ]; then state="new at the head"
  elif [ "$h" = "$empty" ]; then state="gone at the head"
  elif [ "$b" = "$h" ]; then state="same"
  else state="CHANGED"; fi
  printf '  %-34s %s\n' "$name" "$state"
done

echo
echo "== exports of $lib that differ"
diff <(git show "$base:$lib" | grep -E '^export ' | sed -E 's/[({=].*//' ) <(git show "$head:$lib" | grep -E '^export ' | sed -E 's/[({=].*//') | grep '^[<>]' || echo "  none"

echo
echo "== the first-pass pattern (what was followed before) occurs once at each commit"
pattern="(?:from|import\\s*\\(|import|require\\s*\\()\\s*['\"]([^'\"]+)['\"]"
for c in "$base" "$head"; do
  printf '  %s  %s\n' "$(git rev-parse --short=12 "$c")" "$(git show "$c:$lib" | grep -cF "$pattern")"
done

echo
echo "== the cap"
for c in "$base" "$head"; do
  printf '  %s  %s\n' "$(git rev-parse --short=12 "$c")" "$(git show "$c:$lib" | grep -E '^export const CLOSURE_CAP')"
done

echo
echo "== callers and neighbours: same blob at both commits?"
for f in skills/fix-github-issue/lib/pipeline.ts skills/fix-github-issue/lib/lane.ts skills/burn-down-github-issues/loop.ts skills/fix-github-issue/lib/config.ts; do
  b=$(git rev-parse "$base:$f")
  h=$(git rev-parse "$head:$f")
  printf '  %-48s %s\n' "$f" "$([ "$b" = "$h" ] && echo same || echo CHANGED)"
done

echo
echo "== the freshness table in $doc at the head: cells per row"
git show "$head:$doc" | awk '
  /^\|/ { row[NR] = gsub(/\|/, "|") - 1; last = NR; if (/computed `import\(\)`/) hit = NR; next }
  { if (hit) { for (i = first; i <= last; i++) printf "  line %d: %d cells%s\n", i, row[i], (i == hit ? "  (the new row)" : ""); exit } first = NR + 1 }'

echo
echo "== lines of the two documents that name a computed load, at the head"
for f in "$doc" skills/prove-work-on-github/references/freshness-and-reproof.md; do
  git show "$head:$f" | grep -nE 'computed .?import|computed operand|computed load|operand is computed|string-built|walk fails closed' | sed "s#^#  $f:#" | cut -c1-230
done
