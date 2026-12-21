#!/usr/bin/env bash
# Walk of the "Check before dismissing" sequence in known-prompts.md as it stands at the commit under proof:
# the three fenced blocks of that section (launch.yaml, checks.yaml, and the bash block that counts the Bundled
# lines, launches, waits, and runs the checks) are cut from the file with git show and awk and run as written.
# The only edits are the placeholders: the appId, the first-screen text, and the path of the Metro log.
# A relay in front of Metro holds each bundle request back by a fixed time (0 = passed straight on).
# Starting states per delay: the menu due at the relaunch; the sequence again with nothing cleared; the
# onboarding and the menu left up. Control per delay: launch.yaml with the steps of checks.yaml appended (one flow).
# Second version. The first (00293-2026-12-21-sequence-walk-v1.sh) expected no tools button after the sequence; a relaunch
# carries no link, so the button is drawn, as the file's relaunch table says, and that expectation was this script's own
# mistake. Here the fourth check expects the button. The no-line case 1 is also run until Maestro reaches the device.
# usage: PORT=<emulator port> MPORT=<Metro port> LANE=<checkout> SCRATCH=<dir> sequence-walk-v2.sh <trials> <no-bundle cases 0|1> <delays in seconds...>
. "$(dirname "$(readlink -f "$0")")/00293-2026-12-21-lib.sh"
HERE="$(dirname "$(readlink -f "$0")")"
OUT=$SCRATCH/out-$PORT; FL=$SCRATCH/flows-$PORT; mkdir -p "$OUT" "$FL"
PKG=com.example.sampledev; MPORT=${MPORT:?set MPORT}; PXY=$((MPORT + 1)); LOG=$SCRATCH/metro-$PORT.log; PLOG=$OUT/relay.log
FIRST='Open up App.js to start working on your app!'
KP=skills/expo-android-emulator/references/known-prompts.md
SEC='Check before dismissing'
ALL='&__expo_disable_fab=1&__expo_disable_auto_launch=1&__expo_disable_onboarding=1'
VIA="exp+sample-dev://?__expo_url=http%3A%2F%2F10.0.2.2%3A$PXY"
N=${1:-2}; NOBUNDLE=${2:-0}; shift 2; DELAYS=${*:-0 8 20}
PASS=0; FAILN=0; VOID=0
ok() { if [ "$1" = "$2" ]; then PASS=$((PASS + 1)); printf '      CHECK pass: %s (%s)\n' "$3" "$1"; else FAILN=$((FAILN + 1)); printf '      CHECK FAIL: %s (got %s, the text says %s)\n' "$3" "$1" "$2"; fi; }
blk() { git -C "$LANE" show "$1:$2" | awk -v h="## $3" -v n="$4" '
  $0 == h { on = 1; next }
  on && /^## / { on = 0 }
  on && /^ *```/ { if (inb) { inb = 0; if (k == n) exit } else { inb = 1; k++ }; next }
  on && inb && k == n { print }'; }
state() {
  local D; D=$("$ADB" exec-out uiautomator dump /dev/tty 2>/dev/null)
  printf 'onboarding=%s menu=%s tools=%s first-screen=%s' "$(printf '%s' "$D" | grep -c 'This is the developer menu')" "$(printf '%s' "$D" | grep -c 'content-desc="Close"')" "$(printf '%s' "$D" | grep -c 'content-desc="Tools"')" "$(printf '%s' "$D" | grep -c "$FIRST")"
}
ms() { printf '%s' "$(( ${EPOCHREALTIME/./} / 1000 ))"; }
since() { awk "BEGIN{printf \"%.1f\", ($(ms) - $1) / 1000}"; }
until_state() { local i; for i in $(seq 1 "$2"); do case "$(state)" in *"$1"*) return 0 ;; esac; sleep 1; done; return 1; }
watch() { local end=$(( $(ms) + $1 * 1000 )) last= s; while [ "$(ms)" -lt "$end" ]; do s=$(state); [ "$s" != "$last" ] && printf '         +%5.1f s  %s\n' "$(since "$2")" "$s"; last=$s; sleep 0.5; done; }
lines() { sed 's/\x1b\[[0-9;]*[a-zA-Z]//g' "$1" | grep -E 'COMPLETED|SKIPPED|FAILED|WARNED|Assertion is false|Element not found|not connected|never reached the device' | sed 's/^ */         /'; }
steps() { sed 's/\x1b\[[0-9;]*[a-zA-Z]//g' "$1" | grep 'Run flow when' | grep -oE '(COMPLETED|SKIPPED|FAILED)' | paste -sd' ' -; }
asserted() { sed 's/\x1b\[[0-9;]*[a-zA-Z]//g' "$1" | grep 'Assert that' | grep -oE '(COMPLETED|FAILED)' | tail -1; }
relay() { [ -n "${RPID:-}" ] && kill "$RPID" 2>/dev/null; sleep 0.5; node "$HERE/00293-2026-12-21-delay-proxy.js" "$PXY" "$MPORT" "$(( $1 * 1000 ))" >> "$PLOG" 2>&1 & RPID=$!; sleep 1; }
menu_due() { "$ADB" shell am force-stop $PKG; "$ADB" shell pm clear $PKG > /dev/null; "$ADB" shell "am start -W -a android.intent.action.VIEW -d '$VIA$ALL' $PKG" > /dev/null; until_state 'first-screen=1' $(($1 + 30)) || echo "      (the first screen did not come up after the link)"; }
onboarding_up() { "$ADB" shell am force-stop $PKG; "$ADB" shell pm clear $PKG > /dev/null; "$ADB" shell "am start -W -a android.intent.action.VIEW -d '$VIA' $PKG" > /dev/null; until_state 'onboarding=1' $(($1 + 30)) || echo "      (the onboarding did not come up after the link)"; }
# sequence <label> <script>: run the bash block as its own process from the flows directory; a run in which Maestro
# never reached the device is void and is run again from the state it left (the caller re-makes the state first).
SEQRC=0; SEQOUT=
sequence() {
  SEQOUT="$OUT/sequence-$1.out"
  ( cd "$FL" && MAESTRO="$MAESTRO" bash "$2" ) > "$SEQOUT" 2>&1; SEQRC=$?
}
# trial <label> <delay> <state-maker or -> <expected step statuses>
trial() {
  local label=$1 d=$2 make=$3 want=$4 try b t0
  for try in 1 2 3; do
    [ "$make" != - ] && "$make" "$d"
    printf '   %s before: %s\n' "$label" "$(state)"
    b=$(bundled "$LOG"); t0=$(ms); sequence "$label" "$FL/sequence.sh"
    grep -q 'was requested, but it is not connected' "$SEQOUT" || break
    VOID=$((VOID + 1)); cp "$SEQOUT" "$SEQOUT.void$try"; printf '      (void run %s: Maestro answered "Device ... was requested, but it is not connected"; the trial is run again)\n' "$try"; sleep 3
  done
  lines "$SEQOUT"
  printf '      [the block exit %s, %s s after it started; Bundled lines gained %s]  after: %s\n' "$SEQRC" "$(since "$t0")" "$(( $(bundled "$LOG") - b ))" "$(state)"
  ok "$SEQRC" 0 "$label: the sequence exits 0"
  ok "$(steps "$SEQOUT")" "$want" "$label: onboarding step, menu step"
  ok "$(asserted "$SEQOUT")" COMPLETED "$label: assertVisible"
  ok "$(state)" 'onboarding=0 menu=0 tools=1 first-screen=1' "$label: afterward the first screen, with the tools button and neither the onboarding nor the menu"
}
{
header "Walk of the \"$SEC\" sequence as written: launch.yaml, the host wait for a new Bundled line, checks.yaml ($N trials per starting state; bundle requests held back, in seconds: $DELAYS)"
cd "$SAMPLES/dev" || exit 2
CI=1 bunx expo start --dev-client --port "$MPORT" > "$LOG" 2>&1 &
for i in $(seq 1 60); do curl -s "http://localhost:$MPORT/status" | grep -q packager-status:running && break; sleep 1; done
curl -si "http://localhost:$MPORT/status" | grep -i x-react-native-project-root
"$ADB" uninstall $PKG > /dev/null 2>&1; "$ADB" install -r -g "$SAMPLES/apks/dev-debug.apk" | tail -1
sha256sum "$SAMPLES/apks/dev-debug.apk"

say "The three blocks of \"$SEC\" in $KP at the commit, as cut"
for n in 1 2 3; do echo "--- block $n:"; blk HEAD "$KP" "$SEC" $n | sed 's/^/   | /'; done
blk HEAD "$KP" "$SEC" 1 | sed -e "s/^appId: com.example.app$/appId: $PKG/" > "$FL/launch.yaml"
blk HEAD "$KP" "$SEC" 2 | sed -e "s/^appId: com.example.app$/appId: $PKG/" -e "s/<text on your first screen>/$FIRST/" > "$FL/checks.yaml"
blk HEAD "$KP" "$SEC" 3 | sed -e "s#/tmp/metro.log#$LOG#g" > "$FL/sequence.sh"
{ cat "$FL/launch.yaml"; sed '1,/^---$/d' "$FL/checks.yaml"; } > "$FL/one-flow.yaml"
echo "--- written in: appId $PKG in blocks 1 and 2; the first-screen text \"$FIRST\" in block 2; the Metro log path in block 3. Nothing else."
printf '   lines changed against the file: launch.yaml %s, checks.yaml %s, the bash block %s\n' "$(blk HEAD "$KP" "$SEC" 1 | diff - "$FL/launch.yaml" | grep -c '^>')" "$(blk HEAD "$KP" "$SEC" 2 | diff - "$FL/checks.yaml" | grep -c '^>')" "$(blk HEAD "$KP" "$SEC" 3 | diff - "$FL/sequence.sh" | grep -c '^>')"
echo "--- the control, not in the file: launch.yaml with the steps of checks.yaml appended (one flow, no wait):"; sed 's/^/   | /' "$FL/one-flow.yaml"
echo "The block is run as its own process (bash, from a file) in the directory holding the two flows, with MAESTRO exported."
echo "MAESTRO is a wrapper that adds the serial and starts Maestro again when a start answers \"Device ... was requested, but it is not connected\"; it prints one line per such start."
echo "Void Maestro starts logged by the wrapper before this walk: $(cat "$SCRATCH/void.log" 2>/dev/null | wc -l)"
echo "The link names the relay (port $PXY), which passes every request to Metro (port $MPORT) and holds back each bundle request by the delay."

for d in $DELAYS; do
  relay "$d"
  say "delay $d s: the sequence, menu due at the relaunch (pm clear, the link with all three parameters, first screen up)"
  for t in $(seq 1 "$N"); do
    trial "menu-due.$d.$t" "$d" menu_due 'SKIPPED COMPLETED'
    echo "   then the sequence again, nothing cleared (nothing over the app):"
    trial "nothing-over.$d.$t" "$d" - 'SKIPPED SKIPPED'
  done
  say "delay $d s: the sequence, onboarding and menu left up (pm clear, a link with no parameters)"
  for t in $(seq 1 "$N"); do
    trial "onboarding.$d.$t" "$d" onboarding_up 'COMPLETED COMPLETED'
  done
  say "delay $d s: control, launchApp and the checks in one flow with nothing between them, menu due at the relaunch"
  for t in $(seq 1 "$N"); do
    for try in 1 2 3; do
      menu_due "$d"; printf '   one-flow.%s.%s before: %s\n' "$d" "$t" "$(state)"
      o="$OUT/one-flow-$d-$t.out"; b=$(bundled "$LOG"); t0=$(ms); "$MAESTRO" test "$FL/one-flow.yaml" > "$o" 2>&1; rc=$?
      grep -q 'was requested, but it is not connected' "$o" || break
      VOID=$((VOID + 1)); cp "$o" "$o.void$try"; printf '      (void run %s: Maestro never reached the device; the trial is run again)\n' "$try"; sleep 3
    done
    lines "$o"; end=$(state)
    printf '      [maestro exit %s, %s s after the flow started; Bundled lines gained during the flow %s]  at the end: %s\n' "$rc" "$(since "$t0")" "$(( $(bundled "$LOG") - b ))" "$end"
    echo "      the next $((d + 12)) s, read twice a second:"; watch $((d + 12)) "$t0"
    later=$(state)
    if [ "$d" -eq 0 ]; then
      ok "$rc" 0 "one-flow.$d.$t: with no delay the one flow passes"
      ok "$(steps "$o")" 'SKIPPED COMPLETED' "one-flow.$d.$t: the menu step ran"
    else
      ok "$([ "$rc" -ne 0 ] && echo failed || echo passed)" failed "one-flow.$d.$t: with the bundle held back the one flow fails"
      ok "$(steps "$o")" 'SKIPPED SKIPPED' "one-flow.$d.$t: both conditional steps skipped"
      ok "$(sed 's/\x1b\[[0-9;]*[a-zA-Z]//g' "$o" | grep -c 'Assertion is false' | sed 's/^[1-9][0-9]*$/printed/')" printed "one-flow.$d.$t: Assertion is false"
      printf '      menu when the flow ended: %s; menu %s s later: %s\n' "$(printf '%s' "$end" | grep -o 'menu=[01]')" "$((d + 12))" "$(printf '%s' "$later" | grep -o 'menu=[01]')"
      ok "$(printf '%s' "$later" | grep -o 'menu=[01]')" 'menu=1' "one-flow.$d.$t: the menu is up afterward, over the app"
    fi
  done
done

if [ "$NOBUNDLE" = 1 ]; then
  relay 0
  say "No new Bundled line, case 1: the bash block reading a copy of the Metro log that gains no line (the app does load)"
  menu_due 0; cp "$LOG" "$OUT/static-metro.log"
  blk HEAD "$KP" "$SEC" 3 | sed -e "s#/tmp/metro.log#$OUT/static-metro.log#g" > "$FL/sequence-static.sh"
  t0=$(ms); sequence "no-line-static" "$FL/sequence-static.sh"; lines "$SEQOUT"
  printf '      [the block exit %s, %s s after it started]  flows it ran: launch %s, checks (Assert lines) %s\n' "$SEQRC" "$(since "$t0")" "$(grep -c 'Launch app' "$SEQOUT" | sed 's/^[1-9][0-9]*$/yes/;s/^0$/no/')" "$(grep -c 'Assert that' "$SEQOUT")"
  ok "$SEQRC" 1 "no-line-static: the block exits 1"
  ok "$(grep -c 'Assert that' "$SEQOUT")" 0 "no-line-static: checks.yaml was not run"
  say "No new Bundled line, case 2: the relay stopped, so the build cannot reach the address it last loaded from"
  menu_due 0; kill "$RPID" 2>/dev/null; RPID=; sleep 1
  b=$(bundled "$LOG"); t0=$(ms); sequence "no-line-unreachable" "$FL/sequence.sh"; lines "$SEQOUT"
  printf '      [the block exit %s, %s s after it started; Bundled lines gained %s]  flows it ran: launch %s, checks (Assert lines) %s\n' "$SEQRC" "$(since "$t0")" "$(( $(bundled "$LOG") - b ))" "$(grep -c 'Launch app' "$SEQOUT" | sed 's/^[1-9][0-9]*$/yes/;s/^0$/no/')" "$(grep -c 'Assert that' "$SEQOUT")"
  ok "$SEQRC" 1 "no-line-unreachable: the block exits 1"
  ok "$(grep -c 'Assert that' "$SEQOUT")" 0 "no-line-unreachable: checks.yaml was not run"
  echo "   the foreground activity, read again as the text says:"; resumed | sed 's/^/      /'
  texts | grep -E 'problem loading|ConnectException|RECENTLY OPENED|Development servers' | head -4
fi

say "Metro's Bundled lines in this walk"
sed 's/\x1b\[[0-9;]*[a-zA-Z]//g' "$LOG" | grep 'Android Bundled' | grep -oE 'Bundled [0-9]+ms' | awk '{v=$2+0; if(n==0||v<lo)lo=v; if(v>hi)hi=v; n++} END{printf "   %d lines; bundle times from %d to %d ms\n", n, lo, hi}'
say "Relay log"
grep -c 'held' "$PLOG" | sed 's/^/   bundle request lines: /'; grep -oE 'held [0-9]+ ms' "$PLOG" | sort | uniq -c | sed 's/^/   /'
say "Tally"
echo "   checks passed: $PASS; checks failed: $FAILN; Maestro starts that never reached the device and were started again by the wrapper: $(cat "$SCRATCH/void.log" 2>/dev/null | wc -l)"
[ -n "${RPID:-}" ] && kill "$RPID" 2>/dev/null
MPID=$(ss -ltnpH "sport = :$MPORT" | sed -n 's/.*pid=\([0-9]*\).*/\1/p' | head -1); [ -n "$MPID" ] && kill "$MPID"
} 2>&1 | redact > "$OUT/sequence-walk.txt"
echo "wrote $OUT/sequence-walk.txt"
