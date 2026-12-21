#!/usr/bin/env bash
# A development build against Metro: development-builds.md and known-prompts.md, in sections.
# usage: PORT=<port> dev-client.sh <metro|links|prompts|logbox|relaunch> ...
# Each section writes its own transcript. Metro for the dev sample runs on $MPORT (46232, since
# 46231 is taken by the plain sample's Metro in the other walk; the references say <port>).
. "$(dirname "$(readlink -f "$0")")/00293-2026-12-21-lib.sh"
OUT=$SCRATCH/walk
PKG=com.example.sampledev
MPORT=${MPORT:-46232}
LOG=$SCRATCH/metro-dev.log
DOC=skills/expo-android-emulator/references/development-builds.md
FIRST='Open up App.js to start working on your app!'
mkdir -p "$SCRATCH/flows"

link10() {  # the link the dev server returns, with the encoded host swapped for 10.0.2.2
  curl -s "http://localhost:$MPORT/_expo/open?platform=android" | python3 -I -c 'import sys,json,re; print(re.sub(r"__expo_url=http%3A%2F%2F[^%]+%3A","__expo_url=http%3A%2F%2F10.0.2.2%3A",json.load(sys.stdin)["url"]))'
}
open_link() {  # open_link <link> [package]: the quoted am start of "Open it", then the readiness signals
  local before; before=$(bundled "$LOG")
  r "\"\$ADB\" shell \"am start -W -a android.intent.action.VIEW -d '$1' $2\" | grep -E 'Status|Activity|Error|Warning'"
  printf '   at return of am start: front=%s, Android Bundled lines=%s (was %s)\n' "$(top)" "$(bundled "$LOG")" "$before"
  wait_bundled "$LOG" "$before" "${WAIT:-20}"
  sleep 2
  printf '   then: front=%s\n' "$(top)"
}
has_first() { "$ADB" exec-out uiautomator dump /dev/tty 2>/dev/null | grep -c "$FIRST"; }
tap_node() {  # tap_node <text-or-desc-or-id substring>: centre of the first matching node, by adb
  local xy
  xy=$("$ADB" exec-out uiautomator dump /dev/tty 2>/dev/null | python3 -I -c '
import sys,re
k=sys.argv[1]
for m in re.finditer(r"<node [^>]*>",sys.stdin.read()):
    n=m.group(0)
    if k in n:
        a=list(map(int,re.search(r"bounds=\"\[(\d+),(\d+)\]\[(\d+),(\d+)\]\"",n).groups()))
        print((a[0]+a[2])//2,(a[1]+a[3])//2); break
' "$1")
  [ -n "$xy" ] && "$ADB" shell input tap $xy && printf '   (adb tap at %s on the node matching %s)\n' "$xy" "$1"
}
flow() {  # flow <name> <yaml body>: write a flow and run it through Maestro, keeping the step lines
  printf '%s\n' "$2" > "$SCRATCH/flows/$1.yaml"
  printf '\n$ cat %s.yaml\n%s\n$ "$MAESTRO" test %s.yaml\n' "$1" "$2" "$1"
  "$MAESTRO" test "$SCRATCH/flows/$1.yaml" 2>&1 | grep -E 'COMPLETED|FAILED|WARNED|Flow|not installed|not connected|Assertion|Element not found|Unable' | sed 's/^ *//' | head -12
  printf '[exit %s]\n' "${PIPESTATUS[0]}"
}

case "$1" in
metro) {
  header "Metro for the development build: development-builds.md, 'Start Metro and check it is yours'"
  echo "# Expo CLI $(cd "$SAMPLES/dev" && bunx expo --version 2>/dev/null); expo $(cd "$SAMPLES/dev" && node -p 'require("expo/package.json").version'); expo-dev-client $(cd "$SAMPLES/dev" && node -p 'require("expo-dev-client/package.json").version'); react-native $(cd "$SAMPLES/dev" && node -p 'require("react-native/package.json").version'); node $(node -v); bun $(bun -v)"
  say "The block as it stands in the file, with <port> = $MPORT and the log at $LOG instead of /tmp/metro.log"
  BLOCK="$(git -C "$LANE" show HEAD:$DOC | awk '/^```bash/{n++; if(n==1){on=1; next}} /^```/{on=0} on' | sed -e "s#<port>#$MPORT#g" -e "s#/tmp/metro.log#$LOG#g")"
  printf '%s\n' "$BLOCK"
  say "Before: is anything serving on the port?"
  r "curl -s -m 3 http://localhost:$MPORT/status; echo"
  say "Run it in the project root (the sample with expo-dev-client)"
  cd "$SAMPLES/dev" || exit 2
  t=$(now); eval "$BLOCK"; printf '[the block returned after %s ms]\n' "$(( $(now) - t ))"
  r "curl -s http://localhost:$MPORT/status; echo"
  say "The Metro log so far"
  sed 's/\x1b\[[0-9;]*m//g' "$LOG" | grep -v '^\s*$' | head -20
  } 2>&1 | redact > "$OUT/00293-2026-12-21-metro-start.txt"; echo "wrote metro-start" ;;

links) {
  header "The launch link and the route to Metro: development-builds.md, 'Reach Metro from the emulator' and 'The launch link'"
  "$ADB" uninstall com.example.sampletwin >/dev/null 2>&1
  "$ADB" uninstall $PKG >/dev/null 2>&1
  r "\"\$ADB\" install -r -g \$SAMPLES/apks/dev-debug.apk"

  say "Ask the dev server for the link (GET is a dry run)"
  frontb=$(top)
  r "curl -s \"http://localhost:$MPORT/_expo/open?platform=android\"; echo"
  printf '   front before the GET: %s; after: %s\n' "$frontb" "$(top)"
  URL=$(curl -s "http://localhost:$MPORT/_expo/open?platform=android" | python3 -I -c 'import sys,json; print(json.load(sys.stdin)["url"])')
  say "Decode it, and encode a Metro address, with the file's two node one-liners"
  r "node -e 'console.log(decodeURIComponent(process.argv[1]))' \"$URL\""
  r "node -e 'console.log(encodeURIComponent(process.argv[1]))' \"http://10.0.2.2:$MPORT\""
  L10=$(link10); SCHEME=${URL%%://*}
  ENC="http%3A%2F%2F10.0.2.2%3A$MPORT"; ENCLOCAL="http%3A%2F%2Flocalhost%3A$MPORT"
  PARAMS='__expo_disable_fab=1&__expo_disable_auto_launch=1&__expo_disable_onboarding=1'

  say "Which installed packages answer each scheme"
  for s in "$SCHEME" sampleapp expo-development-client nosuchscheme; do
    r "\"\$ADB\" shell cmd package query-activities --brief -a android.intent.action.VIEW -d \"$s://x\""
  done

  say "Row 1: host 10.0.2.2, nothing set up, first project load after install"
  open_link "$L10" $PKG
  printf '   first-screen text in the hierarchy: %s\n' "$(has_first)"; texts; shot dev-loaded

  say "Row 2a: host localhost with NO adb reverse"
  "$ADB" reverse --remove-all; "$ADB" shell am force-stop $PKG
  WAIT=10 open_link "$SCHEME://?__expo_url=$ENCLOCAL&$PARAMS" $PKG
  r 'resumed'; texts; shot dev-error-localhost

  say "Row 2b: adb reverse, then the same localhost link"
  r "\"\$ADB\" reverse tcp:$MPORT tcp:$MPORT"
  r '"$ADB" reverse --list'
  "$ADB" shell am force-stop $PKG
  open_link "$SCHEME://?__expo_url=$ENCLOCAL&$PARAMS" $PKG
  printf '   first-screen text in the hierarchy: %s\n' "$(has_first)"
  say "Row 2c: 127.0.0.1 with the reverse still in place"
  "$ADB" shell am force-stop $PKG
  open_link "$SCHEME://?__expo_url=http%3A%2F%2F127.0.0.1%3A$MPORT&$PARAMS" $PKG
  printf '   first-screen text in the hierarchy: %s\n' "$(has_first)"
  r '"$ADB" reverse --remove-all'
  r '"$ADB" reverse --list'

  say "Row 3: the link as the dev server returned it (the machine's LAN address)"
  "$ADB" shell am force-stop $PKG
  open_link "$URL" $PKG
  printf '   first-screen text in the hierarchy: %s\n' "$(has_first)"

  say "The app config's own scheme (sampleapp) with the SDK 58 form"
  "$ADB" shell am force-stop $PKG
  open_link "sampleapp://?__expo_url=$ENC&$PARAMS" $PKG
  printf '   first-screen text in the hierarchy: %s\n' "$(has_first)"

  say "The older form, after pm clear, with its own three parameters"
  "$ADB" shell am force-stop $PKG; r "\"\$ADB\" shell pm clear $PKG"
  open_link "$SCHEME://expo-development-client/?url=$ENC&disableOnboarding=1&disableAutoLaunch=1&disableFab=1" $PKG
  printf '   first-screen text in the hierarchy: %s\n' "$(has_first)"; texts

  say "A scheme nothing registers"
  r "\"\$ADB\" shell \"am start -W -a android.intent.action.VIEW -d 'expo-development-client://?url=$ENC'\" 2>&1 | tail -3"
  r "\"\$ADB\" shell \"am start -W -a android.intent.action.VIEW -d 'nosuchscheme://?__expo_url=$ENC'\" 2>&1 | tail -3"

  say "Quoted for the host only, after pm clear (the device shell sees the bare &)"
  "$ADB" shell am force-stop $PKG; "$ADB" shell pm clear $PKG >/dev/null
  before=$(bundled "$LOG")
  r "\"\$ADB\" shell am start -W -a android.intent.action.VIEW -d \"$L10\" $PKG 2>&1 | cut -c1-200"
  wait_bundled "$LOG" "$before" 20; sleep 3
  printf '   front=%s; first-screen text in the hierarchy: %s\n' "$(top)" "$(has_first)"; texts; shot dev-host-quoting-only
  r "\"\$ADB\" shell dumpsys activity activities | grep -m1 -o 'dat=[^ ]*' | cut -c1-160"

  say "Two installed apps on one scheme: install the twin (a release app whose config sets scheme sampleapp)"
  "$ADB" shell am force-stop $PKG
  r "\"\$ADB\" install -r -g \$SAMPLES/apks/twin-release.apk"
  for s in "$SCHEME" sampleapp; do
    r "\"\$ADB\" shell cmd package query-activities --brief -a android.intent.action.VIEW -d \"$s://x\""
  done
  say "sampleapp:// link with no package named"
  before=$(bundled "$LOG")
  r "\"\$ADB\" shell \"am start -W -a android.intent.action.VIEW -d 'sampleapp://?__expo_url=$ENC&$PARAMS'\" | grep -E 'Status|Activity|Error'"
  sleep 3; r 'resumed'; texts; shot chooser
  printf '   Android Bundled lines: %s (was %s)\n' "$(bundled "$LOG")" "$before"
  say "Back, then the same link with the package named"
  r '"$ADB" shell input keyevent 4'; sleep 1; printf '   front=%s\n' "$(top)"
  open_link "sampleapp://?__expo_url=$ENC&$PARAMS" $PKG
  printf '   first-screen text in the hierarchy: %s\n' "$(has_first)"
  say "The generated scheme with no package named, twin still installed"
  "$ADB" shell am force-stop $PKG
  open_link "$L10" ""
  printf '   first-screen text in the hierarchy: %s\n' "$(has_first)"
  "$ADB" uninstall com.example.sampletwin >/dev/null 2>&1
  } 2>&1 | redact > "$OUT/00293-2026-12-21-launch-link.txt"; echo "wrote launch-link" ;;

prompts) {
  header "The developer menu and the launch prompts on a development build: known-prompts.md"
  L10=$(link10); SCHEME=${L10%%://*}; ENC="http%3A%2F%2F10.0.2.2%3A$MPORT"
  "$ADB" uninstall com.example.sampletwin >/dev/null 2>&1

  say "Start: project loaded by a link with the three parameters"
  "$ADB" shell am force-stop $PKG; open_link "$L10" $PKG; texts

  say "Open the menu with the menu key"
  r '"$ADB" shell input keyevent 82'; sleep 2
  printf '   front=%s; first-screen text in the hierarchy: %s\n' "$(top)" "$(has_first)"; texts; shot menu-open
  say "Close with Back"
  r '"$ADB" shell input keyevent 4'; sleep 1.5
  printf '   front=%s; first-screen text in the hierarchy: %s\n' "$(top)" "$(has_first)"
  say "Open, then a second menu key"
  r '"$ADB" shell input keyevent 82'; sleep 2; printf '   Close node present: %s\n' "$("$ADB" exec-out uiautomator dump /dev/tty | grep -c 'content-desc="Close"')"
  r '"$ADB" shell input keyevent 82'; sleep 2; printf '   Close node present: %s; first-screen text: %s\n' "$("$ADB" exec-out uiautomator dump /dev/tty | grep -c 'content-desc="Close"')" "$(has_first)"
  say "Open, then tapOn Close from Maestro"
  r '"$ADB" shell input keyevent 82'; sleep 2
  flow close "appId: $PKG
---
- tapOn: \"Close\""
  printf '   Close node present: %s; first-screen text: %s\n' "$("$ADB" exec-out uiautomator dump /dev/tty | grep -c 'content-desc="Close"')" "$(has_first)"

  say "First-launch onboarding: pm clear, then a link with NO parameters"
  "$ADB" shell am force-stop $PKG; r "\"\$ADB\" shell pm clear $PKG"
  open_link "$SCHEME://?__expo_url=$ENC" $PKG; sleep 2
  printf '   front=%s; first-screen text in the hierarchy: %s\n' "$(top)" "$(has_first)"; texts; shot onboarding
  flow continue "appId: $PKG
---
- tapOn: \"Continue\""
  sleep 1; echo "   after Continue:"; texts
  r '"$ADB" shell input keyevent 4'; sleep 1.5
  printf '   after Back: Close node present: %s; first-screen text: %s\n' "$("$ADB" exec-out uiautomator dump /dev/tty | grep -c 'content-desc="Close"')" "$(has_first)"; texts

  say "Is onboarding shown again? force-stop, the same link with no parameters"
  "$ADB" shell am force-stop $PKG
  open_link "$SCHEME://?__expo_url=$ENC" $PKG; sleep 2
  printf '   onboarding sentence present: %s; Close node present: %s; first-screen text: %s\n' "$("$ADB" exec-out uiautomator dump /dev/tty | grep -c 'This is the developer menu')" "$("$ADB" exec-out uiautomator dump /dev/tty | grep -c 'content-desc="Close"')" "$(has_first)"
  "$ADB" shell input keyevent 4; sleep 1

  say "The tools button: a link with onboarding and auto-launch disabled but the button left on"
  "$ADB" shell am force-stop $PKG
  open_link "$SCHEME://?__expo_url=$ENC&__expo_disable_auto_launch=1&__expo_disable_onboarding=1" $PKG
  texts; shot tools-button

  say "Each parameter alone, after pm clear (what does each one prevent?)"
  for p in __expo_disable_onboarding=1 __expo_disable_auto_launch=1 __expo_disable_fab=1; do
    "$ADB" shell am force-stop $PKG; "$ADB" shell pm clear $PKG >/dev/null
    before=$(bundled "$LOG")
    "$ADB" shell "am start -W -a android.intent.action.VIEW -d '$SCHEME://?__expo_url=$ENC&$p' $PKG" >/dev/null
    wait_bundled "$LOG" "$before" 20 >/dev/null; sleep 4
    D=$("$ADB" exec-out uiautomator dump /dev/tty)
    printf '   %-30s onboarding sentence=%s  menu Close node=%s  Tools button=%s  first-screen text=%s\n' "$p" "$(printf '%s' "$D" | grep -c 'This is the developer menu')" "$(printf '%s' "$D" | grep -c 'content-desc="Close"')" "$(printf '%s' "$D" | grep -c 'content-desc="Tools"')" "$(printf '%s' "$D" | grep -c "$FIRST")"
  done
  } 2>&1 | redact > "$OUT/00293-2026-12-21-menu-and-prompts.txt"; echo "wrote menu-and-prompts" ;;

logbox) {
  header "LogBox on a development build: known-prompts.md, 'LogBox'"
  echo "# The sample's App.js calls console.warn once on mount, console.error from a button (testID err), and throws from a button (testID throw)."
  L10=$(link10)
  "$ADB" shell am force-stop $PKG
  w=$(grep -c ' WARN ' "$LOG")
  open_link "$L10" $PKG; sleep 2
  say "console.warn on mount"
  printf '   WARN lines in the Metro log: %s (was %s): %s\n' "$(grep -c ' WARN ' "$LOG")" "$w" "$(grep ' WARN ' "$LOG" | tail -1 | sed 's/\x1b\[[0-9;]*m//g')"
  texts; shot logbox-warn
  say "console.error from the button"
  r '"$ADB" shell wm size'
  e=$(grep -c ' ERROR ' "$LOG")
  tap_node 'resource-id="err"'; sleep 2
  printf '   ERROR lines in the Metro log: %s (was %s): %s\n' "$(grep -c ' ERROR ' "$LOG")" "$e" "$(grep ' ERROR ' "$LOG" | tail -1 | sed 's/\x1b\[[0-9;]*m//g' | cut -c1-120)"
  texts; shot logbox-toast
  say "Tap the toast, then tapOn Dismiss from Maestro"
  tap_node 'sample error from the app'; sleep 2; texts; shot logbox-full
  flow dismiss "appId: $PKG
---
- tapOn: \"Dismiss\""
  sleep 1; texts
  say "An uncaught error from the button"
  tap_node 'resource-id="throw"'; sleep 2; printf '   front=%s\n' "$(top)"; texts; shot logbox-throw
  flow dismiss "appId: $PKG
---
- tapOn: \"Dismiss\""
  sleep 1; printf '   first-screen text in the hierarchy: %s\n' "$(has_first)"
  say "Two logs: the error button, then the throw button"
  tap_node 'resource-id="err"'; sleep 1.5; tap_node 'resource-id="throw"'; sleep 2; texts
  flow dismiss "appId: $PKG
---
- tapOn: \"Dismiss\""
  sleep 1; echo "   after the first Dismiss:"; texts
  flow dismiss "appId: $PKG
---
- tapOn: \"Dismiss\""
  sleep 1; echo "   after the second Dismiss:"; printf '   first-screen text in the hierarchy: %s\n' "$(has_first)"; texts
  } 2>&1 | redact > "$OUT/00293-2026-12-21-logbox.txt"; echo "wrote logbox" ;;

