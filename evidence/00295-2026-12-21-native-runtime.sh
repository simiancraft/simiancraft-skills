#!/usr/bin/env bash
# Runtime layer on one emulator: the scoped read of references/logging.md and the four classifying
# reads of references/runtime-failures.md, cut from the files at the commit and run from a script
# file around one induced failure at a time.
# Usage: native-runtime.sh <checkout> <commit> <scratch> <port> <release apk> <debug apk>
export LANE=$1 HEAD=$2 SCR=$3 PORT=$4; REL=$5 DBG=$6
export LIB="$(dirname "$(readlink -f "$0")")/00295-2026-12-21-lib.sh"; . "$LIB"
W=$SCR/work/native-$PORT; mkdir -p "$W"; cd "$W" || exit 2
header "Runtime failures: scoped logcat and the four classifying reads, one induced failure per case"
echo "# Each case is one bash file: the 'Scope logcat to the reproduction' block with its reproduce comment replaced by"
echo "# 'bash repro-<case>.sh', then the 'Read the window' block, then the 'Classify with four reads' block, then extra reads"
echo "# of mine under a comment line. Lines are cut at 220 characters."
booted || { echo "emulator never booted"; exit 3; }
export PKG=$SAMPLE
F=$T/references/logging.md; R=$T/references/runtime-failures.md

say "installed help for the options the references use (the logcat page does not list all of them)"
r '"$ADB" logcat --help 2>&1 | grep -nE "^ +(-b|-c|-d|-t|-T|--pid|-s|-e|-g|-v)[ ,=<]|filterspec|crash" | cut -c1-170'
r '"$ADB" shell am help 2>&1 | grep -n -A1 "^ *crash "'
r '"$ADB" shell pidof --help 2>&1 | head -n 6'
r '$HOME/Android/Sdk/platform-tools/adb help 2>&1 | grep -nE "bugreport|^ -s SERIAL" | cut -c1-160'
r '"$ADB" logcat -g'

blk $F "## Scope logcat to the reproduction" 1 | sed "s/com.example.app/$PKG/" > scope.sh
blk $F "## Read the window" 1 > readwin.sh
blk $R "## Classify with four reads" 1 > four.sh
grep -q "^# \.\.\. reproduce" scope.sh || { echo "the scope block has no reproduce line; stopping"; exit 4; }

runcase() { # runcase <name>: needs repro-<name>.sh, optional extra-<name>.sh
  local n=$1
  { sed "s|^# \.\.\. reproduce.*|bash repro-$n.sh      # the reproduction, shown above|" scope.sh; echo
    cat readwin.sh; echo; cat four.sh
    if [ -f "extra-$n.sh" ]; then echo; echo '# ---- extra reads, not from the references'; echo '. "$LIB"'; cat "extra-$n.sh"; fi
  } > "case-$n.sh"
  say "case $n: the reproduction"; sed 's/^/  > /' "repro-$n.sh"
  say "case $n: the reads"
  runblk "case-$n.sh" | cut -c1-220
  cp window.log "window-$n.log"; cp crash.log "crash-$n.log"
}
fresh() { "$ADB" shell am force-stop "$PKG"; launch "$PKG"; }
common='echo "pidof after: [$("$ADB" shell pidof -s "$PKG")] exit $?"; echo "pid before: [$PID]"; top
echo "FATAL EXCEPTION lines in the window: $(grep -c "FATAL EXCEPTION" window.log); crash.log bytes: $(wc -c < crash.log)"
echo "lines matching the harness gate pattern: $(grep -cE "FATAL EXCEPTION|ANR in|refcount < 1|UnsatisfiedLink" window.log)"
grep -E "Force finishing activity|has died|Showing crash dialog|Tombstone written" window.log | cut -c1-170'

say "release build installed"
r '"$ADB" install -r "$REL" 2>&1 | tail -n 1'

# ---- 1 an uncaught JavaScript error, release build (the SKILL.md table's runtime row)
fresh; waitid ready
cat > repro-js-release.sh <<'EOF'
. "$LIB"; tapid throw-js; sleep 4      # tap the button whose handler throws
EOF
echo "$common" > extra-js-release.sh
echo 'grep -E "JavascriptException|onPress@" crash.log | head -n 3' >> extra-js-release.sh
runcase js-release
sleep 62

# ---- 2 a missing native module, release build
fresh; waitid ready
cat > repro-missing-module.sh <<'EOF'
. "$LIB"; tapid missing-module; sleep 4
EOF
echo 'echo "pidof after: [$("$ADB" shell pidof -s "$PKG")] exit $?"; grep -E "JavascriptException|TurboModuleRegistry|could not be found" crash.log | head -n 3' > extra-missing-module.sh
runcase missing-module
sleep 62

# ---- 3 console.error and console.log, release build, and React Native's documented filter
"$ADB" shell am force-stop "$PKG"
cat > repro-console.sh <<'EOF'
. "$LIB"; launch "$PKG"; waitid ready; tapid console-error; sleep 2      # the window includes the launch
EOF
cat > extra-console.sh <<'EOF'
echo "pidof after: [$("$ADB" shell pidof -s "$PKG")] exit $?"
grep -E "ReactNativeJS" window.log
echo "the filter React Native documents, over the same window:"
"$ADB" logcat -d -t "$T0" "*:S" ReactNative:V ReactNativeJS:V
echo "lines tagged unknown:ReactNative in the window: $(grep -c "unknown:ReactNative" window.log); distinct tags holding ReactNative:"
grep -oE " [VDIWEF] [A-Za-z:.]*ReactNative[A-Za-z]*" window.log | sort | uniq -c
EOF
runcase console

