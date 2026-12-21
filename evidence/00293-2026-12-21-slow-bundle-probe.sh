#!/usr/bin/env bash
# Probe: known-prompts.md ("Check before dismissing") says its flow has no bundle wait and that a slower bundle
# "was not walked". This holds each bundle request back by a fixed time (a relay in front of Metro) and runs the
# flow as written from the state where the menu is due at the relaunch, then the two-flow split the file offers.
# usage: PORT=<emulator port> MPORT=<Metro port> LANE=<checkout> SCRATCH=<dir> slow-bundle-probe.sh [trials] [delays in seconds...]
. "$(dirname "$(readlink -f "$0")")/00293-2026-12-21-lib.sh"
HERE="$(dirname "$(readlink -f "$0")")"
OUT=$SCRATCH/out-$PORT; FL=$SCRATCH/flows-$PORT; mkdir -p "$OUT" "$FL"
PKG=com.example.sampledev; MPORT=${MPORT:?set MPORT}; PXY=$((MPORT + 1)); LOG=$SCRATCH/metro-$PORT.log; PLOG=$OUT/relay.log
FIRST='Open up App.js to start working on your app!'
KP=skills/expo-android-emulator/references/known-prompts.md
ALL='&__expo_disable_fab=1&__expo_disable_auto_launch=1&__expo_disable_onboarding=1'
VIA="exp+sample-dev://?__expo_url=http%3A%2F%2F10.0.2.2%3A$PXY$ALL"
N=${1:-2}; shift; DELAYS=${*:-0 8 20}
state() {
  local D; D=$("$ADB" exec-out uiautomator dump /dev/tty 2>/dev/null)
  printf 'onboarding=%s menu=%s tools=%s first-screen=%s' "$(printf '%s' "$D" | grep -c 'This is the developer menu')" "$(printf '%s' "$D" | grep -c 'content-desc="Close"')" "$(printf '%s' "$D" | grep -c 'content-desc="Tools"')" "$(printf '%s' "$D" | grep -c "$FIRST")"
}
ms() { printf '%s' "$(( ${EPOCHREALTIME/./} / 1000 ))"; }
until_first() { local i; for i in $(seq 1 "$1"); do case "$(state)" in *first-screen=1) return 0 ;; esac; sleep 1; done; return 1; }
# watch <seconds> <t0>: one line per change of the hierarchy state, with the time since t0
watch() { local end=$(( $(ms) + $1 * 1000 )) last= s; while [ "$(ms)" -lt "$end" ]; do s=$(state); [ "$s" != "$last" ] && printf '      +%5.1f s  %s\n' "$(awk "BEGIN{print ($(ms) - $2) / 1000}")" "$s"; last=$s; sleep 0.5; done; }
run_flow() {  # run_flow <label> <file> <t0>
  local o="$OUT/maestro-$1.out" try rc
  for try in 1 2 3 4; do
    "$MAESTRO" test "$2" > "$o" 2>&1; rc=$?
    grep -q 'was requested, but it is not connected' "$o" || break
    printf '      (void run %s: Maestro never reached the device; run again)\n' "$try"; sleep 3
  done
  sed 's/\x1b\[[0-9;]*[a-zA-Z]//g' "$o" | grep -E 'COMPLETED|SKIPPED|FAILED|Assertion is false|Element not found' | sed 's/^ */      /'
  printf '      [maestro exit %s, %s s after the flow started]  %s\n' "$rc" "$(awk "BEGIN{print ($(ms) - $3) / 1000}")" "$(state)"
  return $rc
}
blk() { git -C "$LANE" show "$1:$2" | awk -v h="## $3" -v n="$4" '
  $0 == h { on = 1; next }
  on && /^## / { on = 0 }
  on && /^ *```/ { if (inb) { inb = 0; if (k == n) exit } else { inb = 1; k++ }; next }
  on && inb && k == n { print }'; }
relay() { [ -n "${RPID:-}" ] && kill "$RPID" 2>/dev/null; sleep 0.5; node "$HERE/00293-2026-12-21-delay-proxy.js" "$PXY" "$MPORT" "$(( $1 * 1000 ))" >> "$PLOG" 2>&1 & RPID=$!; sleep 1; }
{
header "Probe: the \"Check before dismissing\" flow when the bundle is slow ($N trials per delay; delays in seconds: $DELAYS)"
cd "$SAMPLES/dev" || exit 2
CI=1 bunx expo start --dev-client --port "$MPORT" > "$LOG" 2>&1 &
for i in $(seq 1 60); do curl -s "http://localhost:$MPORT/status" | grep -q packager-status:running && break; sleep 1; done
curl -si "http://localhost:$MPORT/status" | grep -i x-react-native-project-root
"$ADB" uninstall $PKG > /dev/null 2>&1; "$ADB" install -r -g "$SAMPLES/apks/dev-debug.apk" | tail -1
blk HEAD "$KP" "Check before dismissing" 1 | sed -e "s/^appId: com.example.app$/appId: $PKG/" -e "s/<text on your first screen>/$FIRST/" > "$FL/check.yaml"
sed -e '/^- launchApp$/d' "$FL/check.yaml" > "$FL/checks-only.yaml"
printf 'appId: %s\n---\n- launchApp\n' $PKG > "$FL/launch.yaml"
echo "The link names the relay (port $PXY), which passes every request to Metro (port $MPORT) and holds back each bundle request by the delay."
echo "Starting state of every trial: pm clear, the link with all three parameters, first screen up; so the menu is due at the next start that carries no link."
for d in $DELAYS; do
  relay "$d"
  say "delay $d s: the flow as written (launchApp, two conditional steps, assertVisible)"
  for t in $(seq 1 "$N"); do
    "$ADB" shell am force-stop $PKG; "$ADB" shell pm clear $PKG > /dev/null
    "$ADB" shell "am start -W -a android.intent.action.VIEW -d '$VIA' $PKG" > /dev/null; until_first $((d + 30)) || echo "   (first screen did not come up after the link)"
    printf '   A.%s.%s before: %s\n' "$d" "$t" "$(state)"
    b=$(bundled "$LOG"); t0=$(ms); run_flow "A-$d-$t" "$FL/check.yaml" "$t0"; rc=$?
    printf '      Bundled lines in the Metro log during the flow: %s\n' "$(( $(bundled "$LOG") - b ))"
    echo "      the next $((d + 12)) s, read twice a second:"; watch $((d + 12)) "$t0"
    printf '   A.%s.%s result: flow %s; in the end %s\n' "$d" "$t" "$([ $rc -eq 0 ] && echo passed || echo FAILED)" "$(state)"
  done
  say "delay $d s: the two-flow split (launchApp; wait for the Bundled line from the host; then the checks and the assertion)"
  for t in $(seq 1 "$N"); do
    "$ADB" shell am force-stop $PKG; "$ADB" shell pm clear $PKG > /dev/null
    "$ADB" shell "am start -W -a android.intent.action.VIEW -d '$VIA' $PKG" > /dev/null; until_first $((d + 30)) || echo "   (first screen did not come up after the link)"
    printf '   B.%s.%s before: %s\n' "$d" "$t" "$(state)"
    b=$(bundled "$LOG"); t0=$(ms); run_flow "B-$d-$t-launch" "$FL/launch.yaml" "$t0"; wait_bundled "$LOG" "$b" $((d + 30))
    run_flow "B-$d-$t" "$FL/checks-only.yaml" "$t0"; rc=$?
    sleep 5; printf '   B.%s.%s result: second flow %s; five seconds later %s\n' "$d" "$t" "$([ $rc -eq 0 ] && echo passed || echo FAILED)" "$(state)"
  done
done
say "Relay log (milliseconds since the epoch, what was done, the request line)"
grep -c 'held' "$PLOG" | sed 's/^/   bundle requests held: /'; grep 'held' "$PLOG" | head -4 | sed 's/^/   /'
kill "$RPID" 2>/dev/null
MPID=$(ss -ltnpH "sport = :$MPORT" | sed -n 's/.*pid=\([0-9]*\).*/\1/p' | head -1); [ -n "$MPID" ] && kill "$MPID"
} 2>&1 | redact > "$OUT/slow-bundle-probe.txt"
echo "wrote $OUT/slow-bundle-probe.txt"
