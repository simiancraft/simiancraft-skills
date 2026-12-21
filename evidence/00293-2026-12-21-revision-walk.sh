#!/usr/bin/env bash
# Walk of the text added after the first review of pull request 293: the reverse mapping kept for the session and
# removed by port afterward (development-builds.md), the "Check before dismissing" flow from several starting
# states with its unchecked controls (known-prompts.md), the two-flow split that file offers, and the text and id
# forms of assertVisible. Every documented block is cut from the file at the commit with git show and awk, and the
# only edits are the placeholders named in the transcript.
# usage: PORT=<emulator port> MPORT=<Metro port> LANE=<checkout> SCRATCH=<dir> revision-walk.sh [trials]
. "$(dirname "$(readlink -f "$0")")/00293-2026-12-21-lib.sh"
OUT=$SCRATCH/out-$PORT; FL=$SCRATCH/flows-$PORT; mkdir -p "$OUT" "$FL"
PKG=com.example.sampledev; MPORT=${MPORT:?set MPORT}; P2=$((MPORT + 4)); LOG=$SCRATCH/metro-$PORT.log
FIRST='Open up App.js to start working on your app!'
REVIEWED=7fee0ae41516ba5fbf1d6275e3851c6b0e1fb545
DB=skills/expo-android-emulator/references/development-builds.md
KP=skills/expo-android-emulator/references/known-prompts.md
ENC="http%3A%2F%2F10.0.2.2%3A$MPORT"; BASE="exp+sample-dev://?__expo_url=$ENC"
LOCAL="exp+sample-dev://?__expo_url=http%3A%2F%2Flocalhost%3A$MPORT"
ALL='&__expo_disable_fab=1&__expo_disable_auto_launch=1&__expo_disable_onboarding=1'
N=${1:-3}
PASS=0; FAILN=0; VOID=0
ok() { if [ "$1" = "$2" ]; then PASS=$((PASS + 1)); printf '   CHECK pass: %s (%s)\n' "$3" "$1"; else FAILN=$((FAILN + 1)); printf '   CHECK FAIL: %s (got %s, the text says %s)\n' "$3" "$1" "$2"; fi; }

