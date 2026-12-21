#!/usr/bin/env bash
# The pid and liveness claims of the revision, on one emulator: the "Scope logcat to the
# reproduction" and "Read the window" blocks of references/logging.md, cut from the file at each
# commit given and run from a script file around six reproductions; then set -e, a crash before a
# Maestro flow, the rehearsal block with Settings already running, and step 3 of
# references/automation-failures.md.
# Usage: revision-probes.sh <checkout> <scratch> <port> <release apk> <commit> [<commit>...]
# The last commit given is the one whose new blocks ("Is the app still there?") are run.
export LANE=$1 SCR=$2 PORT=$3; REL=$4; shift 4; COMMITS="$*"
[ -n "$LANE" ] && [ -n "$SCR" ] && [ -n "$PORT" ] && [ -f "$REL" ] && [ -n "$COMMITS" ] || { echo "usage: see the first lines"; exit 2; }
export HEAD=${COMMITS##* }
export LIB="$(dirname "$(readlink -f "$0")")/00295-2026-12-21-lib.sh"; . "$LIB"
W=$SCR/work/revision-$PORT; mkdir -p "$W"; cd "$W" || exit 2
booted || { echo "emulator never booted"; exit 3; }
export PKG=$SAMPLE
F=$T/references/logging.md; R=$T/references/runtime-failures.md; A=$T/references/automation-failures.md
echo "# The revision's pid and liveness reads, one reproduction per case"
echo "# commits: $COMMITS; captured $(date -u +%Y-%m-%dT%H:%MZ)"
echo "# device: $SERIAL, an AVD made for this run: API $("$ADB" shell getprop ro.build.version.sdk | tr -d '\r') $("$ADB" shell getprop ro.product.cpu.abi | tr -d '\r'), $("$ADB" shell getprop ro.build.flavor | tr -d '\r'), -no-window"
echo "# emulator $("$ANDROID_HOME/emulator/emulator" -version 2>/dev/null | grep -oE 'version [0-9.]+' | head -1); $($HOME/Android/Sdk/platform-tools/adb version | head -1); Maestro $($HOME/.maestro/bin/maestro --version 2>/dev/null | tail -1)"
echo "# \$ADB runs the installed adb with -s $SERIAL; \$MAESTRO runs the installed Maestro and repeats a start that never reached the device."
echo "# Blocks marked '  | ' are cut from the named file at the commit; 'com.example.app' and '<serial>' are filled in, and the"
echo "# scope block's reproduce comment is replaced by 'bash repro-<case>.sh'. Lines under '# ---- extra reads' are this script's."
echo "# Each case file is run with bash; its standard output goes to a file (it holds whole log reads) and is counted, its"
echo "# standard error is printed whole. The sample is uninstalled and installed before each case, so no case inherits"
echo "# another's crash history. The exit code printed for a case file is that of its last command; at the last commit that"
echo "# is the grep of 'Is the app still there?', which exits 1 when no Killing or has died line is in the window."
echo "# Paths print as <checkout>, <scratch>, and ~."

reinstall() { "$ADB" uninstall "$PKG" > /dev/null 2>&1; "$ADB" install -r "$REL" 2>&1 | tail -n 1 | sed 's/^/      install: /'; }
running() { reinstall; launch "$PKG"; waitid ready > /dev/null; }
stopped() { reinstall; "$ADB" shell am force-stop "$PKG"; sleep 2; }   # the pause keeps the setup out of the second T0 starts in

cat > repro-cold-launch.sh <<'EOF'
. "$LIB"; launch "$PKG"; waitid ready      # the reproduction is the launch itself
EOF
cat > repro-running-survives.sh <<'EOF'
. "$LIB"; tapid console-error; sleep 3     # a button that calls console.error; nothing fails
EOF
cat > repro-running-crashes.sh <<'EOF'
"$ADB" shell am crash "$PKG"; sleep 3      # the running app is crashed
EOF
cat > repro-launch-then-crash.sh <<'EOF'
. "$LIB"; launch "$PKG"; waitid ready; "$ADB" shell am crash "$PKG"; sleep 3    # started and died inside the window
EOF
cat > repro-force-stop.sh <<'EOF'
"$ADB" shell am force-stop "$PKG"; sleep 2  # the running app is stopped; no crash
EOF
cat > repro-crash-then-relaunch.sh <<'EOF'
. "$LIB"; "$ADB" shell am crash "$PKG"; sleep 3; launch "$PKG"; waitid ready    # crashed, then started again
EOF
cat > extra.sh <<'EOF'
. "$LIB"
echo "PID=[$PID] PID_NOW=[${PID_NOW-not set at this commit}] APP_PID=[${APP_PID-not set at this commit}]"
[ -z "${APP_PID-}" ] || echo "the --pid read again, with APP_PID: $("$ADB" logcat -d -t "$T0" --pid="$APP_PID" | wc -l) lines"
echo "pidof -s now: [$("$ADB" shell pidof -s "$PKG")] exit $?"
echo "in front: $(top)"
echo "nodes of a system dialog (aerr_) in the dump: $(nodes | grep -c aerr_)"
echo "window.log lines: $(wc -l < window.log); crash.log bytes: $(wc -c < crash.log)"
echo "hard-failure lines in window.log: $(grep -cE "FATAL EXCEPTION|Fatal signal|ANR in" window.log)"
echo "Start proc lines for the package in window.log:"; grep -oE "Start proc [0-9]+:$PKG/[a-z0-9]+ for [a-z-]+" window.log | sed 's/^/   /'
echo "Process: lines in crash.log:"; grep -oE "Process: $PKG, PID: [0-9]+" crash.log | sed 's/^/   /'
echo "Force stopping, Killing, and has died lines for the package in window.log:"
grep -E "Force stopping $PKG|Killing [0-9]+:$PKG/|Process $PKG .* has died" window.log | cut -c1-190 | sed 's/^/   /'
EOF

for C in $COMMITS; do
  HEAD=$C
  say "COMMIT $C: the two blocks as cut"
  blk $F "## Scope logcat to the reproduction" 1 | sed "s/com.example.app/$PKG/" > "scope-$C.sh"
  blk $F "## Read the window" 1 > "readwin-$C.sh"
  grep -q "^# \.\.\. reproduce" "scope-$C.sh" || { echo "the scope block has no reproduce line; stopping"; exit 4; }
  sed 's/^/  | /' "scope-$C.sh"; echo "  |"; sed 's/^/  | /' "readwin-$C.sh"
  : > still.sh
  if [ "$C" = "${COMMITS##* }" ]; then
    { echo '# ---- runtime-failures.md, "Is the app still there?", its two blocks'
      blk $R "### Is the app still there?" 1; blk $R "### Is the app still there?" 2; } > still.sh
  fi
  for n in cold-launch running-survives running-crashes launch-then-crash force-stop crash-then-relaunch; do
    say "COMMIT ${C:0:7}, case $n"
    case $n in cold-launch|launch-then-crash) stopped; note "setup: the sample installed and not running";; *) running; note "setup: the sample installed, launched, and showing its screen";; esac
    echo "  reproduction:"; sed 's/^/  > /' "repro-$n.sh"
    { sed "s|^# \.\.\. reproduce.*|bash repro-$n.sh      # the reproduction, shown above|" "scope-$C.sh"; echo; cat "readwin-$C.sh"; echo
      echo 'exec >&3   # ---- extra reads, not from the references (printed below)'; cat extra.sh
      if [ -s still.sh ]; then echo 'echo "---- output of the two blocks of Is the app still there?"'; cat still.sh; fi; } > "case-$n-${C:0:7}.sh"
    bash "case-$n-${C:0:7}.sh" > "case-$n-${C:0:7}.out" 2> "case-$n-${C:0:7}.err" 3> "case-$n-${C:0:7}.extra"; rc=$?
    echo "  [the case file exited $rc; standard output of the blocks: $(wc -l < "case-$n-${C:0:7}.out") lines; standard error:]"
    sed 's/^/  ! /' "case-$n-${C:0:7}.err" | cut -c1-200; [ -s "case-$n-${C:0:7}.err" ] || echo "  ! (nothing)"
    cut -c1-200 "case-$n-${C:0:7}.extra" | sed 's/^/  /'
    [ -s still.sh ] && { echo "  the blocks run after the extra reads were:"; sed 's/^/  | /' still.sh; }
    cp window.log "window-$n-${C:0:7}.log"; cp crash.log "crash-$n-${C:0:7}.log"
  done
