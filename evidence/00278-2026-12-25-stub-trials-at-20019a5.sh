#!/usr/bin/env bash
# The slider block of driving.md and the bundle block of capture.md, run against stand-ins for adb and maestro,
# at the reviewed commit and at the head. No device is used.
# Usage: bash stub-trials.sh <checkout> [reviewed-sha] [head-sha]
# Each block is read with `git show <sha>:<file>` and cut out between its code fences with awk; it is then run by
# `env -i PATH=<stand-ins>:/usr/bin:/bin bash --noprofile --norc`, so `grep` is /usr/bin/grep and nothing of the
# calling shell leaks in. The bundle block's CHECK path is rewritten to a scratch folder per case; a case that
# edits GATE or READY says so. Nothing else of either block is changed.
CK=$(cd "$1" && pwd) || exit 2
P="${2:-bd10197d1000bd137a14dbd895ef070785291320}"
H="${3:-84abde67eadba626c6817cf08b46969e18e8dae8}"
HS=skills/android-emulator-harness/references
W=$(mktemp -d /tmp/stub-trials.XXXXXX)
mkdir -p "$W/bin" "$W/fx"
sec() { printf '\n== %s ==\n' "$1"; }

cat > "$W/bin/adb" <<'S'
#!/bin/bash
# stand-in for adb: logs its arguments; logcat -c and logcat -d exit with a code from the environment
echo "adb $*" >> "$STUB_LOG"
case "$*" in
  "logcat -c") exit "${CLEAR_RC:-0}" ;;
  "logcat -d") [ -n "$DUMP_FILE" ] && cat "$DUMP_FILE"; exit "${DUMP_RC:-0}" ;;
  "exec-out screencap -p") printf '\x89PNG\r\n\x1a\n' ;;
esac
exit 0
S
cat > "$W/bin/maestro" <<'S'
#!/bin/bash
# stand-in for maestro: `hierarchy` prints a fixture file; `test` exits with a code from the environment
echo "maestro $*" >> "$STUB_LOG"
case "$1" in
  hierarchy) [ -n "$HIER_FILE" ] && cat "$HIER_FILE"; exit "${HIER_RC:-0}" ;;
  test) exit "${FLOW_RC:-0}" ;;
esac
S
chmod +x "$W/bin/adb" "$W/bin/maestro"

block() { # sha, file, heading pattern
  git -C "$CK" show "$1:$HS/$2" | awk -v pat="$3" '$0 ~ pat {f=1} f&&/^```bash/{g=1;next} g&&/^```/{exit} g'
}
for rev in "$P" "$H"; do
  block "$rev" driving.md '^### A slider' > "$W/slider-${rev:0:7}.sh"
  block "$rev" capture.md '^## One bundle per check' > "$W/bundle-${rev:0:7}.sh"
done
echo "reviewed: $(git -C "$CK" rev-parse "$P")"; echo "head:     $(git -C "$CK" rev-parse "$H")"
echo "bash: $(/bin/bash --version | head -1)"; echo "jq: $(/usr/bin/jq --version)"; echo "grep: $(/usr/bin/grep --version | head -1)"

sec '0. The four blocks as cut from the two commits (lines, sha256 of the first 16 hex digits)'
for f in slider bundle; do for rev in "$P" "$H"; do
  printf '%s at %s: %d lines, %s\n' "$f" "${rev:0:7}" "$(wc -l < "$W/$f-${rev:0:7}.sh")" "$(sha256sum < "$W/$f-${rev:0:7}.sh" | cut -c1-16)"
done; done
echo "-- the slider block at the head:"; cat "$W/slider-${H:0:7}.sh"
echo "-- the bundle block at the head:"; cat "$W/bundle-${H:0:7}.sh"

