#!/usr/bin/env bash
# The source-shape test of loop.ts (loop.source.test.ts) under LF and CRLF line endings, with
# controls for the finish admission case. Run from the root of a scratch checkout of the commit:
# it rewrites tracked files in place and restores each with `git checkout`.
#
#   bash line-endings.sh
set -u
B=skills/burn-down-github-issues
T=$B/loop.source.test.ts
P=$B/loop.ts
CASE='finish admission stays at each worker item > refuses before any resume inspection or worker dispatch'
echo "commit: $(git rev-parse HEAD)"
[ -z "$(git status --porcelain)" ] || { echo "the checkout is not clean; stopping"; exit 2; }
echo "bun: $(bun --version)"
unexpected=0

# Every file the test reads as text, taken from its readFileSync calls.
READ=$(grep -oE "import\.meta\.dir, '[^']+'" $T | sed -E "s/.*'([^']+)'/\1/" | while read -r rel; do realpath --relative-to=. "$B/$rel"; done | sort -u)
echo "files the test reads as text:"; printf '%s\n' "$READ" | sed 's/^/   /'

crlf() { sed -i 's/$/\r/' "$@"; }
endings() { for f in "$@"; do echo "   $f: $(wc -l < "$f") lines, $(grep -c $'\r$' "$f") ending CR LF"; done; }
totals=''; fails=''; rc=0
suite() { # runs the test file; sets rc, totals, fails
  local out
  out=$(NO_COLOR=1 bun test $T 2>&1); rc=$?
  totals=$(printf '%s\n' "$out" | grep -E '^ *[0-9]+ (pass|fail)$' | tr -s ' ' | tr '\n' ',' | sed 's/,$//; s/^ //')
  fails=$(printf '%s\n' "$out" | grep -E '^\(fail\)' | sed -E 's/ \[[0-9.]+ms\]$//' | sort -u)
}
report() { echo "   bun test $T: exit $rc; $totals"; [ -z "$fails" ] || printf '%s\n' "$fails" | sed 's/^/     /'; }

echo
echo "== 1. as committed"
endings $P
suite; report; lf_rc=$rc

echo
echo "== 2. loop.ts rewritten with CRLF line endings"
crlf $P; endings $P
suite; report; crlf_rc=$rc
git checkout -q -- $P

echo
echo "== 3. every file the test reads rewritten with CRLF line endings"
# shellcheck disable=SC2086
crlf $READ; endings $READ
suite; report; all_rc=$rc
# shellcheck disable=SC2086
git checkout -q -- $READ

echo
echo "== 4. controls: one edit to loop.ts at a time; the finish admission case must fail"
if ! grep -q 'finish admission stays at each worker item' $T; then
  echo "   this commit's test file has no finish admission case; no controls run"
else
  control() { # id, ending, perl substitution, description
    local id=$1 ending=$2 edit=$3 what=$4
    perl -0pi -e "$edit" $P
    if git diff --quiet -- $P; then echo "$id  EDIT DID NOT APPLY ($what)"; exit 3; fi
    echo
    echo "-- $id ($ending)  $what"
    git diff -U0 -- $P | grep -E '^[-+][^-+]' | sed 's/^/   /'
    [ "$ending" = LF ] || crlf $P
    suite; report
    if printf '%s\n' "$fails" | grep -qF "$CASE"; then echo "   CAUGHT by the finish admission case"
    else unexpected=$((unexpected+1)); echo "   NOT CAUGHT by the finish admission case"; fi
    git checkout -q -- $P
  }
  for ending in LF CRLF; do
    if [ "$ending" = LF ] && [ "$lf_rc" -ne 0 ]; then echo "   the unedited run fails under LF; no LF controls run"; continue; fi
    if [ "$ending" = CRLF ] && [ "$crlf_rc" -ne 0 ]; then echo; echo "   the unedited run already fails under CRLF, so a control there would show nothing; no CRLF controls run"; continue; fi
    control C1 $ending 's/\n  if \(!\(await holdForDispatch\(`#\$\{issue.number\}`\)\)\) return;\n\n  const holder = (claimHolder\(ctx, issue.number, new Map\(\)\);)\n/\n  const holder = $1\n  if (!(await holdForDispatch(`#\${issue.number}`))) return;\n\n/' 'resumePull reads the claim holder before it asks the hold'
    control C2 $ending 's/\}\): Promise<void> \{\n  if \(!\(await holdForDispatch\(`#\$\{issue.number\}`\)\)\) return;/}): Promise<void> {\n  await holdForDispatch(`#\${issue.number}`);/' 'resumePull asks the hold and ignores a refusal'
    control C3 $ending 's/\}\): Promise<void> \{\n  if \(!\(await holdForDispatch\(`#\$\{issue.number\}`\)\)\) return;/}): Promise<void> {\n  await waitForGo(`#\${issue.number}`);/' 'resumePull holds with waitForGo, the line before the change'
    control C4 $ending 's/\}\): Promise<void> \{\n  if \(!\(await holdForDispatch\(`#\$\{issue.number\}`\)\)\) return;/}): Promise<void> {\n  log(`resuming #\${issue.number}`);\n  if (!(await holdForDispatch(`#\${issue.number}`))) return;/' 'resumePull logs before it asks the hold'
    control C5 $ending 's/      if \(!\(await holdForDispatch\(`#\$\{issue.number\}`\)\)\) return;/      await holdForDispatch(`#\${issue.number}`);/' 'the Ready callback asks the hold and ignores a refusal'
    control C6 $ending 's/    await waitForGo\(\n      .the merge queue.,/    await holdForDispatch(\n      "the merge queue",/' 'the merge seam calls the dispatch hold'
  done
fi

echo
echo "SUMMARY as committed: exit $lf_rc; CRLF loop.ts: exit $crlf_rc; CRLF in every file read: exit $all_rc; controls not caught: $unexpected"
echo "tree after the pass: $(git status --porcelain | wc -l) changed entries"
