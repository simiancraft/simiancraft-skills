#!/usr/bin/env bash
# What a merge of the base into this pull request's head brought, read from the commits with git
# alone: the head's parents, the incoming paths, whether the change's hunks are the same patch on
# both sides of the merge, and whether every file the change adds or edits, and every file the
# flow cases load, is the same blob before and after. Reads commits; touches nothing.
# usage (inside any clone that has all four commits):
#   catch-up-check.sh <old base> <old head> <new base> <new head>
set -u
OB=$(git rev-parse "$1"); OH=$(git rev-parse "$2"); NB=$(git rev-parse "$3"); NH=$(git rev-parse "$4")
H=skills/playwright-harness
echo "old base $OB"; echo "old head $OH"; echo "new base $NB"; echo "new head $NH"
echo "new head's parents: $(git rev-parse "$NH^1") $(git rev-parse "$NH^2")"
echo "old head is an ancestor of new head: $(git merge-base --is-ancestor "$OH" "$NH" && echo yes || echo no)"
echo "new base is an ancestor of new head: $(git merge-base --is-ancestor "$NB" "$NH" && echo yes || echo no)"
echo "old base is the merge base of old head and new base: $([ "$(git merge-base "$OH" "$NB")" = "$OB" ] && echo yes || echo no)"
echo; echo '$ git diff --numstat <old head> <new head>   (what the merge brought to the head)'
git diff --numstat "$OH" "$NH"
echo; echo '$ git diff --numstat <old base> <new base>   (how the base moved)'
git diff --numstat "$OB" "$NB"
echo "the two lists are the same: $([ "$(git diff --numstat "$OH" "$NH")" = "$(git diff --numstat "$OB" "$NB")" ] && echo yes || echo no)"
echo "incoming paths: $(git diff --name-only "$OH" "$NH" | wc -l); outside $H/: $(git diff --name-only "$OH" "$NH" | grep -vc "^$H/"); among lockfile, manifest, lint, type, and workflow configuration: $(git diff --name-only "$OH" "$NH" | grep -cE '^(bun\.lock|bun\.lockb|package\.json|biome\.jsonc?|bunfig\.toml|tsconfig.*\.json|\.github/)')"
# A patch id hashes context lines too, and here both sides added lines to one file a few lines
# apart, so each side's hunk has the other's lines as context. The lines a diff adds and removes,
# without context (-U0), are compared instead.
lines() { git diff -U0 "$1" "$2" -- ${3:-.} | grep -E '^[+-]' | grep -vE '^(\+\+\+|---) '; }
echo; echo '$ the lines the change adds and removes (git diff -U0 <base> <head>, no context), old pair then new pair'
a=$(lines "$OB" "$OH" | sha256sum | cut -c1-16); b=$(lines "$NB" "$NH" | sha256sum | cut -c1-16)
echo "$(lines "$OB" "$OH" | grep -c '^+') added, $(lines "$OB" "$OH" | grep -c '^-') removed, sha256 $a"; echo "$(lines "$NB" "$NH" | grep -c '^+') added, $(lines "$NB" "$NH" | grep -c '^-') removed, sha256 $b"; echo "equal: $([ "$a" = "$b" ] && echo yes || echo no)"
echo; echo '$ the same, for references/smoke-suite.md alone   (the one path both sides edited)'
F=$H/references/smoke-suite.md
a=$(lines "$OB" "$OH" $F | sha256sum | cut -c1-16); b=$(lines "$NB" "$NH" $F | sha256sum | cut -c1-16)
echo "$(lines "$OB" "$OH" $F | grep -c '^+') added, $(lines "$OB" "$OH" $F | grep -c '^-') removed, sha256 $a"; echo "$(lines "$NB" "$NH" $F | grep -c '^+') added, $(lines "$NB" "$NH" $F | grep -c '^-') removed, sha256 $b"; echo "equal: $([ "$a" = "$b" ] && echo yes || echo no)"
echo '$ and the lines the base added to it: git diff -U0 <old base> <new base> against git diff -U0 <old head> <new head>'
a=$(lines "$OB" "$NB" $F | sha256sum | cut -c1-16); b=$(lines "$OH" "$NH" $F | sha256sum | cut -c1-16)
echo "$(lines "$OB" "$NB" $F | grep -c '^+') added, $(lines "$OB" "$NB" $F | grep -c '^-') removed, sha256 $a"; echo "$(lines "$OH" "$NH" $F | grep -c '^+') added, $(lines "$OH" "$NH" $F | grep -c '^-') removed, sha256 $b"; echo "equal: $([ "$a" = "$b" ] && echo yes || echo no)"
echo '$ where each side'"'"'s lines sit in the file at the new head (git diff -U0 hunk headers)'
echo "the change's: $(git diff -U0 "$NB" "$NH" -- $F | grep -oE '^@@ [^@]+ @@' | tr '\n' ' ')"
echo "the base's:   $(git diff -U0 "$OH" "$NH" -- $F | grep -oE '^@@ [^@]+ @@' | tr '\n' ' ')"
echo; echo '$ the change'"'"'s own paths (git diff --name-only <new base> <new head>): same blob at the old head and the new head?'
n=0; d=0
for f in $(git diff --name-only "$NB" "$NH"); do
  x=$(git rev-parse -q --verify "$OH:$f" 2>/dev/null || echo absent-old); y=$(git rev-parse -q --verify "$NH:$f" 2>/dev/null || echo absent-new)
  if [ "$x" = "$y" ]; then n=$((n+1)); echo "same       $f"; else d=$((d+1)); echo "DIFFERENT  $f"; fi
