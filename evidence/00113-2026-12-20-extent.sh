#!/usr/bin/env bash
# Usage: 00113-2026-12-20-extent.sh <base commit> <head commit>   (run inside any clone that has both)
# Prints what the head changes against the base, read from the two commits with git alone.
set -u
B=$1; H=$2
echo "base $(git rev-parse $B)"; echo "head $(git rev-parse $H)"
echo "head's parents: $(git rev-parse $H^1) $(git rev-parse $H^2)"
echo "base is an ancestor of head: $(git merge-base --is-ancestor $B $H && echo yes || echo no)"
echo; echo '$ git diff --numstat <base> <head>'
git diff --numstat $B $H
echo; echo '$ git diff --numstat <base> <head> -- the four suites the issue names (added, deleted)'
git diff --numstat $B $H -- skills/fix-github-issue/lib/stopping.test.ts skills/fix-github-issue/lib/stop.test.ts skills/carve-github-issue/lib/claims.test.ts skills/burn-down-github-issues/lib/pressure.test.ts
echo; echo '$ removed lines in stop.test.ts'
git diff -U0 $B $H -- skills/fix-github-issue/lib/stop.test.ts | grep -c '^-[^-]'
echo; echo '$ every removed and added line outside stop.test.ts'
git diff -U0 $B $H -- . ':!skills/fix-github-issue/lib/stop.test.ts' | grep -E '^(\+\+\+|[-+][^-+])'
echo; echo '$ files the issue says must not be touched: same blob at base and head?'
for f in skills/fix-github-issue/lib/shell.ts skills/fix-github-issue/lib/stop.ts skills/fix-github-issue/lib/resume.ts skills/fix-github-issue/lib/agent.ts skills/fix-github-issue/lib/pool.ts skills/fix-github-issue/lib/pipeline.ts skills/carve-github-issue/lib/claims.ts skills/carve-github-issue/lib/knife.ts skills/carve-github-issue/lib/callbacks.ts skills/appraise-github-issues/lib/appraise.ts skills/burn-down-github-issues/loop.ts skills/burn-down-github-issues/lib/carving.ts skills/burn-down-github-issues/lib/floor/floor.ts; do
  a=$(git rev-parse $B:$f); b=$(git rev-parse $H:$f)
  echo "$([ "$a" = "$b" ] && echo same || echo DIFFERENT)  $f"
done
echo; echo '$ the documentation sentence, with its line number at each commit'
for c in $B $H; do echo "$(git rev-parse --short=12 $c): $(git show $c:skills/burn-down-github-issues/references/operating.md | grep -n 'heard before a callback process starts' || echo '(absent)')"; done
echo "heading above it at the head: $(git show $H:skills/burn-down-github-issues/references/operating.md | awk '/^## /{h=NR": "$0} /heard before a callback process starts/{print h}')"
echo; echo '$ dash characters (U+2014, U+2013) on added lines'
git diff -U0 $B $H | grep '^+' | grep -c -P '\x{2014}|\x{2013}'
true
