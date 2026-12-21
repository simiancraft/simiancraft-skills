#!/usr/bin/env bash
# A debug build without expo-dev-client against Metro, then the same project in Expo Go:
# launch-kinds.md, known-prompts.md ("The developer menu", the red screen), and expo-go.md.
# usage: PORT=<port> debug-and-expo-go.sh <debug|go>
. "$(dirname "$(readlink -f "$0")")/00293-2026-12-21-lib.sh"
OUT=$SCRATCH/walk
PKG=com.example.sampleplain
GO=host.exp.exponent
MPORT=${MPORT:-46231}
LOG=$SCRATCH/metro-plain.log
FIRST='Open up App.js to start working on your app!'
PARAMS='__expo_disable_fab=1&__expo_disable_auto_launch=1&__expo_disable_onboarding=1'
mkdir -p "$SCRATCH/flows"
has() { "$ADB" exec-out uiautomator dump /dev/tty 2>/dev/null | grep -c "$1"; }
flow() {
  printf '%s\n' "$2" > "$SCRATCH/flows/$1.yaml"
  printf '\n$ cat %s.yaml\n%s\n$ "$MAESTRO" test %s.yaml\n' "$1" "$2" "$1"
  "$MAESTRO" test "$SCRATCH/flows/$1.yaml" 2>&1 | grep -E 'COMPLETED|FAILED|WARNED|Flow|not installed|not connected|Assertion|Element not found|Unable' | sed 's/^ *//' | head -12
  printf '[exit %s]\n' "${PIPESTATUS[0]}"
}
open_go() {  # open_go <link>: no package named, as expo-go.md writes it
  local before; before=$(bundled "$LOG")
  r "\"\$ADB\" shell \"am start -W -a android.intent.action.VIEW -d '$1'\" | grep -E 'Status|Activity|Error|Warning'"
  wait_bundled "$LOG" "$before" "${WAIT:-25}"; sleep 3
  printf '   front=%s; first-screen text in the hierarchy: %s\n' "$(top)" "$(has "$FIRST")"
}

case "$1" in
debug) {
  header "A debug build without expo-dev-client, with Metro serving: launch-kinds.md and known-prompts.md"
  echo "# Expo CLI $(cd "$SAMPLES/plain" && bunx expo --version 2>/dev/null); expo $(cd "$SAMPLES/plain" && node -p 'require("expo/package.json").version'); react-native $(cd "$SAMPLES/plain" && node -p 'require("react-native/package.json").version'); expo-dev-client in package.json: $(grep -c expo-dev-client "$SAMPLES/plain/package.json")"
  say "Start Metro for the project without expo-dev-client, as expo-go.md writes it (--go), <port> = $MPORT"
  cd "$SAMPLES/plain" || exit 2
  r "CI=1 bunx expo start --go --port $MPORT > $LOG 2>&1 &"
  for i in $(seq 1 60); do curl -s "http://localhost:$MPORT/status" | grep -q packager-status:running && break; sleep 1; done
  r "curl -si \"http://localhost:$MPORT/status\" | grep -i x-react-native-project-root"
  say "The debug build made with -PreactNativeDevServerPort=$MPORT, launched from the launcher, no adb reverse"
  "$ADB" uninstall $PKG >/dev/null 2>&1; "$ADB" install -r -g "$SAMPLES/apks/plain-debug-$MPORT.apk" | tail -1
  r '"$ADB" reverse --list'
  before=$(bundled "$LOG")
  r "\"\$ADB\" shell monkey -p $PKG -c android.intent.category.LAUNCHER 1 2>&1 | tail -1"
  printf '   just after the launcher intent: front=%s, Android Bundled lines=%s (was %s)\n' "$(top)" "$(bundled "$LOG")" "$before"
  wait_bundled "$LOG" "$before" 40; sleep 3
  printf '   front=%s; first-screen text in the hierarchy: %s\n' "$(top)" "$(has "$FIRST")"; texts; shot debug-loaded
  say "The menu key on the debug build"
  r '"$ADB" shell input keyevent 82'; sleep 2; printf '   front=%s\n' "$(top)"; texts; shot rn-dev-menu
  say "Close with Back"
  r '"$ADB" shell input keyevent 4'; sleep 1.5; printf '   dialog title present: %s; first-screen text: %s\n' "$(has 'React Native Dev Menu')" "$(has "$FIRST")"
  say "The build that asks 8081, with Metro on $MPORT only (the red screen), then cleared by the documented remedy"
  "$ADB" uninstall $PKG >/dev/null 2>&1; "$ADB" install -r -g "$SAMPLES/apks/plain-debug-8081.apk" | tail -1
  "$ADB" shell monkey -p $PKG -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1; sleep 10
  printf '   front=%s; rn_redbox_stack=%s rn_redbox_dismiss_button=%s rn_redbox_reload_button=%s; first-screen text=%s\n' "$(top)" "$(has rn_redbox_stack)" "$(has rn_redbox_dismiss_button)" "$(has rn_redbox_reload_button)" "$(has "$FIRST")"
  "$ADB" uninstall $PKG >/dev/null 2>&1
  } 2>&1 | redact > "$OUT/00293-2026-12-21-debug-build-with-metro.txt"; echo "wrote debug-build-with-metro" ;;

