#!/usr/bin/env bash
# Runs one commit's test file over another commit's production file: do the cases a revision added
# fail on the code the revision replaced?
#
#   00317-2026-12-25-tests-over-other-production.sh <commit of the tests> <commit of the production file> [production file] [test file]
#
# Run from the root of a checkout that has its dependencies installed (the copy links the
# checkout's node_modules). The tree of the first commit is copied to a temporary directory with
# `git archive`, the one production file is replaced by its blob at the second commit, and the test
# file is run there, first as committed and then over the other file. The checkout is not edited.
# Run with CLAUDECODE unset, or bun prints no line for a passing case.
set -u
tests=$(git rev-parse "$1"); production=$(git rev-parse "$2")
file=${3:-skills/burn-down-github-issues/loop.ts}; test=${4:-skills/burn-down-github-issues/loop.opening.test.ts}
here=$(pwd -P)
copy=$(mktemp -d "${TMPDIR:-/tmp}/tests-over-XXXXXX")
git archive "$tests" | tar -x -C "$copy"
ln -s "$here/node_modules" "$copy/node_modules"
echo "# $test of $tests, run over $file of two commits"
echo "# bun $(bun --version); captured $(date -u +%Y-%m-%dT%H:%M:%SZ); the copy of the tree is printed as <copy>"
echo "# blob of $file at $tests: $(git rev-parse "$tests:$file")"
echo "# blob of $file at $production: $(git rev-parse "$production:$file")"
echo
echo "\$ bun test $test    # over $file as committed at $(echo "$tests" | cut -c1-7): blob $(git hash-object "$copy/$file")"
(cd "$copy" && bun test "$test" 2>&1) | sed "s#$copy#<copy>#g"; echo "[exit ${PIPESTATUS[0]}]"
git show "$production:$file" > "$copy/$file"
echo
echo "\$ bun test $test    # over $file of $(echo "$production" | cut -c1-7): blob $(git hash-object "$copy/$file")"
(cd "$copy" && bun test "$test" 2>&1) | sed "s#$copy#<copy>#g"; echo "[exit ${PIPESTATUS[0]}]"
