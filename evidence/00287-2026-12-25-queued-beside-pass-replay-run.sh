#!/usr/bin/env bash
# queued-beside-pass-replay-run.sh <checkout> <data.jsonl>...: runs queued-beside-pass-replay.ts (beside this
# script) from the checkout over the data files named. The data files are on the evidence branch as
# 00287-2026-12-20-rerun-in-the-wild-data.jsonl and 00287-2026-12-20-rerun-in-the-wild-data-02.jsonl.
set -u
[ $# -ge 2 ] || { echo "usage: queued-beside-pass-replay-run.sh <checkout> <data.jsonl>..." >&2; exit 2; }
CHECKOUT=$(cd "$1" && pwd -P); shift
HERE=$(cd "$(dirname "$0")" && pwd -P)
TS=$HERE/00287-2026-12-25-queued-beside-pass-replay.ts
[ -f "$TS" ] || TS=$HERE/queued-beside-pass-replay.ts
DATA=(); for f in "$@"; do DATA+=("$(cd "$(dirname "$f")" && pwd -P)/$(basename "$f")"); done
{
echo "queued-beside-pass-replay: stored real rollups through the checkout's awaitGreenChecks, offline"
echo "checkout commit: $(git -C "$CHECKOUT" rev-parse HEAD)"
echo "modified or untracked files under skills/ in the checkout: $(git -C "$CHECKOUT" status --porcelain -- skills | wc -l)"
echo "bun $(bun --version)"
for f in "${DATA[@]}"; do echo "data: $(basename "$f")  sha256 $(sha256sum "$f" | cut -d' ' -f1)  $(wc -l < "$f") lines"; done
echo
(cd "$CHECKOUT" && NO_COLOR=1 bun run "$TS" "${DATA[@]}" 2>&1); echo "exit code: $?"
} 2>&1 | sed -e "s#$CHECKOUT#<checkout>#g"