done
HEAD=${COMMITS##* }

say "A --pid read with an empty value, alone"
r '"$ADB" logcat -d -t 1 --pid=""'
r '"$ADB" logcat -d -t 1 --pid="$("$ADB" shell pidof -s system_server)" | wc -l'

say "set -e and a pidof that finds nothing (the bullet 'A launch has no pid before it')"
stopped
cat > sete-plain.sh <<'EOF'
set -e
PID="$("$ADB" shell pidof -s "$PKG")"
echo "reached the line after the assignment; PID=[$PID]"
EOF
sed 's/pidof -s "$PKG")"/pidof -s "$PKG" || true)"/' sete-plain.sh > sete-true.sh
note "the sample is not running"
runblk sete-plain.sh; runblk sete-true.sh
launch "$PKG"; waitid ready > /dev/null
note "the sample is running"
runblk sete-plain.sh; runblk sete-true.sh

say "A crash between T0 and the start of a Maestro flow ('The window may not reach back to T0')"
running
cat > flow-missing.yaml <<'EOF'
appId: com.example.sampleplain
---
- launchApp
- assertVisible:
    id: "ready"
- tapOn:
    id: "no-such-id"
EOF
sed 's/^/  | /' flow-missing.yaml
r 'PID="$("$ADB" shell pidof -s "$PKG")"; echo "pid before: [$PID]"'
r "T0=\"\$(\"\$ADB\" shell \"date '+%m-%d %H:%M:%S.000'\")\"; echo \"T0=\$T0\""
r '"$ADB" shell am crash "$PKG"; sleep 3'
r '"$ADB" logcat -b crash -d -t "$T0" | grep -E "FATAL EXCEPTION|Process: "'
r "\"\$MAESTRO\" --device $SERIAL test flow-missing.yaml | grep -vE '^\s*\$|^WARNING: ' | head -n 8"
note "the read of SKILL.md and of the rehearsal, after the flow"
r '"$ADB" logcat -b crash -d -t "$T0" | grep -E "FATAL EXCEPTION|Process: "'
r '"$ADB" logcat -b crash -d -t "$T0" | wc -c'
note "the two reads of An empty read is not a live app, as cut from logging.md at the last commit"
blk $F "### An empty read is not a live app" 1 > alive.sh; runblk alive.sh
r 'echo "pid before: [$PID]; aerr_ nodes in the dump: $(nodes | grep -c aerr_)"'
r '"$ADB" logcat -d -t "$T0" | grep -cE "FATAL EXCEPTION|Fatal signal|ANR in"'
r '"$ADB" logcat -d | head -n 2 | cut -c1-120'

say "Step 3 of automation-failures.md, its block as cut, with the sample in front and after a forced stop"
running
blk $A "## 3. Something is on top of the app" 1 | sed "s/com.example.app/$PKG/; s/<serial>/$SERIAL/" > step3.sh
[ -s step3.sh ] || { echo "the step 3 block was not found; stopping"; exit 5; }
runblk step3.sh | cut -c1-160
"$ADB" shell am force-stop "$PKG"; sleep 2
note "after am force-stop of the sample"
runblk step3.sh | cut -c1-160 | head -n 14

say "The rehearsal block as cut, once, with Settings already running before run 1"
blk $F "## The example: a runtime crash, or a failed selector?" 1 > wait.yaml
blk $F "## The example: a runtime crash, or a failed selector?" 2 | sed "s/<serial>/$SERIAL/g" > block.sh
launch com.android.settings; sleep 2
r 'echo "pid of com.android.settings before the block: [$("$ADB" shell pidof -s com.android.settings)]"; top'
sed 's/^/  | /' block.sh; echo "  ---- output, without Maestro's own lines other than the failed step"
bash block.sh 2>&1 | grep -vE '^\s*$' | grep -E "^Running on|FAILED|FATAL EXCEPTION|Process: |^[0-9]+\s*$|ResumedActivity|not connected" | sed 's/^ *//' | cut -c1-170
wait
r 'echo "pid of com.android.settings now: [$("$ADB" shell pidof -s com.android.settings)] exit $?; aerr_ nodes: $(nodes | grep -c aerr_)"'
say "void Maestro starts in this script"; n=$(grep -c "void start" "$SCR/work/maestro-$PORT.log" 2>/dev/null); echo "${n:-0}"