go) {
  header "The project in Expo Go: expo-go.md"
  say "Get the matching Expo Go (run earlier in an empty directory; its output and the file it wrote)"
  echo '$ bunx expo-go download android 58'; cat "$SCRATCH/expo-go-dl/download.log"
  r 'sha256sum "$SCRATCH/expo-go-dl/Expo-Go-58.0.7.apk" "$SAMPLES/expo-go/Expo-Go-58.0.7.apk" | cut -c1-64'
  r 'grep "\"expo\"" "$SAMPLES/plain/package.json"'
  "$ADB" uninstall $GO >/dev/null 2>&1
  cd "$SCRATCH/expo-go-dl" || exit 2
  r '"$ADB" install -r -g Expo-Go-58.0.7.apk'
  say "Expo Go started from the launcher"
  "$ADB" shell monkey -p $GO -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1; sleep 6
  r 'resumed'; shot expo-go-home
  say "Who answers exp://"
  r '"$ADB" shell cmd package query-activities --brief -a android.intent.action.VIEW -d "exp://x"'
  say "The link from the dev server"
  r "curl -s \"http://localhost:$MPORT/_expo/open?platform=android&runtime=expo\"; echo"
  say "Open it with host 10.0.2.2 and the three parameters, from a cleared Expo Go"
  "$ADB" shell am force-stop $GO; "$ADB" shell pm clear $GO >/dev/null
  open_go "exp://10.0.2.2:$MPORT?$PARAMS"
  r 'resumed'; texts; shot expo-go-project
  say "Without the parameters, from a cleared Expo Go"
  "$ADB" shell am force-stop $GO; "$ADB" shell pm clear $GO >/dev/null
  open_go "exp://10.0.2.2:$MPORT"
  printf '   onboarding sentence present: %s; Continue present: %s\n' "$(has 'This is the developer menu')" "$(has 'Continue')"; texts; shot expo-go-no-params
  say "The menu key in Expo Go with a project open (parameters on)"
  "$ADB" shell am force-stop $GO
  open_go "exp://10.0.2.2:$MPORT?$PARAMS"
  r '"$ADB" shell input keyevent 82'; sleep 2; printf '   front=%s\n' "$(top)"; texts
  r '"$ADB" shell input keyevent 4'; sleep 1.5; printf '   Close node present: %s; first-screen text: %s\n' "$(has 'content-desc="Close"')" "$(has "$FIRST")"
  say "localhost in the link: without adb reverse, then with it"
  "$ADB" reverse --remove-all; "$ADB" shell am force-stop $GO
  WAIT=10 open_go "exp://localhost:$MPORT?$PARAMS"
  r 'resumed'; texts | head -12
  r "\"\$ADB\" reverse tcp:$MPORT tcp:$MPORT"
  "$ADB" shell am force-stop $GO
  open_go "exp://localhost:$MPORT?$PARAMS"
  r '"$ADB" reverse --remove-all'
  say "The file's Maestro flow, from a cleared Expo Go (this sample's port and first-screen text)"
  "$ADB" shell am force-stop $GO; "$ADB" shell pm clear $GO >/dev/null
  flow go-openlink "appId: host.exp.exponent
---
- openLink: \"exp://10.0.2.2:$MPORT?$PARAMS\"
- assertVisible: \"$FIRST\""
  printf '   front=%s\n' "$(top)"
  say "A flow whose appId is the app's own package"
  r '"$ADB" shell pm path com.example.sampleplain; echo "(pm path printed nothing above when the package is absent)"'
  flow go-launch-custom "appId: com.example.sampleplain
---
- launchApp"
  say "Identity: the same checks on host.exp.exponent"
  r '"$ADB" shell pm path host.exp.exponent | cut -c1-40'
  say "The mismatched Expo Go: 59.0.2 with the SDK 58 project"
  "$ADB" uninstall $GO >/dev/null 2>&1
  r '"$ADB" install -r -g "$SAMPLES/expo-go/Expo-Go-59.0.2.apk"'
  WAIT=10 open_go "exp://10.0.2.2:$MPORT?$PARAMS"
  r 'resumed'; texts; shot expo-go-mismatch
  "$ADB" uninstall $GO >/dev/null 2>&1
  say "Stop Metro"
  MPID=$(ss -ltnpH "sport = :$MPORT" | sed -n 's/.*pid=\([0-9]*\).*/\1/p' | head -1)
  r "kill $MPID   # the process listening on $MPORT"
  } 2>&1 | redact > "$OUT/00293-2026-12-21-expo-go.txt"; echo "wrote expo-go" ;;
esac
