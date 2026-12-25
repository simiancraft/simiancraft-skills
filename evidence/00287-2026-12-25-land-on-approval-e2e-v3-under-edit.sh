#!/usr/bin/env bash
# land-on-approval-e2e-v3-under-edit.sh <scratch checkout>
#
# The break-it control for scene N. Makes one edit to pipeline.ts in the checkout, prints it, runs
# scenes N and O of 00287-2026-12-25-land-on-approval-e2e-v3.sh (beside this script) from that
# checkout, and restores the file. The edit: `const stuck = stuckInQueue(judged);` becomes
# `const stuck = stuckInQueue(rollup);`, which is what main's side of the merge conflict read.
# Files are edited in place: never run this in a checkout whose state matters.
set -u
[ $# -eq 1 ] || { echo "usage: land-on-approval-e2e-v3-under-edit.sh <scratch checkout>" >&2; exit 2; }
CHECKOUT=$(cd "$1" && pwd -P)
HERE=$(cd "$(dirname "$0")" && pwd -P)
E2E=$HERE/00287-2026-12-25-land-on-approval-e2e-v3.sh
[ -f "$E2E" ] || E2E=$HERE/land-on-approval-e2e-v3.sh
F=skills/fix-github-issue/lib/pipeline.ts
echo "land-on-approval-e2e-v3 under one edit; the checkout is at $(git -C "$CHECKOUT" rev-parse HEAD)"
echo "modified or untracked files in the checkout before the edit: $(git -C "$CHECKOUT" status --porcelain | wc -l)"
sed -i 's/const stuck = stuckInQueue(judged);/const stuck = stuckInQueue(rollup);/' "$CHECKOUT/$F"
echo "\$ git diff -- $F"
git -C "$CHECKOUT" diff -- "$F"
echo
bash "$E2E" "$CHECKOUT" NO
git -C "$CHECKOUT" checkout -- "$F"
echo
echo "modified or untracked files in the checkout after the restore: $(git -C "$CHECKOUT" status --porcelain | wc -l)"
