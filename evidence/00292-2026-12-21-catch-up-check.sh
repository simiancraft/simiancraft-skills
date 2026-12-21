#!/usr/bin/env bash
# What a merge of the base into this pull request's head brought, read from the commits with git
# alone: the head's parents, the incoming paths, whether the lines the change adds and removes are
# the same on both sides of the merge, whether every file the change adds or edits is the same
# blob before and after, and which incoming files the WebGL cases load. Reads commits; touches
# nothing.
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
# A patch id hashes context lines too, and both sides added lines to one file, so the lines a diff
# adds and removes, without context (-U0), are compared instead.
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
echo '$ where each side'"'"'s lines sit in the file (git diff -U0 hunk headers)'
echo "the change's, at the old head: $(git diff -U0 "$OB" "$OH" -- $F | grep -oE '^@@ [^@]+ @@' | tr '\n' ' ')"
echo "the change's, at the new head: $(git diff -U0 "$NB" "$NH" -- $F | grep -oE '^@@ [^@]+ @@' | tr '\n' ' ')"
echo "the base's, at the new head:   $(git diff -U0 "$OH" "$NH" -- $F | grep -oE '^@@ [^@]+ @@' | tr '\n' ' ')"
echo; echo '$ the change'"'"'s own paths (git diff --name-only <new base> <new head>): same blob at the old head and the new head?'
n=0; d=0
for f in $(git diff --name-only "$NB" "$NH"); do
  x=$(git rev-parse -q --verify "$OH:$f" 2>/dev/null || echo absent-old); y=$(git rev-parse -q --verify "$NH:$f" 2>/dev/null || echo absent-new)
  if [ "$x" = "$y" ]; then n=$((n+1)); echo "same       $f"; else d=$((d+1)); echo "DIFFERENT  $f"; fi
done
echo "same: $n; different: $d"
echo; echo '$ other files the receipts load or cite: same blob at the old head and the new head?'
for f in $H/smoke/run.mjs $H/smoke/kit.mjs $H/SKILL.md CONTRIBUTING.md package.json bun.lock biome.jsonc bunfig.toml tsconfig.json .github/workflows/ci.yml; do
  x=$(git rev-parse -q --verify "$OH:$f" 2>/dev/null || echo absent); y=$(git rev-parse -q --verify "$NH:$f" 2>/dev/null || echo absent)
  if [ "$x" = "$y" ]; then echo "same       $f$([ "$x" = absent ] && echo ' (absent at both)')"; else echo "DIFFERENT  $f"; fi
done
echo "the other must-fail cases (smoke/broken without the WebGL one), by blob: $(for f in $(git ls-tree --name-only "$NH" $H/smoke/broken/ | grep -v webgl); do [ "$(git rev-parse -q --verify "$OH:$f")" = "$(git rev-parse "$NH:$f")" ] || echo "DIFFERENT $f"; done | grep -c . | sed 's/^0$/all same/')"
echo; echo '$ git diff <old head> <new head> -- smoke/run.mjs   (the incoming change to the runner every case goes through)'
git diff "$OH" "$NH" -- $H/smoke/run.mjs
echo; echo '$ what the WebGL files import, at the new head (relative specifiers only)'
git grep -hoE "from '\.[^']+'" "$NH" -- "$H/smoke/webgl*" "$H/smoke/broken/webgl-software-as-hardware.case.mjs" | sort | uniq -c
echo; echo '$ how the WebGL files call the runner'"'"'s screenshot (the function the incoming change gave a third parameter)'
git grep -nE 'screenshot\(' "$NH" -- "$H/smoke/webgl*" "$H/smoke/broken/webgl-software-as-hardware.case.mjs" | sed "s/^$NH://"
echo; echo '$ incoming files that name a WebGL file, the discriminator, or the ANGLE arguments'
git diff --name-only "$OH" "$NH" | while read -r f; do c=$(git show "$NH:$f" | grep -cE 'webgl|classifyRenderer|requireRenderer|use-angle|SwiftShader|llvmpipe' || true); echo "$c  $f"; done
echo; echo '$ discovered cases under the three smoke folders (*.case.mjs outside broken/), old head then new head'
count() { git ls-tree -r --name-only "$1" skills/ | grep -E '^skills/[^/]+/smoke/[^/]+\.case\.mjs$' | wc -l; }
echo "$(count "$OH") $(count "$NH")"
echo "must-fail cases in $H/smoke/broken, old head then new head: $(git ls-tree --name-only "$OH" $H/smoke/broken/ | grep -c 'case\.mjs$') $(git ls-tree --name-only "$NH" $H/smoke/broken/ | grep -c 'case\.mjs$')"
true
