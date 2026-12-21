#!/usr/bin/env bash
# The crash-or-selector rehearsal of references/logging.md, run as written from a script file,
# several times, then the same question on a sample app.
# Usage: rehearsal.sh <checkout> <commit> <scratch> <port> <repeats> <release apk>
LANE=$1 HEAD=$2 SCR=$3 PORT=$4 N=$5 APK=$6
. "$(dirname "$(readlink -f "$0")")/00295-2026-12-21-lib.sh"
W=$SCR/work/rehearsal-$PORT; mkdir -p "$W"; cd "$W" || exit 2
header "The rehearsal: a runtime crash, or a failed selector? ($N repeats of the documented block)"
booted || { echo "emulator never booted"; exit 3; }
F=$T/references/logging.md
H="## The example: a runtime crash, or a failed selector?"
blk $F "$H" 1 > wait.yaml
blk $F "$H" 2 | sed "s/<serial>/$SERIAL/g" > block.sh
say "wait.yaml, as cut from the file"; sed 's/^/  | /' wait.yaml

: > tally.txt
for i in $(seq 1 "$N"); do
  say "repeat $i of $N: the block, run with bash from a file"
  : > "$SCR/work/calls-$PORT.log"; : > "$SCR/work/maestro-$PORT.log"
  runblk block.sh > "rep-$i.out"
  # the block prints Maestro's whole output twice over; show the lines the table is about
  grep -nE "^  \| |---- |^Running on|COMPLETED|FAILED|Assertion is false|Element not found|FATAL EXCEPTION|Process: |not connected|maestro/tests" "rep-$i.out"
  say "repeat $i: what each run ended with (from the wrapper's log) and when the crash was sent"
  cat "$SCR/work/maestro-$PORT.log"
  grep "am crash" "$SCR/work/calls-$PORT.log"
  # Maestro prints "Running on <serial>" at the start of each run; count crash-buffer lines after each
  c1=$(awk '/^Running on / { run++ } run == 1' "rep-$i.out" | grep -cE "FATAL EXCEPTION|Process: ")
  c2=$(awk '/^Running on / { run++ } run == 2' "rep-$i.out" | grep -cE "FATAL EXCEPTION|Process: ")
  failed=$(grep -E "\.\.\. FAILED" "rep-$i.out" | sort | uniq -c | tr -s ' ' | tr '\n' ';')
  exits=$(grep -oE "exit [0-9]+$" "$SCR/work/maestro-$PORT.log" | tr '\n' ' ')
  void=$(grep -c "void start" "$SCR/work/maestro-$PORT.log")
  echo "repeat $i: Maestro exits [$exits] void starts $void; crash-buffer lines after run 1: $c1, after run 2: $c2; failed steps:$failed" | tee -a tally.txt
  sleep 65   # keep the next repeat's crash more than a minute from this one, so no "keeps stopping" dialog is carried over
done

say "tally over $N repeats"
cat tally.txt
note "the table says: both runs exit 1 at the extendedWaitUntil step; run 1 prints no crash-buffer line; run 2 prints FATAL EXCEPTION: main and Process: com.android.settings"

say "the same reads from Maestro's own debug folder (logging.md, 'Maestro's debug output'; automation-failures.md, section 1)"
blk $F "## Maestro's debug output" 1 | sed "s/<serial>/$SERIAL/g; s/flow.yaml/wait.yaml/" > debug.sh
note "flow.yaml in the block is wait.yaml here; first as it is, then with the crash sent 12 s in"
runblk debug.sh | grep -vE "^\s*$" | tail -n 12
r 'find maestro-debug -type f | sort'
blk $T/references/automation-failures.md "## 1. Rule out a crash first" 1 | sed 's#<debug folder>/<flow>#maestro-debug/wait#' > rule1.sh
runblk rule1.sh
mv maestro-debug maestro-debug-selector
sleep 65
( sleep 12; "$ADB" shell am crash com.android.settings ) &
runblk debug.sh | grep -vE "^\s*$" | tail -n 12
wait
r 'find maestro-debug -type f | sort'
runblk rule1.sh
r 'grep -E "FATAL EXCEPTION|Process: " maestro-debug/wait/logs/device-logcat.txt | head -4'
r 'python3 -I -c "import json,sys; [print(c[\"metadata\"][\"status\"], c[\"metadata\"].get(\"duration\"), list(c[\"command\"].keys())[0]) for c in json.load(open(sys.argv[1]))]" maestro-debug/wait/commands.json'
mv maestro-debug maestro-debug-crash

say "the sample app (release build): a tap that throws, and a selector that never existed"
r '"$ADB" install -r "$APK" 2>&1 | tail -1'
cat > flow-throw.yaml <<'EOF'
appId: com.example.sampleplain
---
- launchApp
- assertVisible:
    id: "ready"
- tapOn:
    id: "throw-js"
- assertVisible:
    id: "ready"
EOF
cat > flow-missing.yaml <<'EOF'
appId: com.example.sampleplain
---
- launchApp
- assertVisible:
    id: "ready"
- tapOn:
    id: "no-such-id"
EOF
for f in throw missing; do
  say "flow-$f.yaml"; sed 's/^/  | /' flow-$f.yaml
  r "T0=\"\$(\"\$ADB\" shell \"date '+%m-%d %H:%M:%S.000'\")\"; echo \"T0=\$T0\""
  r "\"\$MAESTRO\" --device $SERIAL test flow-$f.yaml --debug-output ./dbg-$f --flatten-debug-output | grep -vE '^\s*$' | head -n 24"
  r '"$ADB" logcat -b crash -d -t "$T0" | grep -E "FATAL EXCEPTION|Process: |JavascriptException" | cut -c1-200'
  r "grep -cE 'FATAL EXCEPTION|Fatal signal|ANR in' dbg-$f/flow-$f/logs/device-logcat.txt"
  r "grep -oE '\"(text|resource-id|accessibilityText)\" : \"[^\"]+\"' dbg-$f/flow-$f/screen-hierarchy/step-*.json | sed 's/^[^:]*json://' | sort -u | head -n 20"
  r 'top'
  sleep 5
done
say "void Maestro starts in this script"; grep -c "void start" "$SCR/work/maestro-$PORT.log"
