#!/usr/bin/env bash
# Reproduce the README receipt GIF for issue 19, end to end, into $WORK (default: a fresh dir here).
# Usage: REPO=/path/to/simiancraft-skills-checkout [PORT=46019] [WORK=/tmp/pw-issue-19/rerun] ./make.sh
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="${REPO:?set REPO to a simiancraft-skills checkout}"
PORT="${PORT:-46019}"
WORK="${WORK:-$HERE/rerun}"
GIFSICLE="$HERE/node_modules/gifsicle/vendor/gifsicle"
mkdir -p "$WORK"

# 1. Camera feed, per playwright-camera-mask-testing (person mode): the still fixture as a looping y4m.
ffmpeg -y -loglevel error -loop 1 -i "$REPO/skills/playwright-camera-mask-testing/fixtures/person-web.png" \
  -t 2 -r 15 -pix_fmt yuv420p "$WORK/person-web.y4m"

# 2. Serve the scratch page (and the MediaPipe wasm and model beside it) on the issue's port.
python3 -m http.server "$PORT" --bind 127.0.0.1 -d "$HERE" >"$WORK/server.log" 2>&1 &
SERVER=$!
trap 'kill "$SERVER" 2>/dev/null || true; rm -f "$WORK/person-web.y4m"' EXIT
sleep 1

# 3. Drive and capture, per playwright-gif-capture method A (fixed clock, one screenshot per step).
TARGET_URL="http://127.0.0.1:$PORT/index.html" Y4M="$WORK/person-web.y4m" OUT="$WORK/frames" \
  node "$HERE/run.mjs" | tee "$WORK/run.log"

# 4. Encode at the capture rate. Flat synthetic content with a small photographic subject:
#    one full-stats palette, no dither (measured smallest and closest to the frames; see the hand-off).
ffmpeg -y -loglevel error -framerate 20 -i "$WORK/frames/f%04d.png" \
  -vf "split[a][b];[a]palettegen=max_colors=256:stats_mode=full[p];[b][p]paletteuse=dither=none" \
  -loop 0 "$WORK/receipt.raw.gif"

# 5. Shrink, per asset-optimization (animation; evidence, so lossless only), and keep only if smaller.
"$GIFSICLE" -O3 "$WORK/receipt.raw.gif" -o "$WORK/receipt.gif"
BEFORE=$(stat -c %s "$WORK/receipt.raw.gif")
AFTER=$(stat -c %s "$WORK/receipt.gif")
echo "before=$BEFORE after=$AFTER"
[ "$AFTER" -lt "$BEFORE" ] || { echo "shrink did not shrink; keep the original" >&2; exit 1; }
"$GIFSICLE" --info "$WORK/receipt.gif" | head -4
"$GIFSICLE" --info "$WORK/receipt.gif" | grep -o 'delay [0-9.]*s' | sort | uniq -c
sha256sum "$WORK/receipt.gif"
