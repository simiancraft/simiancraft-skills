#!/usr/bin/env bash
# Reads two commits with git only and prints what the change touched and what it left alone.
# Nothing is written. Run from any checkout that has both commits.
#
#   bash scope-check.sh <base> <head>
set -u
base=$1; head=$2
B=skills/burn-down-github-issues
F=skills/fix-github-issue
verdicts=0; bad=0
check() { verdicts=$((verdicts+1)); if [ "$1" = "$2" ]; then echo "  ok    $3"; else bad=$((bad+1)); echo "  FAIL  $3 (got: $1; wanted: $2)"; fi; }
same() { # path, label
  local a b; a=$(git rev-parse -q --verify "$base:$1" 2>/dev/null || echo absent); b=$(git rev-parse -q --verify "$head:$1" 2>/dev/null || echo absent)
  verdicts=$((verdicts+1))
  if [ "$a" = "$b" ]; then echo "  ok    unchanged  ${a:0:12}  $1"; else bad=$((bad+1)); echo "  FAIL  changed    ${a:0:12} -> ${b:0:12}  $1"; fi
}
region() { # file, awk start pattern, awk end pattern, label: the text between the patterns hashes the same at both commits
  local a b
  a=$(git show "$base:$1" | awk "/$2/{on=1} on{print} on&&/$3/{exit}" | sha256sum | cut -c1-16)
  b=$(git show "$head:$1" | awk "/$2/{on=1} on{print} on&&/$3/{exit}" | sha256sum | cut -c1-16)
  local n; n=$(git show "$head:$1" | awk "/$2/{on=1} on{print} on&&/$3/{exit}" | wc -l)
  verdicts=$((verdicts+1))
  if [ "$a" = "$b" ] && [ "$n" -gt 1 ]; then echo "  ok    same text  $a  ($n lines)  $4"; else bad=$((bad+1)); echo "  FAIL  $a -> $b ($n lines)  $4"; fi
}

echo "base: $(git rev-parse "$base")"
echo "head: $(git rev-parse "$head")"
git merge-base --is-ancestor "$base" "$head"; check "$?" 0 "the base is an ancestor of the head"
echo
echo "1. The branch's own commits (first parent), oldest last"
git log --first-parent --format='  %H %s' "$base..$head"
echo
echo "2. Files that differ between the base and the head"
git diff --numstat "$base" "$head" | sed 's/^/  /'
check "$(git diff --name-only "$base" "$head" | grep -vc "^$B/")" 0 "every changed file is under $B/"
echo
echo "3. What the issue says must not be touched"
same $F/lib/pool.ts
same $F/lib/resume.ts
same $F/lib/shell.ts
same $B/lib/carving.ts
same $B/lib/floor
same $B/lib/lanes.ts
same $B/lib/run-scope.ts
same $B/lib/simulate.ts
same skills/appraise-github-issues/lib
same burn-down-github-issues.config.ts
same package.json
same .github/workflows/ci.yml
region $B/loop.ts '^async function sizeTheWindow[(]' '^}' 'loop.ts: sizeTheWindow'
region $B/loop.ts '^  mayMerge: async' '^  },' 'loop.ts: the mayMerge block (still calls waitForGo)'
region $B/loop.ts '^function selectResumable[(]' '^}' 'loop.ts: selectResumable'
region $B/loop.ts '^function selectCandidates[(]' '^}' 'loop.ts: selectCandidates'
region $B/loop.ts '^const CONFIG = await loadProjectConfig' '^}[)];' 'loop.ts: configuration loading'
region $B/lib/machine.test.ts "only the three seams are guarded on the line" "[.]sort[(][)],\$" 'machine.test.ts: the list of seam events'
echo
echo "4. Every hunk of loop.ts (zero context)"
git diff -U0 "$base" "$head" -- $B/loop.ts | grep -E '^(@@|[-+][^-+])' | sed 's/^/  /'
echo
echo "5. Where loop.ts asks the line, at the base and at the head"
echo "  base:"; git show "$base:$B/loop.ts" | grep -nE 'await (waitForGo|holdForDispatch)\(|holdForDispatch|lineFinishing' | sed 's/^/    /'
echo "  head:"; git show "$head:$B/loop.ts" | grep -nE 'await (waitForGo|holdForDispatch)\(|holdForDispatch|lineFinishing' | sed 's/^/    /'
echo
echo "6. lib/line.ts at the head: its imports, and any stop or kill"
git show "$head:$B/lib/line.ts" | grep -nE '^import' | sed 's/^/  /'
check "$(git show "$head:$B/lib/line.ts" | grep -cE 'beginStop|\.kill\(|killAgent|process\.kill|SIGTERM|SIGKILL')" 0 "lib/line.ts names no beginStop, kill, or signal"
check "$(git show "$head:$B/lib/line.ts" | grep -c 'floor/')" 0 "lib/line.ts imports nothing from lib/floor"
echo "  the floor pause prefix: lib/line.ts line $(git show "$head:$B/lib/line.ts" | grep -n "startsWith('floor:')" | cut -d: -f1) writes the literal; lib/floor/floor.ts has: $(git show "$head:$B/lib/floor/floor.ts" | grep -E '^export const FLOOR_PAUSE')"
echo
echo "7. The word: added lines anywhere in the change that say 'drain' (any case)"
git diff -U0 "$base" "$head" | grep -E '^\+[^+]' | grep -i 'drain' | sed 's/^/  /'
check "$(git diff -U0 "$base" "$head" -- '*.ts' | grep -E '^\+[^+]' | grep -ic 'drain')" 0 "no added TypeScript line says drain"
echo
echo "8. The documents at the head"
doc() { local n; n=$(git show "$head:$1" | grep -nF -- "$2" | head -1 | cut -d: -f1); verdicts=$((verdicts+1)); if [ -n "$n" ]; then echo "  ok    $1:$n  has: $2"; else bad=$((bad+1)); echo "  FAIL  $1 lacks: $2"; fi; }
O=$B/references/operating.md; S=$B/references/state-machine.md
doc $O '## When the line is finishing'
doc $O '## When the line is paused'
doc $O 'Unlike a signal stop'
doc $O '`--floor drain`'
doc $O 'The start-of-run stranded resume does not refuse yet.'
doc $O 'Appraisal does not refuse yet.'
doc $O 'The knife does not refuse yet.'
doc $O 'Merges still hold on `finish` until a person writes `go`'
doc $O '#53'
doc $O 'write `go` before restarting'
doc $S 'line:   active | paused | finishing'
doc $S '`FINISH` enters `line.finishing` from either `active` or `paused`; it has no exit'
check "$(git show "$base:$O" | grep -c 'When the line is finishing')" 0 "the base's operating.md has no finishing section"
echo "  operating.md between the base and the head: $(git diff -U0 "$base" "$head" -- $O | grep -cE '^-[^-]') line(s) removed, in $(git diff -U0 "$base" "$head" -- $O | grep -c '^@@') hunk(s) starting at $(git diff -U0 "$base" "$head" -- $O | grep '^@@' | cut -d' ' -f3)"
echo
echo "9. The machine at the head"
git show "$head:$B/lib/machine.ts" | awk '/^    line: \{/{on=1} on{print NR": "$0} on&&/^    },/{exit}' | sed 's/^/  /'
check "$(git diff "$base" "$head" -- $B/lib/machine.ts | grep -E '^[-+][^-+]' | grep -c 'lineActive')" 0 "no changed line of machine.ts carries a lineActive guard"
echo
echo "CHECKS: $verdicts; failed: $bad"