# ---------------------------------------------------------------- slider
sec '1. Slider block: hierarchy fixtures'
seek() { printf '{"attributes":{},"children":[{"attributes":{"class":"android.widget.LinearLayout","bounds":"[0,640][1080,837]"},"children":[{"attributes":{"class":"android.widget.TextView","text":"Media volume","bounds":"[189,640][1038,711]"},"children":[]},{"attributes":{"class":"android.widget.SeekBar","bounds":"%s"},"children":[]}]}]}\n' "$1"; }
seek '[189,711][1038,837]' > "$W/fx/s01-documented.json"
printf '{"attributes":{} }\n' > "$W/fx/s02-empty-attributes.json"
printf '{"attributes":{},"children":[{"attributes":{"class":"android.widget.SeekBar"},"children":[]}]}\n' > "$W/fx/s03-seekbar-no-bounds.json"
seek '' > "$W/fx/s04-bounds-empty-string.json"
seek '[0,0][0,0]' > "$W/fx/s05-bounds-all-zero.json"
seek '189,711,1038,837' > "$W/fx/s06-bounds-no-brackets.json"
seek '[-5,711][1038,837]' > "$W/fx/s07-bounds-negative.json"
seek '[1038,711][189,837]' > "$W/fx/s08-bounds-right-before-left.json"
: > "$W/fx/s09-no-output.json"
printf 'error: no devices/emulators found\n' > "$W/fx/s10-not-json.json"
seek '[189,711][1038,711]' > "$W/fx/s11-bounds-zero-height.json"
printf '{"attributes":{},"children":[{"attributes":{"class":"android.widget.SeekBar","bounds":"[189,711][1038,837]"},"children":[]},{"attributes":{"class":"android.widget.SeekBar","bounds":"[189,1000][1038,1126]"},"children":[]}]}\n' > "$W/fx/s12-two-seekbars.json"
seek '[189,711][1038,837] ' > "$W/fx/s13-bounds-trailing-space.json"
seek '[189.5,711][1038,837]' > "$W/fx/s14-bounds-decimal.json"
seek '[0,0][1080,2400]' > "$W/fx/s15-bounds-whole-screen.json"
printf '{"attributes":{},"children":[{"attributes":{"class":"android.widget.TextView","text":"Network & internet","bounds":"[189,824][625,895]"},"children":[]}]}\n' > "$W/fx/s16-no-seekbar.json"
for f in "$W"/fx/s*.json; do printf '%-34s %s\n' "$(basename "$f")" "$(head -c 400 "$f" | tr -d '\n' | sed -E 's/.*("class":"android.widget.SeekBar"[^}]*).*/... \1/')"; done

run_slider() { # rev, fixture -> "inputs=N status=S | calls | stderr"
  local log="$W/log"; : > "$log"
  env -i PATH="$W/bin:/usr/bin:/bin" STUB_LOG="$log" HIER_FILE="$2" ADB=adb MAESTRO=maestro \
    /bin/bash --noprofile --norc "$W/slider-${1:0:7}.sh" > "$W/out" 2> "$W/err"
  local rc=$?
  local n; n=$(grep -c '^adb shell input' "$log")
  printf 'inputs=%s status=%s | %s | stderr: %s' "$n" "$rc" "$(grep '^adb shell input' "$log" | sed 's/^adb shell //' | paste -sd';' -)" "$(tr '\n' ' ' < "$W/err" | sed "s#$W/##g" | cut -c1-150)"
}
sec '2. Slider block: each fixture at the reviewed commit and at the head (inputs = adb shell input calls sent)'
for f in "$W"/fx/s*.json; do
  echo "$(basename "$f" .json)"
  echo "    ${P:0:7}: $(run_slider "$P" "$f")"
  echo "    ${H:0:7}: $(run_slider "$H" "$f")"
