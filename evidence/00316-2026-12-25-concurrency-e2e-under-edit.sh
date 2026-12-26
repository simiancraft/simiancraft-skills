#!/usr/bin/env bash
# Control for 00316-2026-12-25-concurrency-e2e.sh: shows that each scene's count would move if the
# driver stopped honouring the flag at that scene's own call. One edit at a time is made to
# skills/burn-down-github-issues/loop.ts in a scratch checkout, the matching scene is run with
# `--concurrency 1` (the fixture config says concurrency 2 and appraiserConcurrency 3), and the file
# is restored with `git checkout`.
#
#   00316-2026-12-25-concurrency-e2e-under-edit.sh <scratch checkout>
#
# Use a scratch checkout: a killed run can leave an edit in place.
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
CHECKOUT=$(cd "$1" && pwd)
FILE=skills/burn-down-github-issues/loop.ts
echo "# One edit to $FILE at a time, then one scene with --concurrency 1, then the file restored"
echo "# commit checked out: $(git -C "$CHECKOUT" rev-parse HEAD)"
echo "# bun $(bun --version); captured $(date -u +%Y-%m-%dT%H:%M:%SZ)"
echo
row() { # row <id> <scene> <what> <find> <replace>
  local id=$1 scene=$2 what=$3
  echo "edit $id: $what"
  FIND=$4 REPLACE=$5 python3 - "$CHECKOUT/$FILE" <<'PY'
import os, sys
path = sys.argv[1]
text = open(path).read()
find, replace = os.environ['FIND'], os.environ['REPLACE']
count = text.count(find)
print(f"  the text to find occurs {count} time(s)")
if count == 1:
    open(path, 'w').write(text.replace(find, replace))
PY
  git -C "$CHECKOUT" diff --stat -- "$FILE" | tail -1 | sed 's/^/  git diff --stat:/'
  bash "$HERE/00316-2026-12-25-concurrency-e2e.sh" "$CHECKOUT" "$scene" --concurrency 1 2>/dev/null \
    | grep -E 'loop.ts|exited with status|^    \| |turns: |order of' | grep -v 'nothing in Ready' | sed 's/^/  /'
  git -C "$CHECKOUT" checkout -q -- "$FILE"
  echo
}
echo "unedited, for comparison:"; for scene in work driverless sizing stranded; do
  bash "$HERE/00316-2026-12-25-concurrency-e2e.sh" "$CHECKOUT" "$scene" --concurrency 1 2>/dev/null \
    | grep -E 'turns: ' | { if [ "$scene" = stranded ]; then tail -n 2 | sed 's/^/  stranded, second run:/'; else sed "s/^/  $scene:/"; fi; }
done
echo
row c work 'the work on Ready issues is sized by the config, not the flag' \
  $'    first,\n    CONCURRENCY,\n' $'    first,\n    CONFIG.concurrency,\n'
row b driverless 'the resume of pull requests with no driver is sized by the config, not the flag' \
  'await pool(resumable, CONCURRENCY, resumePull,' 'await pool(resumable, CONFIG.concurrency, resumePull,'
row a stranded 'the resume of stranded lanes is sized by the config, not the flag' \
  'await resumeStranded(ctx, stranded, CONCURRENCY, MAX_POINTS);' 'await resumeStranded(ctx, stranded, CONFIG.concurrency, MAX_POINTS);'
row g sizing 'the appraisers follow the flag too' \
  $'      toAppraise,\n      CONFIG.appraiserConcurrency,\n' $'      toAppraise,\n      CONCURRENCY,\n'
row d work 'the "N at a time" line reports the config, not the flag' \
  'Math.min(CONCURRENCY, first.length)} at a time' 'Math.min(CONFIG.concurrency, first.length)} at a time'
echo "\$ git status --porcelain   # in the scratch checkout"
status=$(git -C "$CHECKOUT" status --porcelain); echo "$status"
echo "[$([ -z "$status" ] && echo 'empty: the file is restored' || echo 'NOT EMPTY')]"
