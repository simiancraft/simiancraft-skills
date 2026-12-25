#!/usr/bin/env bash
# What a merge of main into the branch brought under the change, read from the commits with git.
# Run from any checkout that has the three commits:
#
#   bash 00313-2026-12-25-catch-up-check.sh <old-base> <old-head> <new-head>
#
# <old-base> and <old-head> are the pair the earlier receipts were captured against; <new-head> is
# the old head with main merged in. Nothing is checked out or written.
set -u
OB=$(git rev-parse "$1^{commit}"); OH=$(git rev-parse "$2^{commit}"); NH=$(git rev-parse "$3^{commit}")
C=skills/carve-github-issue
checks=0; failed=0
ok() { checks=$((checks+1)); if [ "$1" = 0 ]; then echo "  ok    $2"; else failed=$((failed+1)); echo "  FAIL  $2"; fi; }
# names <commit> <file>: every top-level function declared in the file
names() { git show "$1:$2" | sed -nE 's/^(export )?(async )?function ([A-Za-z0-9_]+).*/\3/p'; }
# fn <commit> <file> <name>: the text of a top-level function, from its declaration to the first line that is only "}"
fn() { git show "$1:$2" | awk -v n="$3" '$0 ~ "^(export )?(async )?function " n "[(<]" {on=1} on {print} on && /^}$/ {exit}'; }
hash() { sha256sum | cut -c1-16; }

echo "old base: $OB"; echo "old head: $OH"; echo "new head: $NH"
echo
echo "1. The new head is a merge of main into the old head"
P1=$(git rev-parse "$NH^1"); P2=$(git rev-parse "$NH^2" 2>/dev/null || echo none)
echo "  first parent:  $P1"; echo "  second parent: $P2"
[ "$P1" = "$OH" ]; ok $? "the first parent is the old head"
git merge-base --is-ancestor "$OB" "$P2"; ok $? "the old base is an ancestor of the second parent, so the second parent is a later main"
NB=$P2
echo "  commits of main between the old base and the second parent (first parent only):"
git log --first-parent --format='    %H %s' "$OB..$NB"

echo
echo "2. What the merge brought in (old head against new head)"
git diff --numstat "$OH" "$NH" | sed 's/^/    /'
IN=$(git diff --name-only "$OH" "$NH")
n=$(printf '%s\n' "$IN" | grep -c "^$C/")
[ "$n" = 0 ]; ok $? "no incoming file is under $C/ ($n are)"
n=$(printf '%s\n' "$IN" | grep -cE '^(bun\.lock|bun\.lockb|package\.json|biome\.jsonc?|tsconfig.*\.json|\.github/)')
[ "$n" = 0 ]; ok $? "no incoming file is the lockfile, the manifest, lint or type configuration, or a workflow ($n are)"
[ "$(git diff --name-only "$OB" "$NB")" = "$IN" ]; ok $? "the incoming files are exactly the files main changed between the old base and the second parent"

echo
echo "3. The change's own files, before and after the merge"
CH=$(git diff --name-only "$NB" "$NH")
echo "  files that differ between the second parent and the new head: $(printf '%s\n' "$CH" | wc -l)"
[ "$CH" = "$(git diff --name-only "$OB" "$OH")" ]; ok $? "the same file list as old base against old head"
d=0; for f in $CH; do [ "$(git rev-parse "$OH:$f")" = "$(git rev-parse "$NH:$f")" ] || { d=$((d+1)); echo "    DIFFERENT $f"; }; done
[ "$d" = 0 ]; ok $? "each of them is the same blob at the old head and at the new head ($d differ)"
a=$(git diff "$OB" "$OH" | git patch-id --stable | cut -d' ' -f1); b=$(git diff "$NB" "$NH" | git patch-id --stable | cut -d' ' -f1)
echo "  patch id, old base to old head: $a"; echo "  patch id, new base to new head: $b"
[ "$a" = "$b" ]; ok $? "the change is the same patch against either base"
echo "  tree of $C at the old head: $(git rev-parse "$OH:$C")"
echo "  tree of $C at the new head: $(git rev-parse "$NH:$C")"
[ "$(git rev-parse "$OH:$C")" = "$(git rev-parse "$NH:$C")" ]; ok $? "the whole $C folder is the same tree at both heads"
[ "$(git rev-parse "$OB:$C")" = "$(git rev-parse "$NB:$C")" ]; ok $? "the whole $C folder is the same tree at both bases"

echo
echo "4. How the change's files reach the incoming files"
for f in $IN; do
  echo "  $f"
  base=$(basename "$f")
  echo "    files under $C that import it, with the import line:"
  git grep -n "/$base'" "$NH" -- "$C" | sed "s/^$NH://; s/^/      /" || true
  [ -z "$(git grep -l "/$base'" "$NH" -- "$C")" ] && echo "      (none)"
  case "$f" in *.test.ts) continue ;; esac
  echo "    top-level functions whose text differs between the old head and the new head:"
  changed=""
  for name in $( { names "$OH" "$f"; names "$NH" "$f"; } | sort -u); do
    x=$(fn "$OH" "$f" "$name" | hash); y=$(fn "$NH" "$f" "$name" | hash)
    [ "$x" = "$y" ] || { changed="$changed $name"; echo "      $name ($x -> $y)"; }
  done
  echo "    top-level functions in the file at the new head: $(names "$NH" "$f" | wc -l); changed:$changed"
  imported=$(git grep -h -B8 "/$base'" "$NH" -- "$C" | tr -d '\n' | grep -oE "import (type )?\{[^}]*\} from '[^']*/$base'" | sed -E "s/import (type )?\{//; s/\}.*//" | tr ',' '\n' | sed -E 's/^ *(type )?//; s/ *$//' | grep -v '^$' | sort -u)
  echo "    names the $C folder imports from it: $(echo $imported)"
  for name in $imported; do
    x=$(fn "$OH" "$f" "$name" | hash); y=$(fn "$NH" "$f" "$name" | hash)
    [ "$x" = "$y" ]; ok $? "imported function $name has the same text at both heads ($x)"
    for c in $changed; do
      fn "$NH" "$f" "$name" | grep -qE "\b$c\(" ; r=$?
      [ "$r" != 0 ]; ok $? "imported function $name does not call the changed function $c"
    done
  done
  for c in $changed; do
    n=$(git grep -cw "$c" "$NH" -- "$C" | awk -F: '{s+=$NF} END {print s+0}')
    [ "$n" = 0 ]; ok $? "no file under $C names the changed function $c ($n lines do)"
  done
done

echo
echo "checks: $checks; failed: $failed"
[ "$failed" = 0 ]
