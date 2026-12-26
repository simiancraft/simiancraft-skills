#!/usr/bin/env bash
# What a revision commit brought on top of the head the earlier receipts were captured at, read
# from the commits with git. Run from any checkout that has the three commits:
#
#   bash 00313-2026-12-25-revision-check.sh <base> <earlier-head> <new-head>
#
# Nothing is checked out or written.
set -u
B=$(git rev-parse "$1^{commit}"); OH=$(git rev-parse "$2^{commit}"); NH=$(git rev-parse "$3^{commit}")
C=skills/carve-github-issue
checks=0; failed=0
ok() { checks=$((checks+1)); if [ "$1" = 0 ]; then echo "  ok    $2"; else failed=$((failed+1)); echo "  FAIL  $2"; fi; }
echo "base:         $B"; echo "earlier head: $OH"; echo "new head:     $NH"
echo
echo "1. The new head is one commit on the earlier head"
echo "  parents of the new head: $(git rev-list --parents -n 1 "$NH" | cut -d' ' -f2-)"
[ "$(git rev-list --parents -n 1 "$NH" | cut -d' ' -f2-)" = "$OH" ]; ok $? "its only parent is the earlier head"
git merge-base --is-ancestor "$B" "$NH"; ok $? "the base is an ancestor of the new head"
[ "$(git rev-parse "$OH^2")" = "$B" ]; ok $? "the base is the earlier head's second parent, so no commit of main came in"
echo
echo "2. What the commit changed (earlier head against new head)"
git diff --numstat "$OH" "$NH" | sed 's/^/    /'
IN=$(git diff --name-only "$OH" "$NH")
[ "$IN" = "$(printf '%s\n' $C/lib/validate.test.ts $C/prompts/confirm-carve.md)" ]; ok $? "exactly two files: lib/validate.test.ts and prompts/confirm-carve.md"
n=$(printf '%s\n' "$IN" | grep -cE '^(bun\.lock|bun\.lockb|package\.json|biome\.jsonc?|tsconfig.*\.json|\.github/)')
[ "$n" = 0 ]; ok $? "neither is the lockfile, the manifest, lint or type configuration, or a workflow ($n are)"
n=$(git diff --numstat "$OH" "$NH" -- "$C/lib/validate.test.ts" | cut -f2)
[ "$n" = 0 ]; ok $? "lib/validate.test.ts only gained lines ($n removed)"
echo
echo "3. The rest of the change, at the earlier head and at the new head"
CH=$(git diff --name-only "$B" "$NH")
echo "  files that differ between the base and the new head: $(printf '%s\n' "$CH" | wc -l)"
[ "$CH" = "$(git diff --name-only "$B" "$OH")" ]; ok $? "the same file list as base against earlier head"
d=0; for f in $CH; do case "$IN" in *"$f"*) continue ;; esac; [ "$(git rev-parse "$OH:$f")" = "$(git rev-parse "$NH:$f")" ] || { d=$((d+1)); echo "    DIFFERENT $f"; }; done
[ "$d" = 0 ]; ok $? "every file of the change but those two is the same blob at both heads ($d differ)"
for f in lib/record.ts lib/knife.ts lib/carve.ts prompts/revisit.md references/seams.md references/the-record.md references/lifecycle.md; do
  echo "    $(git rev-parse "$NH:$C/$f" | cut -c1-12)  $C/$f"
done
[ "$(git rev-parse "$OH:skills/fix-github-issue")" = "$(git rev-parse "$NH:skills/fix-github-issue")" ]; ok $? "skills/fix-github-issue, which the carve driver imports from, is the same tree at both heads"
echo
echo "4. Where else the cover rule is stated"
echo "  lines under $C at the new head that name a gap finding or an unowned criterion, the two changed files apart:"
git grep -nE '`gap`|unowned|no criterion' "$NH" -- "$C" ':!'"$C/prompts/confirm-carve.md" ':!'"$C/lib/validate.test.ts" ':!*.test.ts' | sed "s/^$NH://; s/^/    /" | cut -c1-220
echo
echo "checks: $checks; failed: $failed"
[ "$failed" = 0 ]