# ---- 4 an uncaught exception sent by the activity manager
fresh; waitid ready
cat > repro-am-crash.sh <<'EOF'
"$ADB" shell am crash "$PKG"; sleep 4
EOF
echo "$common" > extra-am-crash.sh
runcase am-crash

# ---- 5 a second crash within a minute: the system's dialog
fresh; waitid ready
cat > repro-second-crash.sh <<'EOF'
"$ADB" shell am crash "$PKG"; sleep 4
EOF
cat > extra-second-crash.sh <<EOF
$common
echo "dialog nodes:"; nodes | grep -E "aerr_|keeps stopping"
echo "relaunch, then the foreground read and the dump:"; launch "\$PKG"; sleep 3; top
nodes | cut -c1-150
EOF
runcase second-crash
say "with the dialog up: the step 3 reads of automation-failures.md"
blk $T/references/automation-failures.md "## 3. Something is on top of the app" 1 | sed "s/<serial>/$SERIAL/" > ontop.sh
runblk ontop.sh | cut -c1-200
say "clear it by its text, as 'The system's dialogs' says"
printf 'appId: %s\n---\n- tapOn: "Close app"\n' "$PKG" > close.yaml; sed 's/^/  | /' close.yaml
r '"$MAESTRO" --device $SERIAL test close.yaml --debug-output ./dbg-close --flatten-debug-output | grep -E "COMPLETED|FAILED|not found"'
r 'nodes | grep -c aerr_; top'
sleep 62

# ---- debug build: run-as needs a debuggable package
say "debug build installed (it asks Metro at 10.0.2.2:46233; no Metro is running for this emulator)"
r '"$ADB" install -r "$DBG" 2>&1 | tail -n 1'

# ---- 6 a native crash: a signal sent to the app's own process
fresh; sleep 6
cat > repro-native.sh <<'EOF'
"$ADB" shell run-as "$PKG" kill -SEGV "$("$ADB" shell pidof -s "$PKG")"; sleep 7
EOF
cat > extra-native.sh <<EOF
$common
echo "lines of the DEBUG block in the --pid read: \$("\$ADB" logcat -d -t "\$T0" --pid="\$PID" | grep -c " F DEBUG ")  in the whole window: \$(grep -c " F DEBUG " window.log)"
echo "Fatal signal lines in the --pid read: \$("\$ADB" logcat -d -t "\$T0" --pid="\$PID" | grep -c "Fatal signal")"
grep -E " F DEBUG .*(backtrace:|#0[0-2] pc)" window.log | head -n 4
EOF
runcase native
sleep 62

# ---- 7 an ANR: the process stopped, then a tap
fresh; sleep 6
cat > repro-anr.sh <<'EOF'
"$ADB" shell run-as "$PKG" kill -STOP "$("$ADB" shell pidof -s "$PKG")"
echo "tap sent at $("$ADB" shell "date '+%m-%d %H:%M:%S.%N'" | cut -c1-18)"; "$ADB" shell input tap 540 1200
sleep 28
EOF
cat > extra-anr.sh <<'EOF'
echo "pidof after: [$("$ADB" shell pidof -s "$PKG")] exit $?; pid before: [$PID]"; top
echo "crash.log bytes: $(wc -c < crash.log); ANR lines in the --pid read: $("$ADB" logcat -d -t "$T0" --pid="$PID" | grep -c "ANR in")"
grep -E "WindowManager: ANR in Window|ActivityManager: ANR in|Dumping to /data/anr|Reason: " window.log | cut -c1-200
echo "dialog nodes:"; nodes | grep -E "aerr_|responding"
F1="$(grep -oE "/data/anr/anr_[0-9_:.-]+" window.log | head -n 1)"; echo "trace file named in the log: $F1"
"$ADB" shell head -n 1 "$F1"; "$ADB" shell ls /data/tombstones
EOF
runcase anr
"$ADB" shell run-as "$PKG" kill -CONT "$("$ADB" shell pidof -s "$PKG")" 2>/dev/null

say "the bug report block (logging.md, 'ANR traces, tombstones, and the bug report')"
blk $F "## ANR traces, tombstones, and the bug report" 1 > bug.sh
s=$SECONDS; runblk bug.sh | cut -c1-200; echo "  (took $((SECONDS - s)) s)"
r 'unzip -p bug.zip "FS/data/anr/anr_*" 2>/dev/null | grep -m 2 "Cmd line:"'
r 'unzip -p bug.zip FS/data/tombstones/tombstone_00 2>/dev/null | head -n 12 | grep -E "\*\*\* \*\*\*|>>> .* <<<|Cmdline" | cut -c1-160'
r 'unzip -l bug.zip | grep -oE "bugreport-[^ ]+\.txt" | sed -E "s/[0-9]{4}-[0-9]{2}-[0-9]{2}-[0-9-]+/<date>/"'
say "void Maestro starts in this script"; grep -c "void start" "$SCR/work/maestro-$PORT.log" 2>/dev/null || echo 0