# blk <commit> <file> <heading> <n>: the nth fenced block under the "## heading" section of the file at the commit
blk() { git -C "$LANE" show "$1:$2" | awk -v h="## $3" -v n="$4" '
  $0 == h { on = 1; next }
  on && /^## / { on = 0 }
  on && /^ *```/ { if (inb) { inb = 0; if (k == n) exit } else { inb = 1; k++ }; next }
  on && inb && k == n { print }'; }
state() {
  local D; D=$("$ADB" exec-out uiautomator dump /dev/tty 2>/dev/null)
  printf 'onboarding=%s menu=%s tools=%s first-screen=%s' "$(printf '%s' "$D" | grep -c 'This is the developer menu')" "$(printf '%s' "$D" | grep -c 'content-desc="Close"')" "$(printf '%s' "$D" | grep -c 'content-desc="Tools"')" "$(printf '%s' "$D" | grep -c "$FIRST")"
}
link() { local b; b=$(bundled "$LOG"); "$ADB" shell "am start -W -a android.intent.action.VIEW -d '$1' $PKG" > /dev/null; for i in $(seq 1 60); do [ "$(bundled "$LOG")" -gt "$b" ] && break; sleep 0.25; done; sleep 4; }
clear_then() { "$ADB" shell am force-stop $PKG; "$ADB" shell pm clear $PKG > /dev/null; link "$1"; }
# flow <label> <file>: run a flow; print its step lines, its exit code, and the hierarchy state after it
FLOWRC=0
flow() {
  local o="$OUT/maestro-$1.out"
  local try
  for try in 1 2 3 4; do
    "$MAESTRO" test "$2" > "$o" 2>&1; FLOWRC=$?
    grep -q 'was requested, but it is not connected' "$o" || break
    VOID=$((VOID + 1)); printf '      (void run %s: Maestro answered "Device ... was requested, but it is not connected" before any step; run again)\n' "$try"; cp "$o" "$o.void$try"; sleep 3
  done
  sed 's/\x1b\[[0-9;]*[a-zA-Z]//g' "$o" | grep -E 'COMPLETED|SKIPPED|FAILED|WARNED|Element not found|Assertion is false|not connected' | sed 's/^ */      /'
  printf '      [maestro exit %s]  after: %s\n' "$FLOWRC" "$(state)"
}
steps() { sed 's/\x1b\[[0-9;]*[a-zA-Z]//g' "$OUT/maestro-$1.out" | grep 'Run flow when' | grep -oE '(COMPLETED|SKIPPED|FAILED)' | paste -sd' ' -; }

{
header "Walk of the revision's text: reverse mapping, check before dismissing, the two-flow split, and assertVisible by text and by id ($N trials per starting state)"
echo "# Reviewed commit, for the before side of part 1: $REVIEWED"
cd "$SAMPLES/dev" || exit 2
CI=1 bunx expo start --dev-client --port "$MPORT" > "$LOG" 2>&1 &
for i in $(seq 1 60); do curl -s "http://localhost:$MPORT/status" | grep -q packager-status:running && break; sleep 1; done
curl -si "http://localhost:$MPORT/status" | grep -i x-react-native-project-root
"$ADB" uninstall $PKG > /dev/null 2>&1; "$ADB" install -r -g "$SAMPLES/apks/dev-debug.apk" | tail -1
"$ADB" reverse --list | sed 's/^/   reverse --list before anything: /'

say "1. The reverse mapping: the setup block, then a localhost link"
echo "--- the setup block at the head ($DB, \"Reach Metro from the emulator\"), <port> written as $MPORT:"
blk HEAD "$DB" "Reach Metro from the emulator" 1 | sed "s/<port>/$MPORT/g" > "$FL/setup-head.sh"; sed 's/^/   | /' "$FL/setup-head.sh"
echo "--- the same block at the reviewed commit:"
blk "$REVIEWED" "$DB" "Reach Metro from the emulator" 1 | sed "s/<port>/$MPORT/g" > "$FL/setup-reviewed.sh"; sed 's/^/   | /' "$FL/setup-reviewed.sh"
echo; echo "1a. the reviewed commit's block, then the localhost link (cleared build):"
( set -x; . "$FL/setup-reviewed.sh" ) 2>&1 | sed 's/^/   /'
"$ADB" shell am force-stop $PKG; "$ADB" shell pm clear $PKG > /dev/null
b=$(bundled "$LOG"); "$ADB" shell "am start -W -a android.intent.action.VIEW -d '$LOCAL$ALL' $PKG" | grep -E 'Status|Activity' | sed 's/^/   /'; sleep 6
printf '   front: %s; bundle lines %s -> %s; %s\n' "$(top)" "$b" "$(bundled "$LOG")" "$(state)"
texts | grep -E 'problem loading|ConnectException' | head -2
ok "$(top | sed 's/.*\.//')" DevLauncherErrorActivity "1a: with the reviewed block, the localhost link reaches the error activity"
echo; echo "1b. the head's block, then the same localhost link (cleared build):"
( set -x; . "$FL/setup-head.sh" ) 2>&1 | sed 's/^/   /'
"$ADB" shell am force-stop $PKG; "$ADB" shell pm clear $PKG > /dev/null
b=$(bundled "$LOG"); "$ADB" shell "am start -W -a android.intent.action.VIEW -d '$LOCAL$ALL' $PKG" | grep -E 'Status|Activity' | sed 's/^/   /'; wait_bundled "$LOG" "$b" 30; sleep 3
printf '   front: %s; %s\n' "$(top)" "$(state)"
ok "$(state | sed 's/.*first-screen=//')" 1 "1b: with the head's block, the localhost link loads the first screen"

say "2. When the session is over: remove this session's mapping only"
r "\"\$ADB\" reverse tcp:$P2 tcp:$P2     # a second mapping, standing in for another tool's"
r "\"\$ADB\" reverse --list"
echo "--- the block at the head ($DB, \"When the session is over\"), <port> written as $MPORT:"
blk HEAD "$DB" "When the session is over" 1 | sed "s/<port>/$MPORT/g" > "$FL/over.sh"; sed 's/^/   | /' "$FL/over.sh"
rm_out=$("$ADB" reverse --remove tcp:$MPORT 2>&1); rm_rc=$?
printf '\n$ "$ADB" reverse --remove tcp:%s\n%s[exit %s; %s bytes printed]\n' "$MPORT" "${rm_out:+$rm_out
}" "$rm_rc" "${#rm_out}"
ok "$rm_rc/${#rm_out}" "0/0" "2: reverse --remove prints nothing and exits 0"
r "\"\$ADB\" reverse --list"
ok "$("$ADB" reverse --list | tr -d '\r' | awk 'NF{print $2}' | tr '\n' ' ' | sed 's/ $//')" "tcp:$P2" "2: only the other mapping is still listed"
r "\"\$ADB\" reverse --remove tcp:$MPORT     # a second time: the mapping is not there"
again=$("$ADB" reverse --remove tcp:$MPORT 2>&1); ok "$?/$again" "1/adb: error: listener 'tcp:$MPORT' not found" "2: removing a mapping that is not there exits non-zero with the quoted message"
echo; echo "2b. the localhost link again, now that this session's mapping is gone (cleared build):"
"$ADB" shell am force-stop $PKG; "$ADB" shell pm clear $PKG > /dev/null
"$ADB" shell "am start -W -a android.intent.action.VIEW -d '$LOCAL$ALL' $PKG" > /dev/null; sleep 6
printf '   front: %s\n' "$(top)"
ok "$(top | sed 's/.*\.//')" DevLauncherErrorActivity "2b: after the removal the localhost link no longer loads"
echo; echo "2c. control: reverse --remove-all with two mappings in place"
"$ADB" reverse tcp:$MPORT tcp:$MPORT > /dev/null
r "\"\$ADB\" reverse --list"
r "\"\$ADB\" reverse --remove-all"
r "\"\$ADB\" reverse --list"
ok "$("$ADB" reverse --list | tr -d '\r' | grep -c tcp)" 0 "2c: reverse --remove-all removed the other mapping too"

say "3. Check before dismissing: the flow as written, by starting state"
echo "--- the flow at the head ($KP, \"Check before dismissing\"); appId written as $PKG and the placeholder as the sample's first-screen text:"
blk HEAD "$KP" "Check before dismissing" 1 > "$FL/check.raw.yaml"
sed -e "s/^appId: com.example.app$/appId: $PKG/" -e "s/<text on your first screen>/$FIRST/" "$FL/check.raw.yaml" > "$FL/check.yaml"; sed 's/^/   | /' "$FL/check.yaml"
printf 'appId: %s\n---\n- launchApp\n- assertVisible: "%s"\n' $PKG "$FIRST" > "$FL/unchecked.yaml"
printf 'appId: %s\n---\n- tapOn: "Close"\n' $PKG > "$FL/close.yaml"
printf 'appId: %s\n---\n- launchApp\n' $PKG > "$FL/launch.yaml"
sed -e '/^- launchApp$/d' "$FL/check.yaml" > "$FL/checks-only.yaml"

echo; echo "3a. cleared build opened by the link with all three parameters, then the flow (the text: the second step runs)"
for t in $(seq 1 "$N"); do clear_then "$BASE$ALL"; printf '   3a.%s before: %s\n' "$t" "$(state)"; flow "3a-$t" "$FL/check.yaml"; ok "$FLOWRC/$(steps "3a-$t")/$(state | sed 's/.*first-screen=//')" "0/SKIPPED COMPLETED/1" "3a.$t: passes; onboarding step skipped, menu step ran; first screen up"; done
echo; echo "3b. the flow again with nothing cleared (the text: both steps skipped)"
for t in $(seq 1 "$N"); do printf '   3b.%s before: %s\n' "$t" "$(state)"; flow "3b-$t" "$FL/check.yaml"; ok "$FLOWRC/$(steps "3b-$t")/$(state | sed 's/.*first-screen=//')" "0/SKIPPED SKIPPED/1" "3b.$t: passes; both steps skipped; first screen up"; done
echo; echo "3c. cleared build opened by a link with no parameters, onboarding and menu left up, then the flow (the text: both steps run)"
for t in $(seq 1 "$N"); do clear_then "$BASE"; printf '   3c.%s before: %s\n' "$t" "$(state)"; flow "3c-$t" "$FL/check.yaml"; ok "$FLOWRC/$(steps "3c-$t")/$(state | sed 's/.*first-screen=//')" "0/COMPLETED COMPLETED/1" "3c.$t: passes; both steps ran; first screen up"; done
echo; echo "3d. not in the text: cleared build, no link at all, then the flow (the build has no project to reload)"
"$ADB" shell am force-stop $PKG; "$ADB" shell pm clear $PKG > /dev/null; flow "3d" "$FL/check.yaml"; printf '   front: %s\n' "$(top)"

say "4. Controls: what the file says failed when the check was skipped"
echo "4a. menu due at the relaunch (state of 3a), launchApp straight to assertVisible:"
for t in $(seq 1 "$N"); do clear_then "$BASE$ALL"; flow "4a-$t" "$FL/unchecked.yaml"; ok "$([ "$FLOWRC" -ne 0 ] && echo failed || echo passed)/$(state | sed -E 's/.*menu=([0-9]).*/\1/')" "failed/1" "4a.$t: the unchecked flow fails with the menu up"; done
echo; echo "4b. no menu open: tapOn Close"
"$ADB" shell input keyevent 4; sleep 2; printf '   (Back sent with the menu of 4a open, which closes it)\n   before: %s\n' "$(state)"
flow "4b" "$FL/close.yaml"; ok "$([ "$FLOWRC" -ne 0 ] && echo failed || echo passed)/$(grep -c 'Element not found' "$OUT/maestro-4b.out" | sed 's/^[1-9][0-9]*$/found/')" "failed/found" "4b: tapOn Close with no menu fails with Element not found"
echo; echo "4c. no menu open: the Back key"
printf '   before: front=%s; %s\n' "$(top)" "$(state)"
r "\"\$ADB\" shell input keyevent 4"; sleep 2
printf '   after: front=%s; %s\n' "$(top)" "$(state)"
ok "$(top | grep -c "$PKG")" 0 "4c: Back with no menu open leaves the app (another package is in front)"

say "5. The two-flow split the file offers: launch, wait for the Bundled line from the host, then the checks and the assertion"
echo "--- second flow (the flow above without its launchApp line):"; sed 's/^/   | /' "$FL/checks-only.yaml"
for t in $(seq 1 "$N"); do
  clear_then "$BASE$ALL"; b=$(bundled "$LOG"); echo "   5a.$t menu due at the relaunch; first flow (launchApp):"; flow "5a-$t-launch" "$FL/launch.yaml"; wait_bundled "$LOG" "$b" 30
  echo "   5a.$t second flow:"; flow "5a-$t" "$FL/checks-only.yaml"; ok "$FLOWRC/$(steps "5a-$t")/$(state | sed 's/.*first-screen=//')" "0/SKIPPED COMPLETED/1" "5a.$t: split form passes with the menu step run"
done
b=$(bundled "$LOG"); echo "   5b nothing over the app; first flow (launchApp):"; flow "5b-launch" "$FL/launch.yaml"; wait_bundled "$LOG" "$b" 30
echo "   5b second flow:"; flow "5b" "$FL/checks-only.yaml"; ok "$FLOWRC/$(steps "5b")/$(state | sed 's/.*first-screen=//')" "0/SKIPPED SKIPPED/1" "5b: split form passes with both steps skipped"

say "6. assertVisible by text and by id (the sample button has testID err and the title Log error)"
texts | grep -E "id='err'|Log error|LOG ERROR" | head -4
for pair in 'bare-err|- assertVisible: "err"' 'id-err|- assertVisible:\n    id: "err"' 'bare-title|- assertVisible: "Log error"' 'id-title|- assertVisible:\n    id: "Log error"'; do
  name=${pair%%|*}; printf 'appId: %s\n---\n%b\n' $PKG "${pair#*|}" > "$FL/sel-$name.yaml"; echo "   $name:"; sed 's/^/   | /' "$FL/sel-$name.yaml" | tail -n +3; flow "6-$name" "$FL/sel-$name.yaml"; eval "RC_${name//-/_}=$FLOWRC"
done
ok "$([ "$RC_bare_err" -ne 0 ] && echo failed || echo passed)" failed "6: the bare string \"err\" fails"
ok "$RC_id_err" 0 "6: id: \"err\" passes"
printf '   (not stated in the text) the bare string "Log error": maestro exit %s; id: "Log error": maestro exit %s\n' "$RC_bare_title" "$RC_id_title"

say "Tally"
echo "   checks passed: $PASS; checks failed: $FAILN; Maestro runs that never reached the device and were run again: $VOID"
echo "   Bundled times in this run's Metro log (ms): $(grep 'Android Bundled' "$LOG" | sed 's/\x1b\[[0-9;]*m//g' | sed -E 's/.*Bundled ([0-9]+)ms.*/\1/' | sort -n | tr '\n' ' ')"
"$ADB" reverse --remove-all > /dev/null 2>&1
MPID=$(ss -ltnpH "sport = :$MPORT" | sed -n 's/.*pid=\([0-9]*\).*/\1/p' | head -1); [ -n "$MPID" ] && kill "$MPID"
} 2>&1 | redact > "$OUT/revision-walk.txt"
echo "wrote $OUT/revision-walk.txt"
