#!/usr/bin/env bash
# When does the system raise "<App name> keeps stopping"? Three crashes of one app on a newly
# made emulator: the second <spacing> seconds after the first, the third about 20 seconds after
# the second. adb only, except one Maestro flow that clears the dialog by its text.
# Usage: crash-dialog-probe.sh <checkout> <commit> <scratch> <port> <release apk> <spacing seconds> [source]
export LANE=$1 HEAD=$2 SCR=$3 PORT=$4; REL=$5 S=$6 SRC=$7
export LIB="$(dirname "$(readlink -f "$0")")/00295-2026-12-21-lib.sh"; . "$LIB"
W=$SCR/work/dialog-$PORT; mkdir -p "$W"; cd "$W" || exit 2
header "The crash dialog: second crash $S s after the first, third about 20 s after the second"
booted || { echo "emulator never booted"; exit 3; }
PKG=$SAMPLE
sleep 20
r '"$ADB" install -r "$REL" 2>&1 | tail -n 1'
state() {
  echo "   crashes of the package in the crash buffer, by time: $("$ADB" logcat -b crash -d | grep "FATAL EXCEPTION" | cut -c7-18 | tr '\n' ' ')"
  echo "   'Showing crash dialog' lines so far: $("$ADB" logcat -d | grep -c "Showing crash dialog")"
  echo "   dialog nodes: $(nodes | grep -E "aerr_|keeps stopping" | sed -E 's/^[^|]*\| //; s/ \[[0-9,\]\[]*$//' | tr '\n' ';')"
  echo "   pidof: [$("$ADB" shell pidof -s "$PKG")]"; echo "   $(top | head -n 1)"
}
crash() { launch "$PKG"; waitid ready 20 > /dev/null; "$ADB" shell am crash "$PKG"; sleep 3; }

say "crash 1"; crash; t1=$SECONDS; state
sleep $(( S - (SECONDS - t1) ))
say "crash 2, $S s later (waitid may find the app's first screen or not, the crash is sent either way)"; crash; state
if nodes | grep -q aerr_close; then
  say "with the dialog up: launch the app again, then the foreground read and the first nodes of the dump"
  launch "$PKG"; sleep 3; top | head -n 1; nodes | cut -c1-150 | head -n 6
  say "clear it by its text, as 'The system's dialogs' says"
  printf 'appId: %s\n---\n- tapOn: "Close app"\n' "$PKG" > close.yaml; sed 's/^/  | /' close.yaml
  r '"$MAESTRO" --device $SERIAL test close.yaml --debug-output ./dbg-close --flatten-debug-output | grep -E "COMPLETED|FAILED|not found"'
  r 'nodes | grep -c aerr_'
fi
sleep 14
say "crash 3, about 20 s after crash 2"; crash; state
if [ "$SRC" = source ]; then
  say "the platform source for the interval (android-14.0.0_r1)"
  for f in ActivityManagerConstants.java AppErrors.java; do
    curl -s --max-time 40 "https://android.googlesource.com/platform/frameworks/base/+/refs/tags/android-14.0.0_r1/services/core/java/com/android/server/am/$f?format=TEXT" | base64 -d > "$f" 2>/dev/null
    echo "$f: $(wc -l < "$f") lines"
  done
  r 'grep -nE "MIN_CRASH_INTERVAL" ActivityManagerConstants.java | cut -c1-160'
  r 'grep -nE "MIN_CRASH_INTERVAL|data.repeating|shouldThottle|Showing crash dialog|SHOW_FIRST_CRASH_DIALOG" AppErrors.java | cut -c1-180'
fi
