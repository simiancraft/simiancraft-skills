#!/usr/bin/env bash
# An attempt to reach a software renderer whose name holds neither documented marker, in a real
# browser: the run is started with EGL pointed at Mesa and Mesa asked for its softpipe driver.
# The shipped webgl-angle case runs <runs> times, then the probe unmarked-software.case.mjs runs
# <runs> times in each of its two orders. Only the environment the run starts in changes.
# With a third argument, the canvas screenshot of the shipped case's first run is copied there as
# softpipe-webgl-angle-canvas.png and its colours are counted with Pillow.
# Start it from the root of a checkout. usage: softpipe-route.sh <install node_modules> [runs] [dir for the screenshot]
set -u
INSTALL=$1; N=${2:-5}; SHOTS=${3:-}
S=skills/playwright-harness/smoke
HERE=$(cd "$(dirname "$0")" && pwd -P)
PROBE=$HERE/unmarked-software.case.mjs; [ -f "$PROBE" ] || PROBE=$HERE/00292-2026-12-21-unmarked-software.case.mjs
MESA=/usr/share/glvnd/egl_vendor.d/50_mesa.json
echo "head: $(git rev-parse HEAD); node $(node --version); $(uname -sm)"
echo "GPU: $(nvidia-smi --query-gpu=name,driver_version --format=csv,noheader 2>/dev/null || echo 'nvidia-smi not found')"
echo "Mesa EGL vendor file: $( [ -f $MESA ] && echo "$MESA present" || echo "$MESA absent" ); Mesa: $(dpkg-query -W -f='${Version}' libegl-mesa0 2>/dev/null || echo unknown)"
echo "every run below is started with: env __EGL_VENDOR_LIBRARY_FILENAMES=$MESA GALLIUM_DRIVER=softpipe"
show() { grep -E '^(ok  |FAIL)|^ {6}|^[0-9]+ cases?:' | grep -Ev '^ {6}screenshot: ' | sed -e "s#$HERE/#<probes>/#g" -e 's/ (playwright .*//'; }
run() { timeout -s KILL 90 env __EGL_VENDOR_LIBRARY_FILENAMES=$MESA GALLIUM_DRIVER=softpipe "$@" 2>&1 | show; echo "      [exit ${PIPESTATUS[0]}]"; }
echo; echo "== the shipped webgl-angle case =="
for n in $(seq 1 "$N"); do
  echo "-- run $n"
  if [ "$n" = 1 ] && [ -n "$SHOTS" ]; then
    out=$(timeout -s KILL 90 env __EGL_VENDOR_LIBRARY_FILENAMES=$MESA GALLIUM_DRIVER=softpipe node $S/run.mjs "$INSTALL" $S/webgl-angle.case.mjs 2>&1); rc=$?
    printf '%s\n' "$out" | show; echo "      [exit $rc]"
    shot=$(printf '%s\n' "$out" | sed -n 's/^ *screenshot: //p' | head -1)
    if [ -n "$shot" ]; then
      cp "$shot" "$SHOTS/softpipe-webgl-angle-canvas.png"
      python3 -I -c "
import sys
from PIL import Image
im = Image.open(sys.argv[1]).convert('RGB'); px = list(im.getdata())
grey = sum(1 for r, g, b in px if r == g == b and (r, g, b) != (255, 255, 255))
print('      the screenshot that run read: %dx%d; exactly rgb(255, 255, 255): %d; other greys (r = g = b): %d; rgb(0, 0, 128): %d; rgb(0, 128, 0): %d; any other colour: %d' % (im.size[0], im.size[1], px.count((255, 255, 255)), grey, px.count((0, 0, 128)), px.count((0, 128, 0)), len(px) - px.count((255, 255, 255)) - grey - px.count((0, 0, 128)) - px.count((0, 128, 0))))
xs = [i % im.size[0] for i, p in enumerate(px) if p != (255, 255, 255)]; ys = [i // im.size[0] for i, p in enumerate(px) if p != (255, 255, 255)]
print('      box of the pixels that are not white (left, top, right, bottom): (%d, %d, %d, %d)' % (min(xs), min(ys), max(xs) + 1, max(ys) + 1) if xs else '      every pixel is white')
" "$SHOTS/softpipe-webgl-angle-canvas.png"
    fi
  else
    run node $S/run.mjs "$INSTALL" $S/webgl-angle.case.mjs
  fi
done
for order in draw-first renderer-first; do
  echo; echo "== the probe, ORDER=$order =="
  for n in $(seq 1 "$N"); do echo "-- run $n"; run env ORDER=$order node $S/run.mjs "$INSTALL" "$PROBE"; done
done
echo; echo "== the same shipped case with only EGL pointed at Mesa (no GALLIUM_DRIVER), for comparison =="
timeout -s KILL 90 env __EGL_VENDOR_LIBRARY_FILENAMES=$MESA node $S/run.mjs "$INSTALL" $S/webgl-angle.case.mjs 2>&1 | show; echo "      [exit ${PIPESTATUS[0]}]"
