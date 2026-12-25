#!/usr/bin/env bash
# The two capture cases, which this change edits only by moving the ball read into orbit.mjs and
# by giving captureFrames and paletteGif optional arguments, run from a copy of the base and a copy
# of the head (git archive; the checkout is only read). Prints each run with scratch names, times,
# and the recording's name and size replaced, the SHA-256 of the GIFs each wrote, and the diff.
#
# usage (from the root of a checkout): capture-cases-before-and-after.sh <base> <head> <install>/node_modules
set -u
base=$1; head=$2; install=$3
work=$(mktemp -d /tmp/before-after-241-XXXXXX)
S=skills/playwright-gif-capture/smoke
echo "base $(git rev-parse "$base"); head $(git rev-parse "$head"); node $(node --version)"
echo "files of the capture piece this change edits:"
git diff --numstat "$base" "$head" -- $S/baseline.mjs $S/frames.mjs $S/frame-by-frame.case.mjs $S/record-video.case.mjs $S/fixtures | sed 's/^/  /'
echo "  (record-video.case.mjs and fixtures: $(git diff --name-only "$base" "$head" -- $S/record-video.case.mjs $S/fixtures | wc -l) files changed)"
for side in base head; do
  commit=$([ $side = base ] && echo "$base" || echo "$head")
  mkdir -p "$work/$side"
  git archive "$commit" skills/playwright-harness skills/playwright-gif-capture | tar -x -C "$work/$side"
  ( cd "$work/$side" && TMPDIR="$work/$side" node skills/playwright-harness/smoke/run.mjs "$install" $S/frame-by-frame.case.mjs $S/record-video.case.mjs ) > "$work/$side.raw" 2>&1
  echo "exit $?" >> "$work/$side.raw"
  sed -E "s#$work/$side/##g; s#$(dirname "$install")#<install>#g; s#pw-smoke-[A-Za-z0-9]{6}#<scratch>#g; s#\([0-9]+ ms\)#(N ms)#; s#page@[0-9a-f]+\.webm#page@<id>.webm#g; s#, [0-9]+ bytes after#, N bytes after#" "$work/$side.raw" > "$work/$side.txt"
  echo; echo "== $side ($commit)"; cat "$work/$side.txt"
  echo "-- SHA-256 of the GIFs this run wrote"
  ( cd "$work/$side"/pw-smoke-*/playwright-gif-capture/smoke && sha256sum frame-by-frame/baseline/baseline.gif frame-by-frame/again/baseline.gif | sed 's/^/  /' )
  ( cd "$work/$side"/pw-smoke-*/playwright-gif-capture/smoke && for f in frame-by-frame/baseline/frames/*.png; do sha256sum < "$f"; done | sha256sum | sed 's/-$/the 32 captured frames, digest of digests/; s/^/  /' )
done
echo; echo "== diff of the two runs (base against head)"
diff "$work/base.txt" "$work/head.txt"; echo "diff exit $?; $(diff "$work/base.txt" "$work/head.txt" | grep -c '^[<>]') differing lines"
