#!/usr/bin/env bash
# The Maestro flow under "Open it" in development-builds.md and the nested id assertion after it, each cut from the
# file at the commit and run from a cleared development build. Only the placeholders named below are written in.
# usage: PORT=<emulator port> MPORT=<Metro port> LANE=<checkout> SCRATCH=<dir> open-flow.sh [trials]
. "$(dirname "$(readlink -f "$0")")/00293-2026-12-21-lib.sh"
OUT=$SCRATCH/out-$PORT; FL=$SCRATCH/flows-$PORT; mkdir -p "$OUT" "$FL"
PKG=com.example.sampledev; MPORT=${MPORT:?set MPORT}; LOG=$SCRATCH/metro-open-$PORT.log
FIRST='Open up App.js to start working on your app!'
DB=skills/expo-android-emulator/references/development-builds.md
N=${1:-2}
blk() { git -C "$LANE" show "$1:$2" | awk -v h="## $3" -v n="$4" '
  $0 == h { on = 1; next }
  on && /^## / { on = 0 }
  on && /^ *```/ { if (inb) { inb = 0; if (k == n) exit } else { inb = 1; k++ }; next }
  on && inb && k == n { print }'; }
state() {
  local D; D=$("$ADB" exec-out uiautomator dump /dev/tty 2>/dev/null)
  printf 'onboarding=%s menu=%s tools=%s first-screen=%s' "$(printf '%s' "$D" | grep -c 'This is the developer menu')" "$(printf '%s' "$D" | grep -c 'content-desc="Close"')" "$(printf '%s' "$D" | grep -c 'content-desc="Tools"')" "$(printf '%s' "$D" | grep -c "$FIRST")"
}
run() {
  local o="$OUT/maestro-$1.out" try rc
  for try in 1 2 3 4; do "$MAESTRO" test "$2" > "$o" 2>&1; rc=$?; grep -q 'was requested, but it is not connected' "$o" || break; printf '      (void run %s: Maestro never reached the device; run again)\n' "$try"; sleep 3; done
  sed 's/\x1b\[[0-9;]*[a-zA-Z]//g' "$o" | grep -E 'COMPLETED|SKIPPED|FAILED|Assertion is false|Element not found' | sed 's/^ */      /'
  printf '      [maestro exit %s]  after: %s\n' "$rc" "$(state)"
}
{
header "The \"Open it\" flow and the nested id assertion of development-builds.md, cut from the file at the commit ($N trials)"
cd "$SAMPLES/dev" || exit 2
CI=1 bunx expo start --dev-client --port "$MPORT" > "$LOG" 2>&1 &
for i in $(seq 1 60); do curl -s "http://localhost:$MPORT/status" | grep -q packager-status:running && break; sleep 1; done
"$ADB" install -r -g "$SAMPLES/apks/dev-debug.apk" | tail -1
say "The two blocks as they stand in the file (the fifth and sixth fenced blocks under \"The launch link\")"
blk HEAD "$DB" "The launch link" 5 > "$FL/open.raw.yaml"; sed 's/^/   | /' "$FL/open.raw.yaml"
echo "   ---"; blk HEAD "$DB" "The launch link" 6 > "$FL/id.raw.yaml"; sed 's/^/   | /' "$FL/id.raw.yaml"
say "Written in: appId $PKG; scheme exp+sample-dev; port $MPORT; the first-screen text; the testID err"
sed -e "s/^appId: com.example.app$/appId: $PKG/" -e "s/exp+my-app/exp+sample-dev/" -e "s/%3A8081/%3A$MPORT/" -e "s/<text on your first screen>/$FIRST/" "$FL/open.raw.yaml" > "$FL/open.yaml"
{ cat "$FL/open.yaml"; sed -e 's/<testID on your first screen>/err/' "$FL/id.raw.yaml"; } > "$FL/open-and-id.yaml"
sed 's/^/   | /' "$FL/open-and-id.yaml"
for t in $(seq 1 "$N"); do
  "$ADB" shell am force-stop $PKG; "$ADB" shell pm clear $PKG > /dev/null
  echo; echo "   trial $t, the first block alone, from a cleared build:"; run "open-$t" "$FL/open.yaml"
  "$ADB" shell am force-stop $PKG; "$ADB" shell pm clear $PKG > /dev/null
  echo "   trial $t, the first block followed by the second, from a cleared build:"; run "open-id-$t" "$FL/open-and-id.yaml"
done
MPID=$(ss -ltnpH "sport = :$MPORT" | sed -n 's/.*pid=\([0-9]*\).*/\1/p' | head -1); [ -n "$MPID" ] && kill "$MPID"
} 2>&1 | redact > "$OUT/open-flow.txt"
echo "wrote $OUT/open-flow.txt"