done
sec '2b. Slider block at the head: tally'
sent=0; quiet=0; bad=0
for f in "$W"/fx/s*.json; do r=$(run_slider "$H" "$f"); case "$r" in
  "inputs=2 status=0 "*) sent=$((sent+1)); echo "sends 2 inputs, status 0: $(basename "$f" .json)";;
  "inputs=0 status=1 "*) quiet=$((quiet+1));;
  *) bad=$((bad+1)); echo "OTHER: $(basename "$f" .json): $r";; esac; done
echo "fixtures: $(ls "$W"/fx/s*.json | wc -l); two inputs and status 0: $sent; no input and status 1: $quiet; anything else: $bad"

# ---------------------------------------------------------------- bundle
sec '3. Bundle block: logcat dump fixtures'
D='12-20 17:00:01.100   600   630 I ActivityTaskManager: Displayed com.android.settings/.Settings for user 0: +305ms'
N1='12-20 17:00:00.900   600   700 I ActivityManager: Start proc 2222:com.android.settings/1000 for next-top-activity'
N2='12-20 17:00:02.000   900   900 D SettingsActivity: onResume'
printf '%s\n%s\n%s\n' "$N1" "$D" "$N2" > "$W/fx/b-clean.txt"
printf '%s\n%s\n%s\n%s\n' "$N1" "$D" '12-20 17:00:03.000  2222  2222 E AndroidRuntime: FATAL EXCEPTION: main' '12-20 17:00:03.000  2222  2222 E AndroidRuntime: Process: com.android.settings, PID: 2222' > "$W/fx/b-fatal.txt"
printf '%s\n%s\n%s\n' "$N1" "$D" '12-20 17:00:09.000   600   650 E ActivityManager: ANR in com.android.settings (com.android.settings/.Settings)' > "$W/fx/b-anr.txt"
printf '%s\n' '12-20 16:00:00.000   300   300 I lowmemorykiller: Using psi monitors for memory pressure detection' '12-20 16:00:01.000   301   301 D audio_hw: start' > "$W/fx/b-unrelated.txt"
: > "$W/fx/b-empty.txt"
printf '%s\n%s\n' "$N1" '12-20 17:00:03.000  2222  2222 E AndroidRuntime: FATAL EXCEPTION: main' > "$W/fx/b-fatal-no-ready.txt"
printf '%s\n%s\n%s\n' "$N1" "$D" '12-20 17:00:03.000  2222  2222 E MyLib  : fatal exception: caught and rethrown' > "$W/fx/b-fatal-lowercase.txt"
printf '%s\n%s\n' "$N1" '12-20 17:00:01.100   600   630 I ActivityTaskManager: Displayed com.google.android.apps.nexuslauncher/.NexusLauncherActivity for user 0: +400ms' > "$W/fx/b-other-app-displayed.txt"
{ printf '%s\n%s\n' "$N1" "$D"; printf 'bin\0ary\0bytes\n'; printf '%s\n' '12-20 17:00:03.000  2222  2222 E AndroidRuntime: FATAL EXCEPTION: main'; } > "$W/fx/b-fatal-with-nul-bytes.txt"
{ printf '%s\n%s\n' "$N1" "$D"; printf 'bin\0ary\0bytes\n'; } > "$W/fx/b-clean-with-nul-bytes.txt"
for f in "$W"/fx/b-*.txt; do printf '%-32s %d line(s), %d byte(s)\n' "$(basename "$f")" "$(wc -l < "$f")" "$(wc -c < "$f")"; done
echo "-- b-clean.txt:"; cat "$W/fx/b-clean.txt"

