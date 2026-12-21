#!/usr/bin/env bash
# Usage: 00113-2026-12-20-catch-up.sh <old base> <old head> <new base> <new head>   (run inside any clone that has all four)
# Prints what a merge of the base into the head brought, read from the commits with git alone:
# whether the change's own files and the files the receipts execute are the same blobs before and
# after, whether the change's hunks are the same patch, and what the incoming files are.
set -u
OB=$(git rev-parse "$1"); OH=$(git rev-parse "$2"); NB=$(git rev-parse "$3"); NH=$(git rev-parse "$4")
echo "old base $OB"; echo "old head $OH"; echo "new base $NB"; echo "new head $NH"
echo "new head's parents: $(git rev-parse $NH^1) $(git rev-parse $NH^2)"
echo "old head is an ancestor of new head: $(git merge-base --is-ancestor $OH $NH && echo yes || echo no)"
echo "new base is an ancestor of new head: $(git merge-base --is-ancestor $NB $NH && echo yes || echo no)"
echo; echo '$ git diff --numstat <old head> <new head>   (what the merge brought to the head)'
git diff --numstat $OH $NH
echo; echo '$ git diff --numstat <old base> <new base>   (how the base moved)'
git diff --numstat $OB $NB
echo; echo '$ incoming paths by kind'
git diff --name-only $OH $NH | awk '{ n=split($0,a,"."); k=(n>1?a[n]:"(none)"); c[k]++ } END { for (k in c) print c[k], "." k }' | sort
echo "incoming paths outside skills/how-to-plan/: $(git diff --name-only $OH $NH | grep -vc '^skills/how-to-plan/')"
echo "incoming paths among lockfile, manifest, lint, type, and workflow configuration: $(git diff --name-only $OH $NH | grep -cE '^(bun\.lock|bun\.lockb|package\.json|biome\.jsonc?|tsconfig.*\.json|\.github/)')"
echo; echo '$ the change: git diff --numstat <base> <head>, old pair then new pair'
git diff --numstat $OB $OH; echo '--'; git diff --numstat $NB $NH
echo; echo '$ git diff <base> <head> | git patch-id --stable, old pair then new pair'
a=$(git diff $OB $OH | git patch-id --stable | cut -d' ' -f1); b=$(git diff $NB $NH | git patch-id --stable | cut -d' ' -f1)
echo "$a"; echo "$b"; echo "equal: $([ "$a" = "$b" ] && echo yes || echo no)"
echo; echo '$ same blob at the old head and the new head?'
n=0; d=0
for f in $(git diff --name-only $NB $NH) \
  skills/fix-github-issue/lib/shell.ts skills/fix-github-issue/lib/stop.ts skills/fix-github-issue/lib/stopping.test.ts \
  skills/carve-github-issue/lib/claims.ts skills/carve-github-issue/lib/claims.test.ts skills/carve-github-issue/lib/fake-tracker.ts \
  skills/carve-github-issue/lib/callbacks.ts skills/carve-github-issue/lib/knife.ts skills/appraise-github-issues/lib/appraise.ts \
  skills/burn-down-github-issues/loop.ts skills/burn-down-github-issues/lib/floor/floor.ts skills/burn-down-github-issues/lib/pressure.test.ts \
  .github/workflows/ci.yml package.json bun.lock biome.jsonc tsconfig.json; do
  x=$(git rev-parse -q --verify $OH:$f 2>/dev/null || echo absent-old); y=$(git rev-parse -q --verify $NH:$f 2>/dev/null || echo absent-new)
  if [ "$x" = "$y" ]; then n=$((n+1)); echo "same       $f"; else d=$((d+1)); echo "DIFFERENT  $f ($x $y)"; fi
done
echo "same: $n; different: $d"
echo; echo '$ every *.ts file: blobs that differ between the old head and the new head'
git diff --name-only $OH $NH -- '*.ts' | wc -l
echo; echo '$ *.ts files at the new head that name the incoming folder (how-to-plan)'
git grep -l 'how-to-plan' $NH -- '*.ts' | sed "s/^$NH://" || true
echo "count: $(git grep -l 'how-to-plan' $NH -- '*.ts' | wc -l)"
true
