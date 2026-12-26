#!/usr/bin/env bash
# What a revision commit brought on top of the head the earlier receipts were captured at, read
# from the commits with git. Run from any checkout that has the three commits:
#
#   bash 00313-2026-12-25-revision-check-v2.sh <base> <earlier-head> <new-head> <file>...
#
# <file>... are the paths, under skills/carve-github-issue, the revision is said to change.
# Nothing is checked out or written. It is 00313-2026-12-25-revision-check.sh with the changed
# files taken from the command line instead of written into the script.
set -u
B=$(git rev-parse "$1^{commit}"); OH=$(git rev-parse "$2^{commit}"); NH=$(git rev-parse "$3^{commit}"); shift 3
C=skills/carve-github-issue
checks=0; failed=0
ok() { checks=$((checks+1)); if [ "$1" = 0 ]; then echo "  ok    $2"; else failed=$((failed+1)); echo "  FAIL  $2"; fi; }
echo "base:         $B"; echo "earlier head: $OH"; echo "new head:     $NH"
echo
echo "1. The new head is one commit on the earlier head"
echo "  parents of the new head: $(git rev-list --parents -n 1 "$NH" | cut -d' ' -f2-)"
[ "$(git rev-list --parents -n 1 "$NH" | cut -d' ' -f2-)" = "$OH" ]; ok $? "its only parent is the earlier head"
git merge-base --is-ancestor "$B" "$NH"; ok $? "the base is an ancestor of the new head"
[ "$(git rev-list --count "$B..$NH" --first-parent)" -gt 0 ] && [ -z "$(git rev-list "$NH..$B")" ]; ok $? "no commit of the base is missing from the new head"
echo
echo "2. What the commit changed (earlier head against new head)"
git diff --numstat "$OH" "$NH" | sed 's/^/    /'
IN=$(git diff --name-only "$OH" "$NH")
WANT=$(for f in "$@"; do echo "$C/$f"; done | sort)
[ "$(printf '%s\n' "$IN" | sort)" = "$WANT" ]; ok $? "exactly the $# named files: $*"
n=$(printf '%s\n' "$IN" | grep -cvE '\.md$')
[ "$n" = 0 ]; ok $? "every one is a Markdown file ($n are not)"
n=$(printf '%s\n' "$IN" | grep -cE '(^|/)(bun\.lock|bun\.lockb|package\.json|biome\.jsonc?|tsconfig.*\.json)$|^\.github/|\.ts$')
[ "$n" = 0 ]; ok $? "none is TypeScript, a test, the lockfile, the manifest, lint or type configuration, or a workflow ($n are)"
echo
echo "3. The rest of the change, at the earlier head and at the new head"
CH=$(git diff --name-only "$B" "$NH")
echo "  files that differ between the base and the new head: $(printf '%s\n' "$CH" | wc -l)"
[ "$CH" = "$(git diff --name-only "$B" "$OH")" ]; ok $? "the same file list as base against earlier head"
d=0; for f in $CH; do printf '%s\n' "$IN" | grep -qxF "$f" && continue; [ "$(git rev-parse "$OH:$f")" = "$(git rev-parse "$NH:$f")" ] || { d=$((d+1)); echo "    DIFFERENT $f"; }; done
[ "$d" = 0 ]; ok $? "every file of the change but the named ones is the same blob at both heads ($d differ)"
for f in $CH; do
  mark=same; printf '%s\n' "$IN" | grep -qxF "$f" && mark=CHANGED
  echo "    $(git rev-parse "$NH:$f" | cut -c1-12)  $mark  $f"
done
[ "$(git rev-parse "$OH:$C/lib")" = "$(git rev-parse "$NH:$C/lib")" ]; ok $? "$C/lib (all production code and every test of the skill) is the same tree at both heads"
[ "$(git rev-parse "$OH:skills/fix-github-issue")" = "$(git rev-parse "$NH:skills/fix-github-issue")" ]; ok $? "skills/fix-github-issue, which the carve driver imports from, is the same tree at both heads"
n=$(git diff --name-only "$OH" "$NH" -- . ":!$C" | wc -l)
[ "$n" = 0 ]; ok $? "nothing outside $C differs between the two heads ($n files do)"
echo
echo "4. Where else the rules the revision rewrites are stated"
echo "  lines under $C at the new head that name the trunk read:"
git grep -nE 'issue view' "$NH" -- "$C" ':!*.test.ts' | sed "s/^$NH://; s/^/    /" | cut -c1-200
echo "  lines under $C at the new head that speak of a withdrawal holding, or of asking again:"
git grep -nE 'withdrawal (that )?(holds|does not hold|never held)|holds only|asks? for (it|the criterion) again|asked for (it|the criterion) again' "$NH" -- "$C" ':!*.test.ts' | sed "s/^$NH://; s/^/    /" | cut -c1-200
echo
echo "checks: $checks; failed: $failed"
[ "$failed" = 0 ]
