#!/usr/bin/env bash
# boundary-park-probe-v2.sh <scratch checkout>
#
# Applies 00287-2026-12-25-boundary-park-probe-v2.patch (beside this script) to the checkout, runs
# its two parts, then runs the second part again under one edit to pipeline.ts, and restores the
# checkout. The patch adds two describe blocks to pressure.test.ts and changes nothing else:
#   part 1 (rows 1 to 8, as in the first version): the real land(), mergeAllowed, and
#     effectiveTouches, cut from pipeline.ts as committed, run to the merge boundary;
#   part 2 (rows 9 to 12, new): the real land() run past the boundary to its own call of the
#     checks gate, which is replaced by a recorder; it prints the expectation land() handed it.
# The edit: `bestRun: ctx.landPastBoundary === issue.number,` becomes `bestRun: true,`.
# Files are edited in place: never run this in a checkout whose state matters. The checkout path
# prints as <checkout>. Needs bash, git, and bun on PATH.
set -u
[ $# -eq 1 ] || { echo "usage: boundary-park-probe-v2.sh <scratch checkout>" >&2; exit 2; }
CHECKOUT=$(cd "$1" && pwd -P)
HERE=$(cd "$(dirname "$0")" && pwd -P)
PATCH=$HERE/00287-2026-12-25-boundary-park-probe-v2.patch
[ -f "$PATCH" ] || PATCH=$HERE/boundary-park-probe-v2.patch
g() { git -C "$CHECKOUT" "$@"; }
probe() { (cd "$CHECKOUT" && env -u CLAUDECODE NO_COLOR=1 bun test skills/burn-down-github-issues/lib/pressure.test.ts -t "$1" 2>&1); echo "exit code: $?"; }
{
echo "boundary-park-probe v2: the real land() of the checkout, to the merge boundary and to its checks gate"
echo "checkout commit: $(g rev-parse HEAD)"
echo "modified or untracked files in the checkout before the patch: $(g status --porcelain | wc -l)"
echo "bun $(bun --version)"
echo
echo '$ git apply 00287-2026-12-25-boundary-park-probe-v2.patch'
g apply "$PATCH"; echo "exit code: $?"
echo "files changed by the patch: $(g status --porcelain | tr '\n' ' ')"
echo
echo '=== part 1. $ bun test skills/burn-down-github-issues/lib/pressure.test.ts -t "probe 287 the boundary park"'
probe 'probe 287 the boundary park'
echo
echo '=== part 2. $ bun test skills/burn-down-github-issues/lib/pressure.test.ts -t "probe 287 what the real land"'
probe 'probe 287 what the real land'
echo
echo '=== part 2 again, under the edit'
sed -i 's/bestRun: ctx.landPastBoundary === issue.number,/bestRun: true,/' "$CHECKOUT/skills/fix-github-issue/lib/pipeline.ts"
echo '$ git diff -- skills/fix-github-issue/lib/pipeline.ts'
g diff -- skills/fix-github-issue/lib/pipeline.ts
probe 'probe 287 what the real land'
g checkout -- .
echo
echo "modified or untracked files in the checkout after the restore: $(g status --porcelain | wc -l)"
} 2>&1 | sed -e "s#$CHECKOUT#<checkout>#g"
