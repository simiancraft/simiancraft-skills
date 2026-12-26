#!/usr/bin/env bash
# static-checks.sh <base commit> <head commit>
#
# Read-only checks of the change from git alone, run from any checkout of the repository:
# what changed, that every export of the touched production files is still there with the same
# signature line, who calls the new exports, and what a tracker write is made of.
set -u
base=$1; head=$2
PROD='skills/carve-github-issue/lib/tree.ts skills/carve-github-issue/lib/claims.ts skills/carve-github-issue/lib/fake-tracker.ts skills/fix-github-issue/lib/blockers.ts skills/fix-github-issue/lib/shell.ts'
NEW='ghIoWaiting|waitingIo|readTreeWaiting|descendantsWaiting|enrichBlockersWaiting|trackerIoWaiting|liveGateWaiting|WaitingTrackerIo'
echo "base: $(git rev-parse "$base")"
echo "head: $(git rev-parse "$head")"
echo
echo '== 1. files changed (git diff --numstat base head) =='
git diff --numstat "$base" "$head"
echo
echo '== 2. export lines of the touched production files: at the base and gone or changed at the head =='
exports() { git show "$1:$2" | grep -E '^export ' | sed -E 's/\s*\{?\s*$//' | LC_ALL=C sort; }
gone=0
for f in $PROD; do
  missing=$(LC_ALL=C comm -23 <(exports "$base" "$f") <(exports "$head" "$f"))
  added=$(LC_ALL=C comm -13 <(exports "$base" "$f") <(exports "$head" "$f"))
  echo "-- $f: $(exports "$base" "$f" | wc -l) export lines at the base, $(exports "$head" "$f" | wc -l) at the head"
  if [ -n "$missing" ]; then gone=$((gone + $(printf '%s\n' "$missing" | wc -l))); printf '%s\n' "$missing" | sed 's/^/   gone or changed: /'; fi
  [ -n "$added" ] && printf '%s\n' "$added" | sed 's/^/   added: /'
done
echo "export lines gone or changed: $gone"
echo
echo '== 3. the synchronous entry points, at the base and at the head (the line that declares each) =='
for pair in "skills/carve-github-issue/lib/tree.ts:export function ghIo\(|export function readTree\(|export function descendants\(" "skills/carve-github-issue/lib/claims.ts:export function trackerIo\(|export function liveGate\(" "skills/fix-github-issue/lib/blockers.ts:export function enrichBlockers"; do
  f=${pair%%:*}; pattern=${pair#*:}
  for side in "$base" "$head"; do
    git show "$side:$f" | grep -E "$pattern" | sed "s#^#   $(git rev-parse --short "$side") $f: #"
  done
done
echo
echo '== 4. files at the head that name a new export =='
git grep -lE "\b($NEW)\b" "$head" -- 'skills/**/*.ts' | sed "s#^$head:#   #"
echo "-- of those, files that are not tests and do not define them:"
git grep -lE "\b($NEW)\b" "$head" -- 'skills/**/*.ts' | sed "s#^$head:##" | grep -vE '\.test\.ts$|lib/tree\.ts$|lib/claims\.ts$|lib/blockers\.ts$' | sed 's/^/   /'
echo "   (count: $(git grep -lE "\b($NEW)\b" "$head" -- 'skills/**/*.ts' | sed "s#^$head:##" | grep -cvE '\.test\.ts$|lib/tree\.ts$|lib/claims\.ts$|lib/blockers\.ts$'))"
echo "-- files that are not tests and call the synchronous ghIo(, readTree(, liveGate(, or enrichBlockers(: $(git grep -lE '\b(ghIo|readTree|liveGate|enrichBlockers)\(' "$head" -- 'skills/**/*.ts' | grep -cvE '\.test\.ts$')"
echo
echo '== 5. where a tracker write or create is handed to a tracker, outside tests, at the head =='
git grep -nE '\.io\.write\(|\.io\.create\(|\bio\.write\(|\bio\.create\(' "$head" -- 'skills/**/*.ts' | grep -vE '\.test\.ts:' | sed "s#^$head:#   #"
echo "-- in skills/carve-github-issue/lib/knife.ts: calls of its own write( and create( helpers, and the line that starts each argument list"
git show "$head:skills/carve-github-issue/lib/knife.ts" | grep -nE "^\s*write\($|^\s*write\(k|= create\(k|\['gh'|^\s*'gh',$" | sed -E 's/^([0-9]+):\s*/   \1: /' | cut -c1-120
echo "-- calls: $(git show "$head:skills/carve-github-issue/lib/knife.ts" | grep -cE "^\s*write\($|^\s*write\(k|= create\(k")   argument lists starting with 'gh': $(git show "$head:skills/carve-github-issue/lib/knife.ts" | grep -cE "\['gh'|^\s*'gh',$")"
