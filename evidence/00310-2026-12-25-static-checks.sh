#!/usr/bin/env bash
# static-checks.sh <base> <reviewed> <head>
#
# Read-only git commands over three commits of the repository the current directory is a checkout
# of: the base the change was cut from, the commit a review last read, and the head. Each block is
# the command as a reader would type it, then what it printed.
set -u
B=$1
R=$2
H=$3
LIB=skills/fix-github-issue/lib
run() {
  printf '$ %s\n' "$1"
  eval "$1"
  echo
}

echo "Static checks of the change: base $B, reviewed $R, head $H."
echo "Each block is the command, then its output. Run from a checkout of the repository."
echo

echo "== the whole change, base to head =="
run "git merge-base --is-ancestor $B $H; echo \$?"
run "git diff --stat $B $H"
run "git grep -n -E \"ghWaiting|apiWaiting|mutateWaiting|RateLimited|RateLimitWaitExhausted|rateLimitedIn|RATE_LIMIT|scriptedGh\" $H -- skills agents | grep -v -E \"lib/(shell\\.ts|shell\\.rate-limit\\.test\\.ts|scripted-gh\\.fixture\\.ts):\" | wc -l"
run "git grep -n \"ctx\\.sleep\" $H -- skills   # every reader of the new context field"
run "for c in $B $H; do git grep -n -E \"^export (async )?function (sh|shUntrimmed|api|mutate)\\(\" \$c -- $LIB/shell.ts; git show \$c:$LIB/shell.ts | grep -A6 \"^export function mutate(\"; done"
run "git diff --name-only $B $H -- \"*.test.ts\"   # test files the change touches"
run "git grep -n -i \"rate limit\" $H -- skills/burn-down-github-issues/references/architecture.md"

echo "== the revision, reviewed to head =="
run "git merge-base --is-ancestor $R $H; echo \$?"
run "git rev-list --count $R..$H"
run "git diff --numstat $R $H"
run "git diff $R $H -- $LIB/shell.rate-limit.test.ts | grep -E \"^\\+ +it\\(\"   # tests the revision adds"
run "for c in $R $H; do git show \$c:$LIB/shell.rate-limit.test.ts | grep -c -E \"^ +it\\(\"; done   # tests in the file at each commit"
run "git show $H:$LIB/shell.ts | grep -n -A32 \"^async function throughRateLimit\"   # every read of the stop, and what is awaited"
run "git show $H:$LIB/shell.ts | sed -n '/^async function throughRateLimit/,/^}/p' | grep -c -w await   # lines that await, in the whole function"

echo "== where a stop begins, and the other wait that asks again =="
run "git grep -n \"beginStop()\" $H -- skills ':!*.test.ts'   # every caller outside the tests"
run "git grep -n \"shutdownAgents(\" $H -- skills ':!*.test.ts'   # and every caller of the one that is a function"
run "for c in $B $R $H; do git show \$c:$LIB/shell.ts | sed -n '/^export async function readThroughOutage/,/^}/p' | sha256sum; done   # the same text at all three"
run "git show $H:$LIB/shell.ts | sed -n '/^export async function readThroughOutage/,/^}/p' | grep -n -B2 -A4 stoppableSleep"
