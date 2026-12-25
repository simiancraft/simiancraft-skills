#!/usr/bin/env bash
# focused-tests-v3.sh <checkout>
#
# Version 3: adds the cases of the stuck-in-queue rule and the case that pins how it meets the
# best-run rule. Runs the focused test commands of the change from the root of the checkout named,
# and prints each command line, its whole output, and its exit code. CLAUDECODE is unset for each
# command, so bun prints one line per case where an agent's environment would hide the passes; the
# commands are otherwise as printed. The checkout path prints as <checkout>.
# Needs bash, git, and bun on PATH.
set -u
[ $# -eq 1 ] || { echo "usage: focused-tests-v3.sh <checkout>" >&2; exit 2; }
CHECKOUT=$(cd "$1" && pwd -P)
t() { # t <bun test arguments>...
  echo
  local shown='$ bun test' word
  for word in "$@"; do case "$word" in *' '*) shown="$shown \"$word\"" ;; *) shown="$shown $word" ;; esac; done
  echo "$shown"
  (cd "$CHECKOUT" && env -u CLAUDECODE NO_COLOR=1 bun test "$@" 2>&1)
  echo "exit code: $?"
}
{
echo "focused-tests v3: the change's focused test commands"
echo "checkout commit: $(git -C "$CHECKOUT" rev-parse HEAD)"
echo "modified or untracked files under skills/ in the checkout: $(git -C "$CHECKOUT" status --porcelain -- skills | wc -l)"
echo "bun $(bun --version)"
t skills/fix-github-issue/lib/pipeline.checks.test.ts -t "rerun stuck"
t skills/fix-github-issue/lib/pipeline.checks.test.ts -t "best completed run"
t skills/fix-github-issue/lib/pipeline.checks.test.ts -t "first look of a standing approval"
t skills/fix-github-issue/lib/pipeline.checks.test.ts -t "queued"
t skills/burn-down-github-issues/lib/pressure.test.ts -t "approval still stands"
t skills/fix-github-issue/lib/land.test.ts
t skills/fix-github-issue/lib/pipeline.checks.test.ts
t skills/burn-down-github-issues/lib/world-sweep.test.ts
} 2>&1 | sed -e "s#$CHECKOUT#<checkout>#g" -e 's/\x1b\[[0-9;]*m//g'
