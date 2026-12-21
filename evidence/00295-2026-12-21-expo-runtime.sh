#!/usr/bin/env bash
# Runtime layer, Expo / React Native: a debug build with and without Metro, and a blocked
# JavaScript thread on the release build. Blocks are cut from the files at the commit.
# Usage: expo-runtime.sh <checkout> <commit> <scratch> <port> <release apk> <debug apk> <sample project dir> <metro port>
export LANE=$1 HEAD=$2 SCR=$3 PORT=$4; REL=$5 DBG=$6 PROJ=$7 MPORT=$8
export LIB="$(dirname "$(readlink -f "$0")")/00295-2026-12-21-lib.sh"; . "$LIB"
W=$SCR/work/expo-$PORT; mkdir -p "$W"; cd "$W" || exit 2
header "Runtime failures, Expo / React Native: the bundle that did not load, an uncaught JavaScript error on a debug build, a blocked JavaScript thread"
echo "# The debug build asks Metro at 10.0.2.2:$MPORT. Metro is Expo CLI in CI mode, started from a copy of the sample project."
echo "# Each case is one bash file built as in the app-native transcript: scope block, read-the-window block, four reads, extras."
booted || { echo "emulator never booted"; exit 3; }
export PKG=$SAMPLE
F=$T/references/logging.md; R=$T/references/runtime-failures.md
blk $F "## Scope logcat to the reproduction" 1 | sed "s/com.example.app/$PKG/" > scope.sh
blk $F "## Read the window" 1 > readwin.sh
blk $R "## Classify with four reads" 1 > four.sh
blk $R "### The bundle did not load" 1 > bundle.sh

runcase() {
  local n=$1
  { sed "s|^# \.\.\. reproduce.*|bash repro-$n.sh      # the reproduction, shown above|" scope.sh; echo
    cat readwin.sh; echo; cat four.sh
    if [ -f "extra-$n.sh" ]; then echo; echo '# ---- extra reads, not from the references'; echo '. "$LIB"'; cat "extra-$n.sh"; fi
  } > "case-$n.sh"
  say "case $n: the reproduction"; sed 's/^/  > /' "repro-$n.sh"
  say "case $n: the reads"
  runblk "case-$n.sh" | cut -c1-220
  cp window.log "window-$n.log"; cp crash.log "crash-$n.log"
}
metro_up() { # metro_up <log name>
  if ss -ltn | grep -q ":$MPORT "; then echo "port $MPORT is already taken; stopping"; exit 5; fi
  ( cd "$PROJ" && CI=1 setsid nohup bunx expo start --port "$MPORT" > "$W/metro-$1.log" 2>&1 < /dev/null & )
  local i; for i in $(seq 1 90); do curl -s --max-time 2 "http://127.0.0.1:$MPORT/status" | grep -q running && { echo "Metro answers on $MPORT after $i s"; return 0; }; sleep 1; done
  echo "Metro never answered"; return 1
}
metro_down() {
  local pid; pid=$(ss -ltnp 2>/dev/null | grep ":$MPORT " | grep -oE 'pid=[0-9]+' | head -n 1 | cut -d= -f2)
  [ -n "$pid" ] && kill "$pid"; sleep 2; ss -ltn | grep -c ":$MPORT " | sed 's/^/listeners left on the Metro port: /'
}
alive='echo "pidof after: [$("$ADB" shell pidof -s "$PKG")] exit $?; pid before: [$PID]"; top
echo "FATAL EXCEPTION lines in the window: $(grep -c "FATAL EXCEPTION" window.log); crash.log bytes: $(wc -c < crash.log)"
echo "lines matching the harness gate pattern: $(grep -cE "FATAL EXCEPTION|ANR in|refcount < 1|UnsatisfiedLink" window.log)"'

say "debug build installed, Metro not running"
r '"$ADB" install -r "$DBG" 2>&1 | tail -n 1'
r 'ss -ltn | grep -c ":$MPORT "'

# ---- 1 Metro out of reach
"$ADB" shell am force-stop "$PKG"
cat > repro-no-metro.sh <<'EOF'
. "$LIB"; launch "$PKG"; sleep 9      # the window includes the launch
EOF
cat > extra-no-metro.sh <<EOF
$alive
echo "the read of 'The bundle did not load':"
$(cat bundle.sh)
echo "nodes on screen:"; nodes | cut -c1-200 | head -n 12
EOF
runcase no-metro

# ---- Metro up
say "Metro started"
metro_up a || exit 6
"$ADB" shell am force-stop "$PKG"; launch "$PKG"; waitid ready 90 && echo "the app's first screen is drawn"
r 'grep -E "Android Bundled" "$W/metro-a.log" | tail -n 2'

