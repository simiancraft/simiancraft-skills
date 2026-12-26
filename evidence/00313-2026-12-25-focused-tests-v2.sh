#!/usr/bin/env bash
# The change's own tests, by name, from the root of a checkout. Prints each command and its result lines.
# usage: focused.sh <label>
set -u
label=$1
echo "label: $label"
echo "commit: $(git rev-parse HEAD)"
echo "production files that differ from the commit: $(git status --porcelain -- skills/carve-github-issue/lib/record.ts skills/carve-github-issue/lib/knife.ts skills/carve-github-issue/lib/carve.ts | wc -l)"
echo "bun: $(bun --version)"
echo "(the checkout's absolute path is printed as <checkout>)"
run() {
  echo
  echo "\$ bun test $1 -t \"$2\""
  env -u CLAUDECODE bun test "$1" -t "$2" 2>&1 | grep -v '^(skip)' | sed "s#$(pwd -P)#<checkout>#g"
  echo "[exit ${PIPESTATUS[0]}]"
}
D=skills/carve-github-issue/lib
run $D/knife.test.ts "withdrawn by an edit of the body"
run $D/carve.test.ts "edit of the body"
run $D/carve.test.ts "body cite"
run $D/validate.test.ts "may not drop"
run $D/validate.test.ts "one adopted child"
run $D/validate.test.ts "an amend may leave a withdrawn criterion"
echo
echo "\$ bun test $D/knife.test.ts $D/carve.test.ts $D/validate.test.ts"
env -u CLAUDECODE bun test $D/knife.test.ts $D/carve.test.ts $D/validate.test.ts 2>&1 | grep -E '^\(fail\)|^ *[0-9]+ (pass|fail)|^Ran |error:' | sed "s#$(pwd -P)#<checkout>#g" | sort -u
echo "[exit ${PIPESTATUS[0]}]"