done
echo "same: $n; different: $d"
echo; echo '$ other files the receipts load or cite: same blob at the old head and the new head?'
for f in $H/smoke/kit.mjs $H/smoke/data-page.case.mjs $H/smoke/static-loose.case.mjs $H/smoke/static-sub-path.case.mjs CONTRIBUTING.md package.json bun.lock biome.jsonc bunfig.toml tsconfig.json .github/workflows/ci.yml; do
  x=$(git rev-parse -q --verify "$OH:$f" 2>/dev/null || echo absent); y=$(git rev-parse -q --verify "$NH:$f" 2>/dev/null || echo absent)
  if [ "$x" = "$y" ]; then echo "same       $f$([ "$x" = absent ] && echo ' (absent at both)')"; else echo "DIFFERENT  $f"; fi
done
echo "the tree of $H/smoke/broken: $([ "$(git rev-parse "$OH:$H/smoke/broken")" = "$(git rev-parse "$NH:$H/smoke/broken")" ] && echo same || echo DIFFERENT)"
echo "the tree of $H/smoke/fixtures/flows: $([ "$(git rev-parse "$OH:$H/smoke/fixtures/flows")" = "$(git rev-parse "$NH:$H/smoke/fixtures/flows")" ] && echo same || echo DIFFERENT)"
echo; echo '$ what the flow files import, at the new head (relative specifiers only)'
git grep -hoE "from '\.[^']+'" "$NH" -- "$H/smoke/flow-*" "$H/smoke/run.mjs" | sort | uniq -c
echo "(the runner's import of ./kit.mjs spans lines: $(git show "$NH:$H/smoke/run.mjs" | grep -c "^} from './kit.mjs';") closing line found)"
echo; echo '$ incoming files that name a flow file, the flow site, or the runner'"'"'s third screenshot argument'
git diff --name-only "$OH" "$NH" | while read -r f; do c=$(git show "$NH:$f" | grep -cE 'flow-|flow_site|withFlowSite|fullPage' || true); echo "$c  $f"; done
echo; echo '$ incoming files that import the runner or call its screenshot with three arguments'
git diff --name-only "$OH" "$NH" | while read -r f; do c=$(git show "$NH:$f" | grep -cE "screenshot\([^)]*,[^)]*,[^)]*\)|from '\./run\.mjs'" || true); echo "$c  $f"; done
true
