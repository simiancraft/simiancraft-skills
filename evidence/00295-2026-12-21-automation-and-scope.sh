#!/usr/bin/env bash
# Automation layer and the log-scoping claims: Maestro's failure lines and waits
# (references/automation-failures.md), and the bullets under "Scope logcat to the reproduction",
# the stream block, and Maestro's debug folder (references/logging.md).
# Usage: automation-and-scope.sh <checkout> <commit> <scratch> <port> <release apk>
export LANE=$1 HEAD=$2 SCR=$3 PORT=$4; REL=$5
export LIB="$(dirname "$(readlink -f "$0")")/00295-2026-12-21-lib.sh"; . "$LIB"
W=$SCR/work/automation-$PORT; mkdir -p "$W"; cd "$W" || exit 2
header "Automation failures and log scoping: Maestro's failure lines, its waits, its debug folder, and the scoping bullets"
booted || { echo "emulator never booted"; exit 3; }
export PKG=$SAMPLE
A=$T/references/automation-failures.md; F=$T/references/logging.md
r '"$ADB" install -r "$REL" 2>&1 | tail -n 1'

steps() { [ -f "$1" ] && python3 -I -c '
import json, sys
for c in json.load(open(sys.argv[1])):
    m = c["metadata"]; print("   step:", list(c["command"].keys())[0], m.get("status"), m.get("duration"), "ms")' "$1"; }
flow() { # flow <name> <k>: run <name>.yaml with the two debug flags, print Maestro's lines, its exit code, and each step's duration
  local n=$1 d="dbg-$1-$2" rc
  "$MAESTRO" --device "$SERIAL" test "$n.yaml" --debug-output "./$d" --flatten-debug-output > "$d.out" 2>&1; rc=$?
  grep -vE '^\s*$|^WARNING: ' "$d.out" | head -n 16
  echo "[Maestro exit $rc]"; steps "$d/$n/commands.json"
}
mk() { cat > "$1.yaml"; say "$1.yaml"; sed 's/^/  | /' "$1.yaml"; }

say "PART 1: what Maestro's failure says"
mk tap-missing <<'EOF'
appId: com.example.sampleplain
---
- launchApp
- assertVisible:
    id: "ready"
- tapOn:
    id: "no-such-id"
EOF
for k in 1 2 3; do flow tap-missing $k; done
mk assert-missing <<'EOF'
appId: com.example.sampleplain
---
- launchApp
- assertVisible:
    id: "no-such-id"
EOF
for k in 1 2 3; do flow assert-missing $k; done
mk text-missing <<'EOF'
appId: com.example.sampleplain
---
- launchApp
- tapOn: "No such text"
EOF
flow text-missing 1
blk $F "## The example: a runtime crash, or a failed selector?" 1 > wait.yaml
say "wait.yaml (the rehearsal's flow, timeout 15000)"; sed 's/^/  | /' wait.yaml
for k in 1 2; do flow wait $k; done
{ printf 'appId: com.example.sampleplain\n---\n- launchApp\n'; blk $A "## 4. Too early" 1; } > wait-id.yaml
say "wait-id.yaml: the extendedWaitUntil example of '4. Too early' as printed, after a launchApp"; sed 's/^/  | /' wait-id.yaml
flow wait-id 1
mk not-installed <<'EOF'
appId: com.example.notinstalled
---
- launchApp
- assertVisible: "anything"
EOF
flow not-installed 1
mk bad-command <<'EOF'
appId: com.android.settings
---
- launchApp
- tapOnn: "x"
EOF
flow bad-command 1
r '"$MAESTRO" check-syntax bad-command.yaml 2>&1 | grep -vE "^\s*$|^WARNING: " | head -n 8; echo "check-syntax exit ${PIPESTATUS[0]}"'
r '"$MAESTRO" check-syntax tap-missing.yaml 2>&1 | grep -vE "^\s*$|^WARNING: " | head -n 4; echo "check-syntax exit ${PIPESTATUS[0]}"'
say "a serial that is not attached"
r 'KEEP_VOID=1 "$MAESTRO" --device emulator-5998 test tap-missing.yaml 2>&1 | grep -vE "^\s*$|^WARNING: " | head -n 4; echo "exit ${PIPESTATUS[0]}"'
say "the 'possible causes' Maestro printed under each kind of failed step"
r 'for f in dbg-tap-missing-1 dbg-assert-missing-1 dbg-text-missing-1 dbg-wait-1; do echo "$f: $(grep -c "^- " $f.out) lines: $(grep "^- " $f.out | cut -c1-40 | tr "\n" "|")"; done'

say "PART 2: section 1 and section 3 reads on a failed step with nothing wrong but the selector"
blk $A "## 1. Rule out a crash first" 1 | sed 's#<debug folder>/<flow>#dbg-tap-missing-1/tap-missing#' > rule1.sh; runblk rule1.sh
blk $A "## 1. Rule out a crash first" 2 | sed 's#<debug folder>/<flow>#dbg-tap-missing-1/tap-missing#' > rule1b.sh; runblk rule1b.sh | cut -c1-200
launch "$PKG"; waitid ready
blk $A "## 3. Something is on top of the app" 1 | sed "s/<serial>/$SERIAL/" > ontop.sh; runblk ontop.sh | cut -c1-200
say "section 2: devices, and adb with no serial while more than one emulator is attached"
r '"$ADB" devices | grep -c "device$"'
r '$HOME/Android/Sdk/platform-tools/adb shell true'
say "sections 5 and 6: the tree as uiautomator and as Maestro give it"
r 'nodes | cut -c1-200'
r '"$ADB" exec-out uiautomator dump /dev/tty | grep -oE "resource-id=\"[^\"]+\"" | sort -u'
r '"$MAESTRO" --device $SERIAL hierarchy 2>/dev/null | grep -cE "\"resource-id\" : \"(ready|throw-js|missing-module|console-error|block-js)\""'

say "PART 3: Maestro's debug folder, a passing run and a failed one (logging.md)"
mk pass <<'EOF'
appId: com.example.sampleplain
---
- launchApp
- assertVisible:
    id: "ready"
EOF
flow pass 1
r 'find dbg-pass-1 -type f | sort'
r 'find dbg-tap-missing-1 -type f | sort'
r 'head -n 3 dbg-tap-missing-1/tap-missing/logs/device-logcat.txt | cut -c1-140'
r 'ls -d ~/.maestro/tests/* 2>/dev/null | wc -l'

say "PART 4: a Maestro run clears the device log (three trials)"
mk settings-pass <<'EOF'
appId: com.android.settings
---
- launchApp
- assertVisible: "Network & internet"
EOF
for k in 1 2 3; do
  launch com.android.settings; sleep 2
  "$ADB" shell log -t triage233 "marker-before-flow-$k"; "$ADB" shell am crash com.android.settings; sleep 3
  echo "trial $k before the flow: marker lines $("$ADB" logcat -d | grep -c "marker-before-flow-$k"), FATAL EXCEPTION lines in -b crash $("$ADB" logcat -b crash -d | grep -c "FATAL EXCEPTION")"
  echo "   device time at flow start: $("$ADB" shell "date '+%m-%d %H:%M:%S'")"
  "$MAESTRO" --device "$SERIAL" test settings-pass.yaml --debug-output "./dbg-clear-$k" --flatten-debug-output > "clear-$k.out" 2>&1; echo "   Maestro exit $?"
  echo "trial $k after the flow:  marker lines $("$ADB" logcat -d | grep -c "marker-before-flow-$k"), FATAL EXCEPTION lines in -b crash $("$ADB" logcat -b crash -d | grep -c "FATAL EXCEPTION")"
  echo "   earliest line left: $("$ADB" logcat -d | grep -m 1 -E "^[0-9]{2}-[0-9]{2} " | cut -c1-18)"
  sleep 62
done

say "PART 5: the bullets under 'Scope logcat to the reproduction'"
note "the date format with only the host's quotes"
r 'T0="$("$ADB" shell date "+%m-%d %H:%M:%S.000")"; echo "T0=[$T0]"; "$ADB" logcat -d -t "$T0" 2>&1 | head -n 2'
note "with both layers of quotes, and that -t TIME exits"
r 'T0="$("$ADB" shell "date '"'"'+%m-%d %H:%M:%S.000'"'"'")"; echo "T0=[$T0]"; s=$EPOCHREALTIME; "$ADB" logcat -d -t "$T0" | wc -l; "$ADB" logcat -t "$T0" | wc -l; echo "both reads returned in $(echo "$EPOCHREALTIME - $s" | bc) s"'
note "pidof for a package that is not running"
r '"$ADB" shell am force-stop com.example.sampleplain; "$ADB" shell pidof -s com.example.sampleplain; echo "pidof exit $?"'
note "lines in the buffers after the 20 second flows above"
r '"$ADB" logcat -d | wc -l'

say "PART 6: the stream block of 'A reproduction longer than the buffer', nine times"
blk $F "## A reproduction longer than the buffer" 1 > stream.sh
grep -q "^# \.\.\. reproduce" stream.sh || { echo "no reproduce line in the stream block"; exit 4; }
sed -i 's|^# \.\.\. reproduce.*|bash repro-stream.sh      # the reproduction: one marker at once, one after 2 s|' stream.sh
cat > repro-stream.sh <<'EOF'
"$ADB" shell log -t triage233 "stream-early-$K"; sleep 2; "$ADB" shell log -t triage233 "stream-late-$K"; sleep 2
EOF
sed 's/^/  | /' stream.sh; sed 's/^/  > /' repro-stream.sh
for K in 1 2 3 4 5 6 7 8 9; do
  export K
  { echo 'T0="$("$ADB" shell "date '"'"'+%m-%d %H:%M:%S.000'"'"'")"'; cat stream.sh; echo 'sleep 1; echo "stream process still there: $(kill -0 "$LOGCAT" 2>/dev/null && echo yes || echo no)"'
    echo '"$ADB" logcat -d -t "$T0" > read.log'; } > "stream-run.sh"
  bash stream-run.sh > "stream-$K.out" 2>&1
  echo "run $K: stream.log lines $(wc -l < stream.log), early marker $(grep -c "stream-early-$K" stream.log), late marker $(grep -c "stream-late-$K" stream.log); the -d -t read: early $(grep -c "stream-early-$K" read.log), late $(grep -c "stream-late-$K" read.log); $(grep "still there" "stream-$K.out")"
done
say "void Maestro starts in this script"; grep -c "void start" "$SCR/work/maestro-$PORT.log" 2>/dev/null || echo 0
