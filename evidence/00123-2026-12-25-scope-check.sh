#!/bin/bash
# What the change touches between two commits, read from git alone.
#
#   bash 00123-2026-12-25-scope-check.sh <base> <head>     (in any clone that has both commits)
set -u
base=$1; head=$2
echo "base $(git rev-parse "$base")"
echo "head $(git rev-parse "$head")"
echo "-- parents of the head"
git rev-list --parents -n 1 "$head" | tr ' ' '\n' | tail -n +2
echo "-- is the base an ancestor of the head: $(git merge-base --is-ancestor "$base" "$head" && echo yes || echo no)"
echo "-- lines printed by git show --remerge-diff --format= for the head: $(git show --remerge-diff --format= "$head" | wc -l)"
echo "-- files that differ between the base and the head (added, removed, file)"
git diff --numstat "$base" "$head"
echo "-- status of each"
git diff --name-status "$base" "$head"
echo "-- files the issue says not to touch: blob at the base, blob at the head"
for f in skills/fix-github-issue/lib/agent.ts skills/fix-github-issue/lib/follow-base.ts skills/fix-github-issue/lib/stop.ts skills/fix-github-issue/lib/shell.ts skills/appraise-github-issues/appraise.ts skills/appraise-github-issues/lib/appraise.ts skills/burn-down-github-issues/lib/carving.ts skills/fix-github-issue/fix.ts skills/carve-github-issue/carve.ts; do
  b=$(git rev-parse "$base:$f"); h=$(git rev-parse "$head:$f")
  echo "$([ "$b" = "$h" ] && echo same || echo DIFFERENT)  $b  $h  $f"
done
echo "-- where the named functions are defined at the head"
git grep -n -E "export (async )?function (renderPrompt|renderTemplate|followBase)\b" "$head" -- skills | sed "s/^$head://"
echo "-- every changed line of loop.ts and context.ts (no context lines)"
git diff -U0 "$base" "$head" -- skills/burn-down-github-issues/loop.ts skills/fix-github-issue/lib/context.ts | grep -E '^(@@|[+-])'
echo "-- of those changed lines, how many name renderPrompt, renderTemplate, followBase, sizeCallback, or installStopHandler: $(git diff -U0 "$base" "$head" -- skills/burn-down-github-issues/loop.ts skills/fix-github-issue/lib/context.ts | grep -E '^[+-][^+-]' | grep -cE 'renderPrompt|renderTemplate|followBase|sizeCallback|installStopHandler')"
echo "-- every line outside test files that names skillCommit at the head"
git grep -n "skillCommit" "$head" -- skills ':!*.test.ts' | sed "s/^$head://"
echo "-- the same at the base: $(git grep -c "skillCommit" "$base" -- skills | wc -l) files"
echo "-- files outside test files that import skill-commit.ts at the head"
git grep -l "skill-commit" "$head" -- skills ':!*.test.ts' | sed "s/^$head://"
echo "-- lines naming skillCommit in the three standalone drivers at the head"
for f in skills/fix-github-issue/fix.ts skills/appraise-github-issues/appraise.ts skills/carve-github-issue/carve.ts; do
  echo "$(git show "$head:$f" | grep -c skillCommit)  $f"
done
