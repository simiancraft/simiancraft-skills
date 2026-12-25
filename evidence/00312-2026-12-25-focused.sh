#!/usr/bin/env bash
# Runs the two tests this change adds in one checkout and prints the result.
#   focused.sh <checkout>
set -u
cd "$1" || exit 2
here=$(pwd -P)
echo "# checkout HEAD: $(git rev-parse HEAD)"
echo "# lane.ts blob in use: $(git hash-object skills/fix-github-issue/lib/lane.ts) (at HEAD: $(git rev-parse HEAD:skills/fix-github-issue/lib/lane.ts))"
echo "# work-lanes.test.ts blob in use: $(git hash-object skills/fix-github-issue/lib/work-lanes.test.ts) (at HEAD: $(git rev-parse HEAD:skills/fix-github-issue/lib/work-lanes.test.ts))"
echo "# bun $(bun --version); $(git --version); checkout path printed as <checkout>"
echo '$ bun test skills/fix-github-issue/lib/work-lanes.test.ts -t "resets no lane"'
NO_COLOR=1 bun test skills/fix-github-issue/lib/work-lanes.test.ts -t "resets no lane" 2>&1 | grep -v '^(skip)' | sed "s#$here#<checkout>#g"
rc=${PIPESTATUS[0]}
echo "[exit $rc]"
