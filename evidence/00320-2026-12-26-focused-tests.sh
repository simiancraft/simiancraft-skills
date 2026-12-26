#!/usr/bin/env bash
# Runs the tests the change adds, by name, in one checkout, with a line for every test.
#   00320-2026-12-26-focused-tests.sh <checkout>
set -u
CHECKOUT=$(cd "$1" && pwd)
echo "commit: $(git -C "$CHECKOUT" rev-parse HEAD)"
t() { # t <file> <name pattern>
  echo; echo "\$ bun test $1 -t \"$2\""
  (cd "$CHECKOUT" && env -u CLAUDECODE NO_COLOR=1 bun test "$1" -t "$2" 2>&1) | grep -vE '^\(skip\)|^bun test v|^$' | sed -E 's/ \[[0-9.]+m?s\]//'
  echo "exit status: ${PIPESTATUS[0]}"
}
t skills/fix-github-issue/lib/scratch.test.ts "."
t skills/fix-github-issue/lib/work-lanes.test.ts "told to put scratch work"
t skills/fix-github-issue/lib/work-lanes.test.ts "scratch folder, over a whole run"
t skills/fix-github-issue/lib/work-lanes.test.ts "rejects unusable supplied values"
