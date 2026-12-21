#!/usr/bin/env bash
# Landing activities per launch kind, with no dev server running:
# launch-kinds.md ("After the launch: read the landing state", "Settling the app's own activity").
# For each sample: install, the device's DEBUGGABLE read, dispatch the launcher intent as the
# harness apk.md does, then read ResumedActivity at once and at intervals.
# usage: PORT=<port> landing.sh [trials]
. "$(dirname "$(readlink -f "$0")")/00293-2026-12-21-lib.sh"
TRIALS=${1:-5}
OUT=$SCRATCH/walk
API=$("$ADB" shell getprop ro.build.version.sdk | tr -d '\r')
F="$OUT/00293-2026-12-21-landing-api$API.txt"
{
header "Landing activities with no dev server: launch-kinds.md on an API $API image"
echo "# No Metro is serving on any port the samples ask for during this script."

timed_reads() {   # timed_reads <package> <seconds>: one line per read, with ms since the launcher intent
  local pkg=$1 secs=$2 t0 i
  t0=$(now)
  for i in $(seq 1 $((secs*2))); do
    printf '   +%5d ms  %s\n' "$(( $(now) - t0 ))" "$(top)"
    sleep 0.4
  done
}

fresh() {  # fresh <apk> <package>
  "$ADB" uninstall "$2" >/dev/null 2>&1
  r "\"\$ADB\" install -r -g $1"
}

say "Standalone: plain-release.apk (com.example.sampleplain)"
PKG=com.example.sampleplain
fresh "$SAMPLES/apks/plain-release.apk" $PKG
r '"$ADB" shell dumpsys package "$PKG" | grep -m1 '"'"'flags=\['"'"
r '"$ADB" shell monkey -p "$PKG" -c android.intent.category.LAUNCHER 1 2>&1 | tail -1'
timed_reads $PKG 4
r 'resumed'
texts
shot "landing-api$API-standalone"
say "Menu key on the standalone build (a release build has no developer menu)"
r '"$ADB" shell input keyevent 82'
sleep 1.5
texts
r 'top'

say "Debug build without expo-dev-client: plain-debug-8081.apk (same package), no Metro"
"$ADB" logcat -c
fresh "$SAMPLES/apks/plain-debug-8081.apk" $PKG
r '"$ADB" shell dumpsys package "$PKG" | grep -m1 '"'"'flags=\['"'"
r '"$ADB" shell monkey -p "$PKG" -c android.intent.category.LAUNCHER 1 2>&1 | tail -1'
timed_reads $PKG 6
sleep 6
r 'resumed'
texts
shot "landing-api$API-debug-no-metro"
r '"$ADB" logcat -d | grep -E "Unable to load script|packager does not seem to be running" | cut -c1-260 | head -4'

say "The same project built with -PreactNativeDevServerPort=46231: plain-debug-46231.apk, no Metro (which address does it ask?)"
"$ADB" logcat -c
fresh "$SAMPLES/apks/plain-debug-46231.apk" $PKG
r '"$ADB" shell monkey -p "$PKG" -c android.intent.category.LAUNCHER 1 2>&1 | tail -1'
sleep 12
r 'top'
r '"$ADB" logcat -d | grep -E "Unable to load script|packager does not seem to be running|Failed to connect" | cut -c1-260 | head -4'
"$ADB" uninstall $PKG >/dev/null 2>&1

say "Development build: dev-debug.apk (com.example.sampledev), first launch after install, $TRIALS trials"
PKG=com.example.sampledev
for t in $(seq 1 "$TRIALS"); do
  "$ADB" uninstall $PKG >/dev/null 2>&1
  "$ADB" install -r -g "$SAMPLES/apks/dev-debug.apk" >/dev/null 2>&1 || echo "install failed"
  echo; echo "trial $t: uninstall, install -r -g, launcher intent, then reads"
  "$ADB" shell monkey -p "$PKG" -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1
  timed_reads $PKG 9 | awk '{k=$4} k!=last{print; last=k; n++} END{print "   (" NR " reads, " n " distinct runs of one component)"}'
done
r '"$ADB" shell dumpsys package "$PKG" | grep -m1 '"'"'flags=\['"'"
r 'resumed'
texts
shot "landing-api$API-dev-launcher"

say "With no APK file at hand: pull the installed one and run the three reads on it"
W=$(mktemp -d); cd "$W" || exit 2
r '"$ADB" pull "$("$ADB" shell pm path "$PKG" | head -1 | cut -d: -f2 | tr -d '"'"'\r'"'"')" installed.apk 2>&1 | sed -E "s/[0-9.]+ MB\/s \([0-9]+ bytes in [0-9.]+s\)/<rate>/"'
r 'sha256sum installed.apk "$SAMPLES/apks/dev-debug.apk" | cut -c1-64'
r '"$AAPT2" dump badging installed.apk | grep -c '"'"'^application-debuggable'"'"'; unzip -l installed.apk | grep -c '"'"'assets/index.android.bundle'"'"'; "$AAPT2" dump xmltree --file AndroidManifest.xml installed.apk | grep -c '"'"'expo.modules.devlauncher.launcher.DevLauncherActivity'"'"

say "A second launch of the development build with no Metro (force-stop, launcher intent)"
"$ADB" shell am force-stop $PKG
"$ADB" shell monkey -p "$PKG" -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1
timed_reads $PKG 6 | awk '{k=$4} k!=last{print; last=k}'
} 2>&1 | redact > "$F"
echo "wrote $F"