relaunch) {
  header "What a relaunch does: development-builds.md, 'What a relaunch does', then Metro stopped"
  L10=$(link10)
  "$ADB" shell am force-stop $PKG; open_link "$L10" $PKG
  printf '   first-screen text: %s; Close node: %s\n' "$(has_first)" "$("$ADB" exec-out uiautomator dump /dev/tty | grep -c 'content-desc="Close"')"
  say "Stopped and started again from the launcher, Metro up"
  before=$(bundled "$LOG")
  r "\"\$ADB\" shell am force-stop $PKG"
  r "\"\$ADB\" shell monkey -p $PKG -c android.intent.category.LAUNCHER 1 2>&1 | tail -1"
  wait_bundled "$LOG" "$before" 25; sleep 3
  printf '   front=%s; first-screen text: %s; Close node: %s\n' "$(top)" "$(has_first)" "$("$ADB" exec-out uiautomator dump /dev/tty | grep -c 'content-desc="Close"')"; texts; shot relaunch-menu
  say "A plain Maestro launchApp"
  "$ADB" shell input keyevent 4
  before=$(bundled "$LOG")
  flow launch "appId: $PKG
---
- launchApp"
  wait_bundled "$LOG" "$before" 25; sleep 3
  printf '   front=%s; first-screen text: %s; Close node: %s\n' "$(top)" "$(has_first)" "$("$ADB" exec-out uiautomator dump /dev/tty | grep -c 'content-desc="Close"')"
  say "The link first, then launchApp with stopApp: false"
  "$ADB" shell am force-stop $PKG; open_link "$L10" $PKG
  flow launch-nostop "appId: $PKG
---
- launchApp:
    stopApp: false
- assertVisible: \"$FIRST\""
  printf '   Close node: %s\n' "$("$ADB" exec-out uiautomator dump /dev/tty | grep -c 'content-desc="Close"')"
  say "A flow that starts with openLink (the file's Maestro example, with this sample's scheme and port)"
  "$ADB" shell am force-stop $PKG
  flow openlink "appId: $PKG
---
- openLink: \"$L10\"
- assertVisible: \"$FIRST\""
  printf '   Close node: %s\n' "$("$ADB" exec-out uiautomator dump /dev/tty | grep -c 'content-desc="Close"')"
  say "Metro stopped, then force-stop and the launcher intent"
  MPID=$(ss -ltnpH "sport = :$MPORT" | sed -n 's/.*pid=\([0-9]*\).*/\1/p' | head -1)
  r "kill $MPID   # the process listening on $MPORT"
  sleep 2; r "curl -s -m 3 http://localhost:$MPORT/status; echo"
  "$ADB" shell am force-stop $PKG
  "$ADB" shell monkey -p $PKG -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1
  t0=$(now); last=
  for i in $(seq 1 30); do k=$(top); [ "$k" != "$last" ] && printf '   +%5d ms  %s\n' "$(( $(now) - t0 ))" "$k"; last=$k; sleep 0.4; done
  r 'resumed'; texts; shot metro-down-launcher
  } 2>&1 | redact > "$OUT/00293-2026-12-21-relaunch.txt"; echo "wrote relaunch" ;;
esac
