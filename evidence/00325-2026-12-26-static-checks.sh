#!/bin/bash
# Usage: static-checks.sh <base> <head>   (run from any checkout of the repository; reads only)
# What the change touches, and what it leaves as it was, read from the two commits with git.
set -u
export LC_ALL=C
base=$1
head=$2
lib=skills/fix-github-issue/lib
echo "# static checks, base $base, head $head"
echo
echo "## 1. files the change touches (git diff --numstat base head)"
git diff --numstat "$base" "$head"
echo
echo "## 2. the existing label suite is the same file at both commits"
echo "base: $(git rev-parse "$base:$lib/labels.test.ts")  $lib/labels.test.ts"
echo "head: $(git rev-parse "$head:$lib/labels.test.ts")  $lib/labels.test.ts"
echo
echo "## 3. shell.ts: the whole difference"
git diff -U0 "$base" "$head" -- "$lib/shell.ts" | grep -E '^[-+][^-+]'
echo
echo "## 4. signatures of the ten synchronous transitions, base against head"
same=0
for name in ensureLabels ensureLabel recordCount clearCount recordCodedBy sendToDlq liftDlq repairDurableState closeIssue parkIssue; do
  for commit in "$base" "$head"; do
    git show "$commit:$lib/labels.ts" | awk -v name="$name" '
      $0 ~ "^export (async )?function " name "\\(" { on = 1 }
      on { printf "%s ", $0; if ($0 ~ /\{$/) { print ""; exit } }' | tr -s ' ' >"/tmp/static-213-$commit-$name"
  done
  if cmp -s "/tmp/static-213-$base-$name" "/tmp/static-213-$head-$name" && [ -s "/tmp/static-213-$head-$name" ]; then
    same=$((same + 1))
    echo "same   $(cat "/tmp/static-213-$head-$name")"
  else
    echo "DIFFER $name"
    echo "  base: $(cat "/tmp/static-213-$base-$name")"
    echo "  head: $(cat "/tmp/static-213-$head-$name")"
  fi
  rm -f "/tmp/static-213-$base-$name" "/tmp/static-213-$head-$name"
done
echo "$same of 10 signatures are the same text"
echo
echo "## 5. exported names of labels.ts: removed and added"
names() { git show "$1:$lib/labels.ts" | grep -oE '^export (async )?(function|const|type) [A-Za-z_]+' | awk '{print $NF}' | sort; }
echo "removed: $(comm -23 <(names "$base") <(names "$head") | tr '\n' ' ')"
echo "added:   $(comm -13 <(names "$base") <(names "$head") | tr '\n' ' ')"
echo
echo "## 6. files at the head, outside labels.ts and its tests, that name a waiting transition"
added=$(comm -13 <(names "$base") <(names "$head") | paste -sd'|')
git grep -lE "\\b($added)\\b" "$head" -- 'skills/**/*.ts' 'skills/**/*.md' | sed "s/^$head://" | grep -v -e "^$lib/labels.ts\$" -e "^$lib/labels.rate-limit.test.ts\$"
echo "(end of list)"
echo
echo "## 7. catch blocks in labels.ts at the head"
git show "$head:$lib/labels.ts" | grep -n -A3 'catch' | grep -v '^--$'
