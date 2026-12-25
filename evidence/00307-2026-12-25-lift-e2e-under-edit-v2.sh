#!/usr/bin/env bash
# Applies one edit to a scratch checkout of the head, runs one scene of
# 00307-2026-12-25-lift-e2e-v2.sh there, and restores the file: what the scene shows when the driver
# is wrong in that one way.
#   00307-2026-12-25-lift-e2e-under-edit-v2.sh <scratch checkout at the head>
set -u
HERE=$(cd "$(dirname "$0")" && pwd); C=$(cd "$1" && pwd); D=skills/burn-down-github-issues
[ -z "$(git -C "$C" status --porcelain)" ] || { echo "the scratch checkout is not clean"; exit 1; }
echo "# One edit to the driver at $(git -C "$C" rev-parse HEAD), then one scene; captured $(date -u +%Y-%m-%dT%H:%M:%SZ)"
edit() { # edit <id> <scene> <file> <description> <find> <replace>
  local id=$1 scene=$2 file=$3 what=$4
  echo; echo "==================== edit $id, scene $scene ===================="
  echo "edit: $file: $what"
  FIND=$5 REPLACE=$6 python3 - "$C/$D/$file" <<'PY' || { echo "  (the edit did not apply)"; return; }
import os, sys
p = sys.argv[1]; s = open(p).read(); f = os.environ['FIND']
if s.count(f) != 1: sys.exit(1)
open(p, 'w').write(s.replace(f, os.environ['REPLACE']))
PY
  git -C "$C" diff --stat | tail -1
  "$HERE/00307-2026-12-25-lift-e2e-v2.sh" "$C" "$scene" 2>&1 | sed -n '/^\$ gh issue edit 7 --remove-label/,$p'
  git -C "$C" checkout -q -- "$D/$file"
}
edit s L lib/admission.ts 'a refill whose limit is exactly spent goes on to read the tracker' \
  'if (room <= 0) return [];' 'if (room < 0) return [];'
edit n S loop.ts 'the dead letters standing at the start are not recorded' \
  '  ADMISSION.see(placement);
' ''
edit o S loop.ts 'a hand-off that carries a pull request is not sent to the resume' \
  '      if (pull) return resumePull({ issue, pull });
' ''
edit v A lib/admission.ts 'the first placement a refill reads is not watched for dead letters' \
  '      let placement = await read();' '      let placement = await deps.place();'
edit w A lib/admission.ts 'the placement read after a round of sizing is watched but not kept, so the refill judges by the one before the sizing' \
  '        placement = await read();
        if (sized.length === 0) break;' '        await read();
        if (sized.length === 0) break;'
echo; echo "scratch checkout after the pass: $(git -C "$C" status --porcelain | wc -l) changed path(s)"
