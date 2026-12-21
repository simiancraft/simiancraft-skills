#!/usr/bin/env bash
# The menu key in Expo Go with a project open: known-prompts.md, "The developer menu" (Development build and Expo Go).
# The expo-go walk's own menu step was void: its open was sent straight after am force-stop and loaded nothing.
# usage: PORT=<port> expo-go-menu.sh
. "$(dirname "$(readlink -f "$0")")/00293-2026-12-21-lib.sh"
OUT=$SCRATCH/walk
GO=host.exp.exponent; MPORT=${MPORT:-46231}; LOG=$SCRATCH/metro-plain3.log
FIRST='Open up App.js to start working on your app!'
LINK="exp://10.0.2.2:$MPORT?__expo_disable_fab=1&__expo_disable_auto_launch=1&__expo_disable_onboarding=1"
has() { "$ADB" exec-out uiautomator dump /dev/tty 2>/dev/null | grep -c "$1"; }
{
header "The menu key in Expo Go 58.0.7 with a project open: known-prompts.md"
cd "$SAMPLES/plain" || exit 2
CI=1 bunx expo start --go --port "$MPORT" > "$LOG" 2>&1 &
for i in $(seq 1 60); do curl -s "http://localhost:$MPORT/status" | grep -q packager-status:running && break; sleep 1; done
"$ADB" uninstall $GO >/dev/null 2>&1; "$ADB" install -r -g "$SAMPLES/expo-go/Expo-Go-58.0.7.apk" | tail -1
"$ADB" shell pm clear $GO >/dev/null
b=$(bundled "$LOG")
r "\"\$ADB\" shell \"am start -W -a android.intent.action.VIEW -d '$LINK'\" | grep -E 'Status|Activity'"
wait_bundled "$LOG" "$b" 25; sleep 3
printf '   front=%s; first-screen text: %s\n' "$(top)" "$(has "$FIRST")"
say "Menu key"
r '"$ADB" shell input keyevent 82'; sleep 2; printf '   front=%s; first-screen text: %s\n' "$(top)" "$(has "$FIRST")"; texts
say "Back"
r '"$ADB" shell input keyevent 4'; sleep 1.5; printf '   front=%s; Close node: %s; first-screen text: %s\n' "$(top)" "$(has 'content-desc="Close"')" "$(has "$FIRST")"
say "Menu key twice"
r '"$ADB" shell input keyevent 82'; sleep 2; printf '   Close node: %s\n' "$(has 'content-desc="Close"')"
r '"$ADB" shell input keyevent 82'; sleep 2; printf '   Close node: %s; first-screen text: %s\n' "$(has 'content-desc="Close"')" "$(has "$FIRST")"
say "Onboarding in Expo Go: pm clear, the link with no parameters, tapOn Continue, Back"
"$ADB" shell am force-stop $GO; "$ADB" shell pm clear $GO >/dev/null; sleep 5
b=$(bundled "$LOG"); "$ADB" shell "am start -W -a android.intent.action.VIEW -d 'exp://10.0.2.2:$MPORT'" | grep -E 'Activity'; wait_bundled "$LOG" "$b" 25; sleep 4
printf '   onboarding sentence: %s; Continue: %s\n' "$(has 'This is the developer menu')" "$(has Continue)"
printf 'appId: host.exp.exponent\n---\n- tapOn: "Continue"\n' > "$SCRATCH/flows/go-continue.yaml"
echo '$ "$MAESTRO" test go-continue.yaml   (appId: host.exp.exponent; - tapOn: "Continue")'
"$MAESTRO" test "$SCRATCH/flows/go-continue.yaml" 2>&1 | grep -E 'COMPLETED|FAILED' | sed 's/^ */   /'
sleep 1; printf '   after Continue: onboarding sentence: %s; Close node: %s\n' "$(has 'This is the developer menu')" "$(has 'content-desc="Close"')"
r '"$ADB" shell input keyevent 4'; sleep 1.5; printf '   front=%s; Close node: %s; first-screen text: %s\n' "$(top)" "$(has 'content-desc="Close"')" "$(has "$FIRST")"
"$ADB" uninstall $GO >/dev/null 2>&1
MPID=$(ss -ltnpH "sport = :$MPORT" | sed -n 's/.*pid=\([0-9]*\).*/\1/p' | head -1); kill "$MPID"
} 2>&1 | redact > "$OUT/00293-2026-12-21-expo-go-menu.txt"
echo "wrote expo-go-menu"
