#!/usr/bin/env bash
# After each still of a walked bundle was opened and read by eye (not by a program), records the
# result in the manifest as screenshots.md says (verified true, the gap sentence removed) and
# runs the check of flow-manifest.md again, cut from the file at the checkout's HEAD.
#
#   00294-2026-12-21-after-the-look.sh <checkout> <bundle dir> <seen in still 1> <seen in still 2>
set -u
CHECKOUT=$1; BUNDLE=$(readlink -f "$2"); SEEN1=$3; SEEN2=$4
SCRATCH=${SCRATCH:-/tmp/proof-232}; PORT=0
. "$(dirname "$(readlink -f "$0")")/00294-2026-12-21-lib.sh"
{
echo "== after the look; head $(git -C "$CHECKOUT" rev-parse HEAD); $(date -u +%Y-%m-%dT%H:%M:%SZ); API $(jq .device.sdk "$BUNDLE/manifest.json")"
echo "== manifest before: sha256 $(sha256sum "$BUNDLE/manifest.json" | cut -c1-64)"
for i in 0 1; do
  echo "step $((i+1)): expected '$(jq -r ".steps[$i].expected" "$BUNDLE/manifest.json")'"
  echo "        file $(jq -r ".steps[$i].artifact" "$BUNDLE/manifest.json") sha256 $(sha256sum "$BUNDLE/$(jq -r ".steps[$i].artifact" "$BUNDLE/manifest.json")" | cut -c1-64)"
done
echo "read by eye from still 1: $SEEN1"
echo "read by eye from still 2: $SEEN2"
jq '.steps |= map(.verified = true | del(.gap))' "$BUNDLE/manifest.json" > "$BUNDLE/manifest.new" && mv "$BUNDLE/manifest.new" "$BUNDLE/manifest.json"
echo "== manifest after: sha256 $(sha256sum "$BUNDLE/manifest.json" | cut -c1-64)"
cat "$BUNDLE/manifest.json"
echo "== the check, as written, from the bundle's parent directory:"
cd "$(dirname "$BUNDLE")" || exit 2
block "$REF/flow-manifest.md" '^## Check the bundle against its manifest' | sed "s/^cd sign-in$/cd $(basename "$BUNDLE")/" > check-after.sh
( . ./check-after.sh ) 2>&1 | sed 's/^/    > /'
echo "[end of output]"
} 2>&1 | redact
