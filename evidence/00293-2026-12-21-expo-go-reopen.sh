#!/usr/bin/env bash
# Probe: what an exp:// link does in an Expo Go that has already been used, by the state it is sent into.
# The expo-go walk saw two opens sent straight after `am force-stop` end on host.exp.exponent/.LauncherActivity
# with nothing loaded; this repeats each state several times.
# usage: PORT=<port> expo-go-reopen.sh [trials]
. "$(dirname "$(readlink -f "$0")")/00293-2026-12-21-lib.sh"
OUT=$SCRATCH/walk
GO=host.exp.exponent; MPORT=${MPORT:-46231}; LOG=$SCRATCH/metro-plain2.log
FIRST='Open up App.js to start working on your app!'
LINK="exp://10.0.2.2:$MPORT?__expo_disable_fab=1&__expo_disable_auto_launch=1&__expo_disable_onboarding=1"
N=${1:-4}
{
header "Probe: an exp:// link sent into a used Expo Go 58.0.7, by state, $N trials each"
cd "$SAMPLES/plain" || exit 2
CI=1 bunx expo start --go --port "$MPORT" > "$LOG" 2>&1 &
for i in $(seq 1 60); do curl -s "http://localhost:$MPORT/status" | grep -q packager-status:running && break; sleep 1; done
curl -si "http://localhost:$MPORT/status" | grep -i x-react-native-project-root
"$ADB" uninstall $GO >/dev/null 2>&1; "$ADB" install -r -g "$SAMPLES/expo-go/Expo-Go-58.0.7.apk" | tail -1
echo "link: $LINK"
trial() {  # trial <label> <setup command>
  local before act i f ok
  eval "$2"
  "$ADB" logcat -c
  before=$(bundled "$LOG")
  act=$("$ADB" shell "am start -W -a android.intent.action.VIEW -d '$LINK'" | tr -d '\r' | sed -n 's/^Activity: //p')
  ok=0
  for i in $(seq 1 40); do [ "$(bundled "$LOG")" -gt "$before" ] && { ok=1; break; }; sleep 0.25; done
  sleep 3
  f=$("$ADB" exec-out uiautomator dump /dev/tty 2>/dev/null | grep -c "$FIRST")
  printf '   %-44s am start named %-48s Bundled line: %s  front after: %-52s first screen: %s  crash lines: %s\n' "$1" "$act" "$ok" "$(top)" "$f" "$("$ADB" logcat -d -b crash | grep -c 'FATAL EXCEPTION')"
}
say "A: pm clear, then the link"
for t in $(seq 1 "$N"); do trial "A$t pm clear" "\"\$ADB\" shell am force-stop $GO; \"\$ADB\" shell pm clear $GO >/dev/null"; done
say "B: project already open, the link again (no stop)"
for t in $(seq 1 "$N"); do trial "B$t project open" ":"; done
say "C: am force-stop, the link as the next command"
for t in $(seq 1 "$N"); do trial "C$t force-stop, at once" "\"\$ADB\" shell am force-stop $GO"; done
say "D: am force-stop, 5 seconds, the link"
for t in $(seq 1 "$N"); do trial "D$t force-stop, 5 s" "\"\$ADB\" shell am force-stop $GO; sleep 5"; done
say "E: Home key, 2 seconds, the link"
for t in $(seq 1 "$N"); do trial "E$t Home key" "\"\$ADB\" shell input keyevent 3; sleep 2"; done
say "F: after a failed open, the same link sent again without any stop (only when C or D failed last)"
"$ADB" shell am force-stop $GO
trial "F1 force-stop, at once" ":"
trial "F2 the link again" ":"
trial "F3 the link again" ":"
say "Last 12 logcat lines naming Expo Go's launcher or experience activity after a force-stop open"
"$ADB" shell am force-stop $GO; "$ADB" logcat -c
"$ADB" shell "am start -W -a android.intent.action.VIEW -d '$LINK'" >/dev/null; sleep 6
"$ADB" logcat -d | grep -E 'ActivityTaskManager|ExperienceActivity|LauncherActivity|Kernel|AndroidRuntime' | grep -i -E 'exponent|FATAL' | cut -c1-230 | tail -12
"$ADB" uninstall $GO >/dev/null 2>&1
MPID=$(ss -ltnpH "sport = :$MPORT" | sed -n 's/.*pid=\([0-9]*\).*/\1/p' | head -1); kill "$MPID"
} 2>&1 | redact > "$OUT/00293-2026-12-21-expo-go-reopen.txt"
echo "wrote expo-go-reopen"