run_bundle() { # rev, dump fixture ("" for none), clear rc, dump rc, flow rc, sed edit ("" for none), prep ("" or "dumpdir")
  local c="$W/check"; rm -rf "$c"; local log="$W/log"; : > "$log"
  sed -e "s#^CHECK=/tmp/checks/search-opens;#CHECK=$c;#" ${6:+-e "$6"} "$W/bundle-${1:0:7}.sh" > "$W/run.sh"
  if [ "$7" = dumpdir ]; then mkdir -p "$c/logcat.txt"; fi
  env -i PATH="$W/bin:/usr/bin:/bin" STUB_LOG="$log" DUMP_FILE="$2" CLEAR_RC="$3" DUMP_RC="$4" FLOW_RC="$5" ADB=adb MAESTRO=maestro \
    /bin/bash --noprofile --norc "$W/run.sh" > "$W/out" 2> "$W/err"
  local rc=$?
  printf 'status=%s | verdict.txt: %s | gate-hits.txt lines: %s' "$rc" "$(cat "$c/verdict.txt" 2>/dev/null || echo '(not written)')" "$(wc -l < "$c/gate-hits.txt" 2>/dev/null || echo '-')"
  [ -s "$W/err" ] && printf ' | stderr: %s' "$(tr '\n' ' ' < "$W/err" | sed "s#$W/##g" | cut -c1-140)"
}
bcase() { # label, then run_bundle args after rev
  local label="$1"; shift
  echo "$label"
  echo "    ${P:0:7}: $(run_bundle "$P" "$@")"
  echo "    ${H:0:7}: $(run_bundle "$H" "$@")"
}
sec '4. Bundle block: each case at the reviewed commit and at the head'
F="$W/fx"
bcase 'b01 clean dump with the Displayed line; clear 0, dump 0, flow 0'            "$F/b-clean.txt" 0 0 0 '' ''
bcase 'b02 dump with FATAL EXCEPTION (and the Displayed line)'                     "$F/b-fatal.txt" 0 0 0 '' ''
bcase 'b03 dump with ANR in (and the Displayed line)'                              "$F/b-anr.txt" 0 0 0 '' ''
bcase 'b04 logcat -d exits 1 and writes nothing'                                   "" 0 1 0 '' ''
bcase 'b05 logcat -d exits 1 after writing a clean dump'                           "$F/b-clean.txt" 0 1 0 '' ''
bcase 'b06 dump holds only unrelated lines; dump exits 0'                          "$F/b-unrelated.txt" 0 0 0 '' ''
bcase 'b07 dump is empty; dump exits 0'                                            "$F/b-empty.txt" 0 0 0 '' ''
bcase 'b08 logcat -c exits 1; the dump is clean'                                   "$F/b-clean.txt" 1 0 0 '' ''
bcase 'b09 GATE edited to a pattern that does not compile (ends in "|MyApp(")'     "$F/b-clean.txt" 0 0 0 "s#^GATE='\\(.*\\)'#GATE='\\1|MyApp('#" ''
bcase 'b10 READY edited to the empty string (no such line at the reviewed commit)' "$F/b-clean.txt" 0 0 0 "s#^READY='[^']*'#READY=''#" ''
bcase 'b11 flow exits 1; the dump is clean'                                        "$F/b-clean.txt" 0 0 1 '' ''
bcase 'b12 FATAL EXCEPTION and no Displayed line'                                  "$F/b-fatal-no-ready.txt" 0 0 0 '' ''
bcase 'b13 "fatal exception" in lower case'                                        "$F/b-fatal-lowercase.txt" 0 0 0 '' ''
bcase 'b14 only another app has a Displayed line'                                  "$F/b-other-app-displayed.txt" 0 0 0 '' ''
bcase 'b15 the dump cannot be written (logcat.txt is a directory)'                 "$F/b-clean.txt" 0 0 0 '' dumpdir
bcase 'b16 FATAL EXCEPTION in a dump that also holds NUL bytes'                    "$F/b-fatal-with-nul-bytes.txt" 0 0 0 '' ''
bcase 'b17 clean dump with the Displayed line that also holds NUL bytes'           "$F/b-clean-with-nul-bytes.txt" 0 0 0 '' ''
bcase 'b18 clear 1, dump 1, flow 1 together'                                       "" 1 1 1 '' ''
bcase 'b19 flow exits 1 and the dump has FATAL EXCEPTION'                          "$F/b-fatal.txt" 0 0 1 '' ''

