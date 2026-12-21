#!/usr/bin/env bash
# Probe: does a development build open the developer menu when it is stopped and started again from the launcher?
# development-builds.md ("What a relaunch does") says it "loaded the last project again and opened the developer
# menu over it"; the relaunch walk saw the project load with no menu. This repeats the relaunch from several
# starting states, reading the hierarchy every second for 10 seconds after the bundle line.
# usage: PORT=<port> relaunch-probe.sh [trials]
. "$(dirname "$(readlink -f "$0")")/00293-2026-12-21-lib.sh"
OUT=$SCRATCH/walk
PKG=com.example.sampledev; MPORT=${MPORT:-46232}; LOG=$SCRATCH/metro-dev2.log
FIRST='Open up App.js to start working on your app!'
ENC="http%3A%2F%2F10.0.2.2%3A$MPORT"; BASE="exp+sample-dev://?__expo_url=$ENC"
ALL='&__expo_disable_fab=1&__expo_disable_auto_launch=1&__expo_disable_onboarding=1'
N=${1:-3}
state() {  # one line: what the hierarchy holds now
  local D; D=$("$ADB" exec-out uiautomator dump /dev/tty 2>/dev/null)
  printf 'onboarding=%s menu=%s tools=%s first-screen=%s' "$(printf '%s' "$D" | grep -c 'This is the developer menu')" "$(printf '%s' "$D" | grep -c 'content-desc="Close"')" "$(printf '%s' "$D" | grep -c 'content-desc="Tools"')" "$(printf '%s' "$D" | grep -c "$FIRST")"
}
link() { local b; b=$(bundled "$LOG"); "$ADB" shell "am start -W -a android.intent.action.VIEW -d '$1' $PKG" >/dev/null; for i in $(seq 1 60); do [ "$(bundled "$LOG")" -gt "$b" ] && break; sleep 0.25; done; sleep 4; }
watch10() {  # after a start: wait for the bundle line, then one state line per second, collapsed
  local b=$1 i last= s
  for i in $(seq 1 60); do [ "$(bundled "$LOG")" -gt "$b" ] && break; sleep 0.25; done
  printf '      bundle line arrived: %s; front=%s\n' "$([ "$(bundled "$LOG")" -gt "$b" ] && echo yes || echo NO)" "$(top)"
  for i in $(seq 1 10); do s=$(state); [ "$s" != "$last" ] && printf '      +%2d s  %s\n' "$i" "$s"; last=$s; sleep 1; done
}
relaunch() { local b; b=$(bundled "$LOG"); "$ADB" shell am force-stop $PKG; "$ADB" shell monkey -p $PKG -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1; watch10 "$b"; }
tapc() { "$MAESTRO" test "$SCRATCH/flows/continue.yaml" >/dev/null 2>&1; }
{
header "Probe: the developer menu after a relaunch from the launcher, by starting state, $N trials each (expo-dev-client 58.0.23)"
cd "$SAMPLES/dev" || exit 2
CI=1 bunx expo start --dev-client --port "$MPORT" > "$LOG" 2>&1 &
for i in $(seq 1 60); do curl -s "http://localhost:$MPORT/status" | grep -q packager-status:running && break; sleep 1; done
curl -si "http://localhost:$MPORT/status" | grep -i x-react-native-project-root
"$ADB" uninstall $PKG >/dev/null 2>&1; "$ADB" install -r -g "$SAMPLES/apks/dev-debug.apk" | tail -1
printf 'appId: %s\n---\n- tapOn: "Continue"\n' $PKG > "$SCRATCH/flows/continue.yaml"

say "S1: pm clear; the link with all three parameters; then force-stop and the launcher intent"
for t in $(seq 1 "$N"); do "$ADB" shell am force-stop $PKG; "$ADB" shell pm clear $PKG >/dev/null; link "$BASE$ALL"; printf '   S1.%s after the link: %s\n' "$t" "$(state)"; echo "   S1.$t relaunch:"; relaunch; done
say "S1b: the same state, a second relaunch in a row (no pm clear between)"
echo "   relaunch:"; relaunch
say "S2: pm clear; the link with NO parameters (onboarding and menu up, left as they are); then force-stop and the launcher intent"
for t in $(seq 1 "$N"); do "$ADB" shell am force-stop $PKG; "$ADB" shell pm clear $PKG >/dev/null; link "$BASE"; printf '   S2.%s after the link: %s\n' "$t" "$(state)"; echo "   S2.$t relaunch:"; relaunch; done
say "S3: pm clear; the link with NO parameters; tapOn Continue, Back; then force-stop and the launcher intent"
for t in $(seq 1 "$N"); do "$ADB" shell am force-stop $PKG; "$ADB" shell pm clear $PKG >/dev/null; link "$BASE"; tapc; sleep 1; "$ADB" shell input keyevent 4; sleep 1; printf '   S3.%s after Continue and Back: %s\n' "$t" "$(state)"; echo "   S3.$t relaunch:"; relaunch; done
say "S4: pm clear; the link with only __expo_disable_onboarding=1 (menu opens at this first load); Back; then force-stop and the launcher intent"
for t in $(seq 1 "$N"); do "$ADB" shell am force-stop $PKG; "$ADB" shell pm clear $PKG >/dev/null; link "$BASE&__expo_disable_onboarding=1"; printf '   S4.%s after the link: %s\n' "$t" "$(state)"; "$ADB" shell input keyevent 4; sleep 1; echo "   S4.$t relaunch:"; relaunch; done
say "S5: pm clear; the launcher intent with no link at all (first start after a clear, Metro up)"
"$ADB" shell am force-stop $PKG; "$ADB" shell pm clear $PKG >/dev/null; echo "   relaunch:"; relaunch
say "S6: state S1, then a plain Maestro launchApp"
"$ADB" shell am force-stop $PKG; "$ADB" shell pm clear $PKG >/dev/null; link "$BASE$ALL"
printf 'appId: %s\n---\n- launchApp\n' $PKG > "$SCRATCH/flows/launch.yaml"
b=$(bundled "$LOG"); "$MAESTRO" test "$SCRATCH/flows/launch.yaml" 2>&1 | grep -E 'COMPLETED|FAILED' | sed 's/^ */   /'; watch10 "$b"
say "S7: state S2 (onboarding never dismissed), then a plain Maestro launchApp"
"$ADB" shell am force-stop $PKG; "$ADB" shell pm clear $PKG >/dev/null; link "$BASE"
b=$(bundled "$LOG"); "$MAESTRO" test "$SCRATCH/flows/launch.yaml" 2>&1 | grep -E 'COMPLETED|FAILED' | sed 's/^ */   /'; watch10 "$b"
MPID=$(ss -ltnpH "sport = :$MPORT" | sed -n 's/.*pid=\([0-9]*\).*/\1/p' | head -1); kill "$MPID"
} 2>&1 | redact > "$OUT/00293-2026-12-21-relaunch-probe.txt"
echo "wrote relaunch-probe"
