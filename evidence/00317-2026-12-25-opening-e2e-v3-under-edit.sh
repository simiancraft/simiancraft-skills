#!/usr/bin/env bash
# Runs one scene of 00317-2026-12-25-opening-e2e-v3.sh over a checkout with one edit of
# 00317-2026-12-25-mutants-v3.ts in place: does the scene show the edit?
#
#   00317-2026-12-25-opening-e2e-v3-under-edit.sh <scratch checkout> <edit id> <scene> [driver arguments...]
#
# The scratch checkout must be clean and have its dependencies installed; the edit is made in it,
# its diff is printed, the scene runs, and `git checkout -- .` restores it. Never run this in a
# checkout that holds work. Needs the scene script, its stand-ins, and the mutation script beside it.
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
C=$(cd "$1" && pwd); EDIT=$2; SCENE=$3; shift 3
[ -z "$(git -C "$C" status --porcelain)" ] || { echo "the checkout is not clean" >&2; exit 2; }
echo "# scene $SCENE of 00317-2026-12-25-opening-e2e-v3.sh over $(git -C "$C" rev-parse HEAD) with one edit in place"
echo "# captured $(date -u +%Y-%m-%dT%H:%M:%SZ); bun $(bun --version)"
(cd "$C" && bun "$HERE/00317-2026-12-25-mutants-v3.ts" --apply "$EDIT") || exit 2
echo
bash "$HERE/00317-2026-12-25-opening-e2e-v3.sh" "$C" "$SCENE" "$@"
git -C "$C" checkout -q -- .
echo
echo "\$ git status --porcelain    # in the scratch checkout, after the restore"
git -C "$C" status --porcelain; echo "[$([ -z "$(git -C "$C" status --porcelain)" ] && echo 'empty: every file is restored' || echo 'NOT EMPTY')]"