sec '4b. Bundle block at the head: tally'
pass=0; fail=0
tally() { local r; r=$(run_bundle "$H" "$@"); case "$r" in "status=0 | verdict.txt: flow exit: 0; logcat gate: pass |"*) pass=$((pass+1));; "status=1 |"*) fail=$((fail+1));; *) echo "OTHER: $r";; esac; }
tally "$F/b-clean.txt" 0 0 0 '' ''; tally "$F/b-fatal.txt" 0 0 0 '' ''; tally "$F/b-anr.txt" 0 0 0 '' ''; tally "" 0 1 0 '' ''; tally "$F/b-clean.txt" 0 1 0 '' ''
tally "$F/b-unrelated.txt" 0 0 0 '' ''; tally "$F/b-empty.txt" 0 0 0 '' ''; tally "$F/b-clean.txt" 1 0 0 '' ''; tally "$F/b-clean.txt" 0 0 0 "s#^GATE='\\(.*\\)'#GATE='\\1|MyApp('#" ''
tally "$F/b-clean.txt" 0 0 0 "s#^READY='[^']*'#READY=''#" ''; tally "$F/b-clean.txt" 0 0 1 '' ''; tally "$F/b-fatal-no-ready.txt" 0 0 0 '' ''; tally "$F/b-fatal-lowercase.txt" 0 0 0 '' ''
tally "$F/b-other-app-displayed.txt" 0 0 0 '' ''; tally "$F/b-clean.txt" 0 0 0 '' dumpdir; tally "$F/b-fatal-with-nul-bytes.txt" 0 0 0 '' ''; tally "$F/b-clean-with-nul-bytes.txt" 0 0 0 '' ''
tally "" 1 1 1 '' ''; tally "$F/b-fatal.txt" 0 0 1 '' ''
echo "cases: 19; status 0 with gate pass: $pass; status 1: $fail"

sec '5. grep exit statuses the gate rests on (/usr/bin/grep)'
/usr/bin/grep --help | /usr/bin/grep -n -i 'exit status'
/usr/bin/grep -iE 'FATAL EXCEPTION|ANR in|UnsatisfiedLink' "$F/b-clean.txt" > /dev/null 2>&1; echo "no line selected: exit $?"
/usr/bin/grep -iE 'FATAL EXCEPTION|ANR in|UnsatisfiedLink' "$F/b-fatal.txt" > /dev/null 2>&1; echo "a line selected: exit $?"
/usr/bin/grep -iE 'FATAL EXCEPTION|MyApp(' "$F/b-clean.txt" > /dev/null 2>&1; echo "pattern that does not compile: exit $?"
/usr/bin/grep -iE 'FATAL EXCEPTION' "$F/never-written.txt" > /dev/null 2>&1; echo "file that was never written: exit $?"
/usr/bin/grep -qF -- '' "$F/b-unrelated.txt"; echo "grep -qF -- '' on a file of unrelated lines: exit $? (an empty READY matches every line, which is why the block tests -z first)"
echo "-- the ready search uses -q, and the help text above says 2 on an error only when -q is not given; observed with -q:"
/usr/bin/grep -qF -- 'Displayed com.android.settings/' "$F/never-written.txt" 2> /dev/null; echo "grep -qF on a file that was never written: exit $?"
mkdir "$F/a-directory"; /usr/bin/grep -qF -- 'Displayed com.android.settings/' "$F/a-directory" 2> /dev/null; echo "grep -qF on a directory: exit $?"
/usr/bin/grep -qF -- 'Displayed com.android.settings/' "$F/b-clean.txt" "$F/never-written.txt" 2> /dev/null; echo "grep -qF over a file holding the line and a file that was never written: exit $? (the block searches one file)"
rm -r "$W/bin" "$W/fx"; rm -f "$W"/*.sh "$W/log" "$W/out" "$W/err"
