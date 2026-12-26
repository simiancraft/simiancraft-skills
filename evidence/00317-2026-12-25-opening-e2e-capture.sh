#!/usr/bin/env bash
# Runs every scene of 00317-2026-12-25-opening-e2e.sh at two checkouts, side by side, and writes one
# transcript per checkout.
#
#   00317-2026-12-25-opening-e2e-capture.sh <base checkout> <head checkout> <output directory>
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
BASE=$(cd "$1" && pwd); HEAD=$(cd "$2" && pwd); OUT=$3; mkdir -p "$OUT/parts"
SCENES=${SCENES:-sizing carve limit limit-ready shared idle empty stop refused}
for side in base head; do
  [ $side = base ] && C=$BASE || C=$HEAD
  for scene in $SCENES; do
    bash "$HERE/00317-2026-12-25-opening-e2e.sh" "$C" "$scene" > "$OUT/parts/$side-$scene.txt" 2> "$OUT/parts/$side-$scene.err" &
  done
done
wait
for side in base head; do
  [ $side = base ] && C=$BASE || C=$HEAD
  sha=$(git -C "$C" rev-parse HEAD)
  {
    echo "# 00317-2026-12-25-opening-e2e.sh, every scene, at $sha"
    echo "# captured $(date -u +%Y-%m-%dT%H:%M:%SZ); bun $(bun --version); $(git --version); all scenes of both checkouts ran at the same time on one machine"
    echo "# <W> is the scene's temporary directory and <skills> the checkout's skills directory; times are seconds since the driver was started and vary from run to run"
    for scene in $SCENES; do echo; echo "================ $scene"; cat "$OUT/parts/$side-$scene.txt"; done
  } > "$OUT/opening-e2e-at-$side-$(echo "$sha" | cut -c1-7).txt"
done
