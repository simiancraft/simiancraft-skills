#!/usr/bin/env bash
# Runs scenes of 00317-2026-12-26-opening-e2e-v4.sh at several checkouts, all at the same time, and
# writes one transcript per checkout.
#
#   00317-2026-12-26-opening-e2e-capture-v4.sh <output directory> <name> <checkout> [<name> <checkout>...]
#
# SCENES names the scenes (default: the eleven without a board); PREFIX the transcripts' file name
# (default opening-e2e-v4). The fourth version differs from the third only in the scene script it runs.
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
OUT=$1; shift; mkdir -p "$OUT/parts"
SCENES=${SCENES:-sizing carve limit limit-ready shared idle empty stop refused stale-claim held-meanwhile}
PREFIX=${PREFIX:-opening-e2e-v4}
sides=(); declare -A at
while [ $# -ge 2 ]; do sides+=("$1"); at[$1]=$(cd "$2" && pwd); shift 2; done
for side in "${sides[@]}"; do
  for scene in $SCENES; do
    bash "$HERE/00317-2026-12-26-opening-e2e-v4.sh" "${at[$side]}" "$scene" > "$OUT/parts/$side-$scene.txt" 2> "$OUT/parts/$side-$scene.err" &
  done
done
wait
for side in "${sides[@]}"; do
  sha=$(git -C "${at[$side]}" rev-parse HEAD)
  {
    echo "# 00317-2026-12-26-opening-e2e-v4.sh at $sha; scenes: $SCENES"
    echo "# captured $(date -u +%Y-%m-%dT%H:%M:%SZ); bun $(bun --version); $(git --version); every scene of every checkout (${sides[*]}) ran at the same time on one machine"
    echo "# git status --porcelain in the checkout prints $(git -C "${at[$side]}" status --porcelain | wc -l) line(s)"
    echo "# <W> is the scene's temporary directory and <skills> the checkout's skills directory; times are seconds since the driver was started and vary from run to run"
    for scene in $SCENES; do echo; echo "================ $scene"; cat "$OUT/parts/$side-$scene.txt"; done
  } > "$OUT/$PREFIX-at-$side-$(echo "$sha" | cut -c1-7).txt"
done
