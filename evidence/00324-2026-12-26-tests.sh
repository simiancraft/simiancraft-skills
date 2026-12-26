#!/usr/bin/env bash
# tests.sh <checkout of the head> <checkout of the base>
#
# 1. The two test files the change adds to, at the head, with every test line.
# 2. Every test file under skills/carve-github-issue and the blocker and shell tests under
#    skills/fix-github-issue/lib, at the base and at the head: the totals, the test files that
#    differ between the commits, and whether every test that passed at the base passes at the head.
# Paths of the checkouts are printed as <head> and <base>. Needs bun and git.
set -u
head=$(cd "$1" && pwd -P); base=$(cd "$2" && pwd -P)
work=$(mktemp -d)
scrub() { sed -e "s#$head#<head>#g" -e "s#$base#<base>#g"; }
echo "head: $(git -C "$head" rev-parse HEAD)"
echo "base: $(git -C "$base" rev-parse HEAD)"
echo "bun $(bun --version)"
echo
echo '== 1. at the head =='
echo '$ bun test skills/carve-github-issue/lib/tree.rate-limit.test.ts skills/carve-github-issue/lib/claims.test.ts'
(cd "$head" && NO_COLOR=1 bun test skills/carve-github-issue/lib/tree.rate-limit.test.ts skills/carve-github-issue/lib/claims.test.ts 2>&1; echo "exit code: $?") | scrub
echo
echo '== 2. the tracker suites at the base and at the head =='
SUITES='skills/carve-github-issue skills/fix-github-issue/lib/blockers skills/fix-github-issue/lib/shell'
for side in base head; do
  dir=${!side}
  (cd "$dir" && NO_COLOR=1 bun test $SUITES > "$work/$side.txt" 2>&1; echo "exit code: $?" >> "$work/$side.txt")
  echo "-- $side: \$ bun test $SUITES"
  tail -8 "$work/$side.txt" | scrub
done
echo
echo '-- test files that differ between the base and the head (git diff --stat):'
git -C "$head" diff --stat "$(git -C "$base" rev-parse HEAD)" HEAD -- '*.test.ts' | scrub
# A test's line without its time.
names() { grep -E '^\(pass\)|^\(fail\)|^✓|^✗' "$1" | sed -E 's/ \[[0-9.]+ ?m?s\]$//' | LC_ALL=C sort; }
names "$work/base.txt" > "$work/base.names"; names "$work/head.txt" > "$work/head.names"
echo
echo "-- passing test lines at the base: $(grep -c '^(pass)' "$work/base.names")   at the head: $(grep -c '^(pass)' "$work/head.names")"
echo "-- failing test lines at the base: $(grep -c '^(fail)' "$work/base.names")   at the head: $(grep -c '^(fail)' "$work/head.names")"
echo "-- tests passing at the base and not passing at the head: $(LC_ALL=C comm -23 <(grep '^(pass)' "$work/base.names") <(grep '^(pass)' "$work/head.names") | wc -l)"
LC_ALL=C comm -23 <(grep '^(pass)' "$work/base.names") <(grep '^(pass)' "$work/head.names") | sed 's/^/     /'
echo "-- tests passing at the head and not at the base:"
LC_ALL=C comm -13 <(grep "^(pass)" "$work/base.names") <(grep "^(pass)" "$work/head.names") | wc -l
