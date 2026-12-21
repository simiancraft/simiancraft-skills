#!/usr/bin/env bash
# What the run's own error gate (page errors and console errors) sees when the draw leaves a GL
# error. In a copy of the committed skills/playwright-harness tree it adds one draw call with a
# mode that is no mode (gl.drawArrays(0x9999, 0, 4)) after the real one, then runs webgl-default
# twice through the copy's runner: as the case is, and with the page's own report switched off,
# so that only the run's error gate and the screenshot reads are left. Everything the run prints
# is shown. usage (from the root of a checkout): gl-error-and-the-error-gate.sh <install node_modules>
set -u
INSTALL=$1; S=skills/playwright-harness/smoke
run() { # label, 1 to switch the page report off
  local copy; copy=$(mktemp -d)
  git archive HEAD skills/playwright-harness | tar -x -C "$copy"
  sed -i 's|^    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);$|&\n    gl.drawArrays(0x9999, 0, 4);|' "$copy/$S/webgl.mjs"
  [ "$2" = 1 ] && sed -i 's|^  const problems = drawProblems(drawn);$|  const problems = [];|' "$copy/$S/webgl.mjs"
  echo; echo "== $1 =="
  ( cd "$copy" && { grep -n 'drawArrays' $S/webgl.mjs; grep -n -B1 'if (problems.length > 0) throw' $S/webgl.mjs | head -1; } | sed 's/^/   edited copy, line /' )
  ( cd "$copy" && TMPDIR=$copy node $S/run.mjs "$INSTALL" $S/webgl-default.case.mjs 2>&1 | sed -e "s#$copy#<copy>#g" -e "s#$INSTALL#<install>/node_modules#g"; echo "[exit ${PIPESTATUS[0]}]" )
}
echo "head: $(git rev-parse HEAD); node $(node --version)"
run 'one extra draw call that leaves INVALID_ENUM; the case as it is' 0
run 'the same extra draw call; the page report switched off' 1
