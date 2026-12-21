#!/usr/bin/env bash
# focused-tests-v2.sh <checkout>
#
# Version 2: the checks file is run whole, and the two cases of the revision are also run by name.
# Runs the focused test commands of the change from the root of the checkout named, and prints
# each command line, its whole output, and its exit code. The checkout path prints as <checkout>.
# Needs bash, git, and bun on PATH.
set -u
[ $# -eq 1 ] || { echo "usage: focused-tests-v2.sh <checkout>" >&2; exit 2; }
CHECKOUT=$(cd "$1" && pwd -P)
{
echo "focused-tests: the change's focused test commands"
echo "checkout commit: $(git -C "$CHECKOUT" rev-parse HEAD)"
echo "modified or untracked files under skills/ in the checkout: $(git -C "$CHECKOUT" status --porcelain -- skills | wc -l)"
echo "bun $(bun --version)"

echo
echo '$ bun test skills/fix-github-issue/lib/land.test.ts'
(cd "$CHECKOUT" && bun test skills/fix-github-issue/lib/land.test.ts 2>&1)
rc=$?
echo "exit code: $rc"

echo
echo '$ bun test skills/fix-github-issue/lib/pipeline.checks.test.ts'
(cd "$CHECKOUT" && bun test skills/fix-github-issue/lib/pipeline.checks.test.ts 2>&1)
rc=$?
echo "exit code: $rc"

echo
echo '$ bun test skills/fix-github-issue/lib/pipeline.checks.test.ts -t "first look of a standing approval"'
(cd "$CHECKOUT" && bun test skills/fix-github-issue/lib/pipeline.checks.test.ts -t "first look of a standing approval" 2>&1)
rc=$?
echo "exit code: $rc"

echo
echo '$ bun test skills/burn-down-github-issues/lib/pressure.test.ts -t "approval still stands"'
(cd "$CHECKOUT" && bun test skills/burn-down-github-issues/lib/pressure.test.ts -t "approval still stands" 2>&1)
rc=$?
echo "exit code: $rc"

echo
echo '$ bun test skills/burn-down-github-issues/lib/world-sweep.test.ts'
(cd "$CHECKOUT" && bun test skills/burn-down-github-issues/lib/world-sweep.test.ts 2>&1)
rc=$?
echo "exit code: $rc"
} 2>&1 | sed -e "s#$CHECKOUT#<checkout>#g" -e 's/\x1b\[[0-9;]*m//g'
