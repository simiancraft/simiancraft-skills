#!/usr/bin/env bash
# Reads two commits with git and prints what the change moved and where the cited lines sit.
#   text-check.sh <base> <head>     (start it from the root of a checkout that has both commits)
set -u
base=$1; head=$2
echo "## Parents of the head"
git rev-list --parents -n 1 "$head" | tr ' ' '\n' | sed '1s/^/head    /; 2,$s/^/parent  /'
echo
echo "## Files changed, $base...$head"
git diff --numstat "$base...$head"
echo
echo "## Where the points table lives at each commit (files holding the row \"| 13 | 2 to 3 days\")"
for c in "$base" "$head"; do
  echo "$c:"
  git grep -l "| 13 | 2 to 3 days spanning several components |" "$c" -- skills | sed "s/^$c:/  /"
done
echo
echo "## The rubric moved without a change of wording"
git diff "$base...$head" -- skills/appraise-github-issues/prompts/appraise.md | grep '^-' | grep -v '^---' | sed 's/^-//' > /tmp/text-check-88-removed.txt
git show "$head:skills/fix-github-issue/references/sizing.md" > /tmp/text-check-88-sizing.txt
echo "lines removed from appraise.md: $(wc -l < /tmp/text-check-88-removed.txt); lines in references/sizing.md: $(wc -l < /tmp/text-check-88-sizing.txt)"
if diff -q /tmp/text-check-88-removed.txt /tmp/text-check-88-sizing.txt >/dev/null; then echo "the removed lines and the new file are the same bytes"; else echo "THEY DIFFER:"; diff /tmp/text-check-88-removed.txt /tmp/text-check-88-sizing.txt; fi
echo "line added to appraise.md in their place: $(git diff "$base...$head" -- skills/appraise-github-issues/prompts/appraise.md | grep '^+' | grep -v '^+++' )"
echo
echo "## Files that render the rubric at the head"
git grep -n "{{SIZING_RUBRIC}}" "$head" -- skills | grep -v '\.test\.ts:' | sed "s/^$head://"
echo
echo "## Callers of the four files at the head"
git grep -n -E "renderPrompt\(|'(appraise|carve|revisit|confirm-carve)\.md'" "$head" -- 'skills/*/lib/*.ts' ':!*.test.ts' | sed "s/^$head://" | grep -E "appraise\.md|carve\.md|revisit\.md|confirm-carve\.md"
echo
echo "## size-mismatch at each commit, outside test files"
for c in "$base" "$head"; do
  echo "$c: $(git grep -c "size-mismatch" "$c" -- skills ':!*.test.ts' | sed "s/^$c://" | tr '\n' ' ')"
done
echo
echo "## The conventions the change follows, at the head"
echo "skills/carve-github-issue/SKILL.md:"
git show "$head:skills/carve-github-issue/SKILL.md" | sed -n '70,72p' | nl -v70 -ba
echo "CONTRIBUTING.md:"
git show "$head:CONTRIBUTING.md" | sed -n '30,33p' | nl -v30 -ba
echo "skills/carve-github-issue/SKILL.md lines that name fix-github-issue as a dependency:"
git show "$head:skills/carve-github-issue/SKILL.md" | grep -n -i "fix-github-issue" | head -5
echo "skills/appraise-github-issues/SKILL.md lines that name fix-github-issue as a dependency:"
git show "$head:skills/appraise-github-issues/SKILL.md" | grep -n -i "fix-github-issue" | head -5
echo
echo "## Dashes in added lines"
echo "em or en dashes on added lines: $(git diff "$base...$head" | grep '^+' | grep -c -P '\x{2014}|\x{2013}')"
rm -f /tmp/text-check-88-removed.txt /tmp/text-check-88-sizing.txt
