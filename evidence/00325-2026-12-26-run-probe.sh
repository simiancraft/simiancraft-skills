#!/bin/bash
# Usage: run-probe.sh <checkout> <sync|waiting>
# Runs transition-probe.ts from the root of <checkout> with the stand-in gh first on PATH.
set -u
here=$(cd "$(dirname "$0")" && pwd)
checkout=$1
mode=$2
scratch=$(mktemp -d /tmp/proof-213-XXXXXX)
export STANDIN_LOG=$scratch/log STANDIN_PLAN=$scratch/plan STANDIN_READS=$scratch/reads
: >"$STANDIN_LOG"
: >"$STANDIN_PLAN"
mkdir -p "$STANDIN_READS"
cd "$checkout" || exit 2
echo "# transition-probe.ts $mode"
echo "# commit under test: $(/usr/bin/git rev-parse HEAD)"
echo "# labels.ts blob: $(/usr/bin/git rev-parse HEAD:skills/fix-github-issue/lib/labels.ts)  shell.ts blob: $(/usr/bin/git rev-parse HEAD:skills/fix-github-issue/lib/shell.ts)"
echo "# working tree changes under skills/: $(/usr/bin/git status --porcelain -- skills | wc -l)"
echo "# bun $(bun --version); gh on PATH is the stand-in: $(PATH="$here/standin:$PATH" command -v gh | sed "s#$here#<evidence>#")"
echo
PATH="$here/standin:$PATH" bun "$here/transition-probe.ts" "$mode"
rc=$?
echo
echo "# exit code: $rc"
exit $rc
