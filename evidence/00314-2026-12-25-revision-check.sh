#!/usr/bin/env bash
# What the revision after the review of <reviewed> changed, read from git alone.
#
#   00314-2026-12-25-revision-check.sh <base> <reviewed> <head>
#
# Run in any checkout that holds the three commits; nothing is written. It prints the commits
# between <reviewed> and <head>, the revision's diff, which of the files the pull request changes
# are the same blob at <reviewed> and at <head>, and every line under skills/ at <head> that starts
# `printenv`, so a reader can see whether any other place hands it several names.
set -u
BASE=$(git rev-parse "$1^{commit}"); REVIEWED=$(git rev-parse "$2^{commit}"); HEAD_=$(git rev-parse "$3^{commit}")
echo "# 00314-2026-12-25-revision-check.sh; $(date -u +%Y-%m-%dT%H:%M:%SZ); $(git --version)"
echo "# base $BASE"
echo "# reviewed $REVIEWED"
echo "# head $HEAD_"
echo
echo "\$ git log --format='%H %P | %s' <reviewed>..<head>"
git log --format='%H %P | %s' "$REVIEWED..$HEAD_" | sed 's/^/    /'
echo
echo "\$ git log --first-parent --format='%h %s' <base>..<head>"
git log --first-parent --format='%h %s' "$BASE..$HEAD_" | sed 's/^/    /'
echo
echo "\$ git diff --numstat <reviewed> <head>"
git diff --numstat "$REVIEWED" "$HEAD_" | sed 's/^/    /'
echo
echo "\$ git diff -U0 <reviewed> <head>"
git diff -U0 "$REVIEWED" "$HEAD_" | sed 's/^/    /'
echo
echo "\$ git diff --shortstat <base> <head>"
git diff --shortstat "$BASE" "$HEAD_" | sed 's/^/    /'
echo
echo "# each file the pull request changes (git diff --name-only <base> <head>): its blob at <reviewed> and at <head>"
same=0; differ=0
for file in $(git diff --name-only "$BASE" "$HEAD_"); do
  a=$(git rev-parse "$REVIEWED:$file" 2>/dev/null || echo absent); b=$(git rev-parse "$HEAD_:$file" 2>/dev/null || echo absent)
  if [ "$a" = "$b" ]; then same=$((same + 1)); echo "    same blob ${a:0:12}  $file"; else differ=$((differ + 1)); echo "    DIFFERS ${a:0:12} -> ${b:0:12}  $file"; fi
done
echo "    $same the same blob, $differ differing"
echo
echo "\$ git diff --name-only <reviewed> <head> -- . ':!skills/fix-github-issue/lib/work-lanes.test.ts' | wc -l"
echo "    $(git diff --name-only "$REVIEWED" "$HEAD_" -- . ':!skills/fix-github-issue/lib/work-lanes.test.ts' | wc -l)"
echo
echo "# every place under skills/ at <head> that names printenv (git grep -n printenv <head> -- skills)"
git grep -n 'printenv' "$HEAD_" -- skills | sed -e "s/^$HEAD_://" | cut -c1-230 | sed 's/^/    /'
echo
echo "# the assertions of the revised test: lines of the test between its first line and its end that differ between the two commits"
for commit in "$REVIEWED" "$HEAD_"; do
  git show "$commit:skills/fix-github-issue/lib/work-lanes.test.ts" \
    | awk '/sets the variables over the inherited ones for a prover turn/ {on = 1} on {print} on && /^  }\);$/ {exit}' > "${TMPDIR:-/tmp}/revision-check-$$-$commit"
done
echo "    the test is $(wc -l < "${TMPDIR:-/tmp}/revision-check-$$-$REVIEWED") lines at <reviewed> and $(wc -l < "${TMPDIR:-/tmp}/revision-check-$$-$HEAD_") at <head>; expect( lines: $(grep -c 'expect(' "${TMPDIR:-/tmp}/revision-check-$$-$REVIEWED") and $(grep -c 'expect(' "${TMPDIR:-/tmp}/revision-check-$$-$HEAD_")"
diff "${TMPDIR:-/tmp}/revision-check-$$-$REVIEWED" "${TMPDIR:-/tmp}/revision-check-$$-$HEAD_" | sed 's/^/    /'
rm -f "${TMPDIR:-/tmp}/revision-check-$$-$REVIEWED" "${TMPDIR:-/tmp}/revision-check-$$-$HEAD_"
