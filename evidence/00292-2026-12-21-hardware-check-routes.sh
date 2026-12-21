#!/usr/bin/env bash
# The hardware check under five ways of starting the same run on one GPU host. Each route changes
# only the environment the run is started in; the shipped cases and their launch arguments are
# untouched. Per route it runs webgl-angle (the documented ANGLE arguments) <runs> times, then
# webgl-default and the must-fail case once each, and prints each case's verdict line, what it
# threw (first 330 characters), the renderer string, and the discriminator line.
# Start it from the root of a checkout. usage: hardware-check-routes.sh <install node_modules> [runs]
set -u
INSTALL=$1; N=${2:-3}
S=skills/playwright-harness/smoke
MESA=/usr/share/glvnd/egl_vendor.d/50_mesa.json
echo "head: $(git rev-parse HEAD); node $(node --version); $(uname -sm)"
echo "GPU: $(nvidia-smi --query-gpu=name,driver_version --format=csv,noheader 2>/dev/null || echo 'nvidia-smi not found')"
echo "as started: DISPLAY=${DISPLAY:-(unset)} WAYLAND_DISPLAY=${WAYLAND_DISPLAY:-(unset)} XDG_SESSION_TYPE=${XDG_SESSION_TYPE:-(unset)}"
echo "X server on DISPLAY: $(ps -eo comm= | grep -m1 -E '^(Xwayland|Xorg)$' || echo 'none found')"
echo "Mesa EGL vendor file: $( [ -f $MESA ] && echo "$MESA present" || echo "$MESA absent" )"
show() { grep -E '^(ok  |FAIL)|^ {6}(threw:|UNMASKED_RENDERER_WEBGL:|discriminator:)|^[0-9]+ cases?:' | cut -c1-340 | sed -e 's/ (playwright .*//'; }
one() { # case path, then the command prefix
  local file=$1; shift
  local start=$(date +%s.%N)
  timeout -s KILL 90 "$@" node $S/run.mjs "$INSTALL" "$file" 2>&1 | show
  echo "      [exit ${PIPESTATUS[0]}] in $(awk -v a="$start" -v b="$(date +%s.%N)" 'BEGIN {printf "%.1f", b - a}') s"
}
route() { # label, runs of webgl-angle, then the command prefix
  local label=$1 runs=$2; shift 2
  echo; echo "== route: $label =="
  for n in $(seq 1 "$runs"); do echo "-- webgl-angle, run $n"; one $S/webgl-angle.case.mjs "$@"; done
  echo "-- webgl-default"; one $S/webgl-default.case.mjs "$@"
  echo "-- broken/webgl-software-as-hardware"; one $S/broken/webgl-software-as-hardware.case.mjs "$@"
}
route 'as started (control)' "$N" env
route 'DISPLAY and WAYLAND_DISPLAY both removed   (env -u DISPLAY -u WAYLAND_DISPLAY)' "$N" env -u DISPLAY -u WAYLAND_DISPLAY
route 'DISPLAY removed, the Wayland display kept   (env -u DISPLAY)' "$N" env -u DISPLAY
route "EGL pointed at Mesa, not the GPU vendor's library   (env __EGL_VENDOR_LIBRARY_FILENAMES=$MESA)" "$N" env __EGL_VENDOR_LIBRARY_FILENAMES=$MESA
route 'WAYLAND_DISPLAY removed, the X display kept   (env -u WAYLAND_DISPLAY)' 2 env -u WAYLAND_DISPLAY
echo
echo "browser processes of this script still alive: $(ps -eo ppid=,comm= | awk -v me=$$ '$1 == me && $2 ~ /chrome/' | wc -l)"
