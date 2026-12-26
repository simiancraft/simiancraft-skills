#!/usr/bin/env bash
# focused.sh <checkout> : the reconcile tests of lane-work.test.ts, as the checkout holds them.
set -u
cd "$1/skills/fix-github-issue" || exit 2
top=$(git rev-parse --show-toplevel)
echo "# checkout HEAD: $(git rev-parse HEAD)"
echo "# lane.ts blob $(git hash-object lib/lane.ts); resume.ts blob $(git hash-object lib/resume.ts); lane-work.test.ts blob $(git hash-object lib/lane-work.test.ts)"
echo "# the checkout's path is printed as <checkout>; git $(git --version | cut -d' ' -f3), bun $(bun --version)"
echo "\$ cd skills/fix-github-issue && bun test lib/lane-work.test.ts -t 'reconcile at a loop start'"
NO_COLOR=1 bun test lib/lane-work.test.ts -t 'reconcile at a loop start' > /tmp/focused-149.$$ 2>&1
rc=$?
grep -v '^(skip)' /tmp/focused-149.$$ | sed "s#$top#<checkout>#g"
rm -f /tmp/focused-149.$$
echo "# exit: $rc"