# ---- 2 an uncaught JavaScript error on the debug build
cat > repro-js-debug.sh <<'EOF'
. "$LIB"; tapid throw-js; sleep 5
EOF
cat > extra-js-debug.sh <<EOF
$alive
echo "nodes on screen:"; nodes | cut -c1-260 | head -n 20
echo "Metro log:"; grep -n "ERROR" "$W/metro-a.log" | cut -c1-200
EOF
runcase js-debug

# ---- 3 console.error and console.log on the debug build
"$ADB" shell am force-stop "$PKG"; launch "$PKG"; waitid ready 60
cat > repro-console-debug.sh <<'EOF'
. "$LIB"; tapid console-error; sleep 3
EOF
cat > extra-console-debug.sh <<EOF
echo "pidof after: [\$("\$ADB" shell pidof -s "\$PKG")] exit \$?; crash.log bytes: \$(wc -c < crash.log)"
echo "Metro log:"; grep -nE "ERROR|LOG|WARN" "$W/metro-a.log" | cut -c1-200 | tail -n 6
EOF
runcase console-debug
metro_down

# ---- 4 Metro answers and the bundle does not build
say "one line appended to App.js, Metro started again"
cp "$PROJ/App.js" "$W/App.js.keep"; echo 'const broken = ;' >> "$PROJ/App.js"
metro_up b || { cp "$W/App.js.keep" "$PROJ/App.js"; exit 6; }
"$ADB" shell am force-stop "$PKG"
cat > repro-bad-bundle.sh <<'EOF'
. "$LIB"; launch "$PKG"; sleep 14
EOF
cat > extra-bad-bundle.sh <<EOF
$alive
echo "the read of 'The bundle did not load':"
$(cat bundle.sh) | cut -c1-260
echo "nodes on screen:"; nodes | cut -c1-260 | head -n 8
echo "Metro log:"; grep -nE "Bundling failed|SyntaxError" "$W/metro-b.log" | cut -c1-200 | head -n 4
EOF
runcase bad-bundle
metro_down
cp "$W/App.js.keep" "$PROJ/App.js"; r 'cmp "$PROJ/App.js" "$W/App.js.keep" && echo "App.js is back to its bytes"'

# ---- 5 a blocked JavaScript thread, release build
say "release build installed"
r '"$ADB" install -r "$REL" 2>&1 | tail -n 1'
"$ADB" shell am force-stop "$PKG"; launch "$PKG"; waitid ready 30
cat > repro-blocked.sh <<'EOF'
. "$LIB"
xy() { nodes | python3 -I -c '
import sys, re
for l in sys.stdin:
    if ("id=%r" % sys.argv[1]) in l:
        b = list(map(int, re.findall(r"\d+", l.rsplit(" ", 1)[1]))); print((b[0] + b[2]) // 2, (b[1] + b[3]) // 2); break' "$1"; }
B="$(xy block-js)"; C="$(xy console-error)"
stamp() { "$ADB" shell "date '+%m-%d %H:%M:%S.%N'" | cut -c1-18; }
echo "tap on block-js at $(stamp)"; "$ADB" shell input tap $B
for s in 5 5 5; do sleep $s; echo "tap on console-error at $(stamp)"; "$ADB" shell input tap $C; done
echo "nodes in the dump while the handler spins: $(nodes | wc -l); pidof: [$("$ADB" shell pidof -s "$PKG")]"
"$ADB" logcat -d -t "$T0" | grep -c ReactNativeJS | sed 's/^/ReactNativeJS lines so far, about 17 s in: /'
sleep 22
EOF
cat > extra-blocked.sh <<EOF
$alive
echo "ANR lines in the window: \$(grep -c "ANR in" window.log)"
EOF
runcase_blocked() {
  { sed "s|^# \.\.\. reproduce.*|export T0; bash repro-blocked.sh      # the reproduction, shown above (T0 is exported for it)|" scope.sh; echo
    cat readwin.sh; echo; cat four.sh; echo; echo '# ---- extra reads, not from the references'; echo '. "$LIB"'; cat extra-blocked.sh; } > case-blocked.sh
  say "case blocked: the reproduction"; sed 's/^/  > /' repro-blocked.sh
  say "case blocked: the reads"; runblk case-blocked.sh | cut -c1-220
}
runcase_blocked
say "void Maestro starts in this script"; grep -c "void start" "$SCR/work/maestro-$PORT.log" 2>/dev/null || echo 0
