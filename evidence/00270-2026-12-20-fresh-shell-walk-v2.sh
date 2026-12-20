#!/usr/bin/env bash
# Follow references/prerequisites.md and references/lifecycle.md of android-emulator-harness, as
# written at a given commit, from a shell with an empty environment: preflight, a disposable AVD,
# a headless boot, the readiness gate, a targeted teardown, and removal of the AVD.
#
# Usage (inside a clone of the repository; needs a prepared host: Android SDK, JDK 17, Maestro, KVM):
#   env -i HOME="$HOME" USER="$USER" PATH=/usr/bin:/bin bash --noprofile --norc 00270-2026-12-20-fresh-shell-walk-v2.sh <commit>
#
# Version 2 of 00270-2026-12-20-fresh-shell-walk.sh, for a host where other devices are attached to
# adb before the walk starts. Three differences:
#   - When another device is attached, the walk follows the rule in lifecycle.md's -port bullet
#     ("pass -s emulator-<port> to every adb call when more than one device is attached"): it adds
#     -s emulator-5554 to each adb call of the readiness block and of its own checks in steps 6 and 7.
#     Each place says "RULE APPLIED". With no other device attached it runs the block as written.
#   - It reports the try on which the readiness loop ended.
#   - Emulator processes are listed one per line at every step, with the AVD name shown only for the
#     two AVDs this walk creates.
#
# The fenced bash blocks are read out of the two files with `git show <commit>:<file>` and run as
# they stand. Where this script departs from the text it says so on a line starting "DEPARTURE".
# It writes only into a temporary directory, which it removes, and /tmp/emulator.log, which the
# documented boot line names and which it removes too. It never installs or updates an SDK package.
set -u
SHA="$1"
DOCS=skills/android-emulator-harness/references
B_PORT="${B_PORT:-5582}"

block() { # block <file> <n>: the n-th fenced bash block of the file at the commit
  git show "$SHA:$DOCS/$1" | awk -v want="$2" '
    /^```bash$/ { n++; inside = 1; next }
    /^```$/     { inside = 0 }
    inside && n == want { print }'
}
say()  { printf '\n### %s\n' "$*"; }
note() { printf '%s\n' "$*"; }
run()  { printf '$ %s\n' "$1"; eval "$1"; }             # one documented line, echoed then run
runblock() { printf '%s\n' "$1" | sed 's/^/| /'; eval "$1"; }  # a documented block, shown then run
now()  { date +%s; }

say "0. the shell this starts from"
note "commit under proof: $SHA"
note "environment variables set on entry: $(env | cut -d= -f1 | sort | tr '\n' ' ')"
note "PATH=$PATH"
note "host: $(. /etc/os-release && echo "$PRETTY_NAME"), $(uname -m)"

say "1. prerequisites.md, block 1 (Resolve the binaries), run as written"
runblock "$(block prerequisites.md 1)"
for v in SDK EMU ADB CLT SDKMGR AVDMGR MAESTRO; do
  if [ -e "${!v}" ]; then state=present; else state=MISSING; fi
  note "$v=${!v}  ($state)"
done
note "JAVA_HOME=$JAVA_HOME"

say "2. prerequisites.md, block 2 (The checks), each line run as written"
while IFS= read -r line; do
  [ -n "$line" ] && run "$line"
done <<EOF
$(block prerequisites.md 2)
EOF
note "versions: emulator $(sed -n 's/^Pkg.Revision=//p' "$SDK/emulator/source.properties"), platform-tools $(sed -n 's/^Pkg.Revision=//p' "$SDK/platform-tools/source.properties"), cmdline-tools $(sed -n 's/^Pkg.Revision=//p' "$CLT/../source.properties")"

say "3. prerequisites.md, KVM access: the facts the section tells the reader to look at"
run 'ls -l /dev/kvm | cut -d" " -f1,3,4'
run 'id -nG | tr " " "\n" | grep -x kvm'
run 'command -v sg'

# Ports this run will bind. Stop before touching anything if another emulator holds them.
for port in 5554 5555 "$B_PORT" "$((B_PORT + 1))"; do
  if (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null; then
    note "ABORT: port $port is already in use on this host; nothing was started"; exit 3
  fi
done
if [ -e /tmp/emulator.log ]; then note "ABORT: /tmp/emulator.log already exists; nothing was started"; exit 3; fi
OTHERS="$("$ADB" devices | awk 'NR > 1 && NF >= 2' | wc -l)"
S=""
if [ "$OTHERS" -gt 0 ]; then S="-s emulator-5554 "; fi
note "devices attached to adb before this walk starts anything: $OTHERS"

say "4. lifecycle.md, block 1 (Create an AVD)"
WORK="$(mktemp -d)"
export ANDROID_AVD_HOME="$WORK/avd"; mkdir -p "$ANDROID_AVD_HOME"
note "DEPARTURE: ANDROID_AVD_HOME is set to a new temporary directory, so the AVDs are disposable and"
note "           nothing is written to the default AVD directory. The text does not set it."
CREATE="$(block lifecycle.md 1)"
printf '%s\n' "$CREATE" | sed 's/^/| /'
note "DEPARTURE: line 1 of that block (the sdkmanager install) is not run: it would install or update"
note "           packages in an SDK this host shares. The packages it names are already installed:"
run '"$SDKMGR" --list_installed 2>/dev/null | grep -E "system-images/android-34/google_apis/x86_64 |platforms/android-34 "'
run '"$AVDMGR" list device -c | grep -x pixel_6'
note "lines 2 and 3 of the block, run as written:"
runblock "$(printf '%s\n' "$CREATE" | sed -n '2,3p')"
note "a second AVD, harness_b, from the same line with only the name changed (for the teardown check in step 9):"
runblock "$(printf '%s\n' "$CREATE" | sed -n '3p' | sed 's/-n harness /-n harness_b /')"
run '"$EMU" -list-avds'

cleanup() {
  for s in emulator-5554 "emulator-$B_PORT"; do
    if "$ADB" devices | grep -q "^$s"; then "$ADB" -s "$s" emu kill >/dev/null 2>&1; fi
  done
  rm -rf "$WORK"; rm -f /tmp/emulator.log
}
trap cleanup EXIT

say "5. lifecycle.md, block 2 (Boot headless under KVM), run as written"
T0=$(now)
runblock "$(block lifecycle.md 2)"

say "6. lifecycle.md, block 3 (Wait for readiness), run as written"
WAIT="$(block lifecycle.md 3)"
printf '%s\n' "$WAIT" | sed 's/^/| /'
if [ -n "$S" ]; then
  note "RULE APPLIED: $OTHERS other device(s) are attached, so, as the -port bullet of the same file says,"
  note "              every adb call below carries -s emulator-5554. The block then reads:"
  WAIT="$(printf '%s\n' "$WAIT" | sed 's/\$ADB /$ADB -s emulator-5554 /g')"
  printf '%s\n' "$WAIT" | sed 's/^/| /'
fi
note "the first line alone, then what the property reads the moment adb reports the device:"
run "$(printf '%s\n' "$WAIT" | sed -n '1p')"
note "seconds from the boot line to wait-for-device returning: $(( $(now) - T0 ))"
run "\$ADB ${S}get-state"
note "sys.boot_completed right now: '$($ADB $S shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')'  (empty or 0 means Android is still booting)"
note "the whole block:"
eval "$WAIT"
note "the loop ended on try $i of 48"
note "seconds from the boot line to the end of the block: $(( $(now) - T0 ))"
run "\$ADB ${S}shell getprop sys.boot_completed"
run "\$ADB ${S}shell settings get global window_animation_scale"
run "\$ADB ${S}shell settings get global transition_animation_scale"
run "\$ADB ${S}shell settings get global animator_duration_scale"
run '$ADB devices'

say "7. lifecycle.md, the -gpu bullet: what the documented mode name selects on this emulator"
run "\$ADB ${S}shell dumpsys SurfaceFlinger | grep -m1 \"GLES:\""
run 'grep -m3 -E "gles_mode_selected|Graphics backend|GPU mode|-gpu" /tmp/emulator.log | cut -c1-200'
run 'grep -m1 -i "boot completed" /tmp/emulator.log | cut -c1-200'

say "8. a second emulator: no sg wrapper, -gpu swiftshader, -port $B_PORT"
note "This exercises three things the text says: the first substitute under KVM access (drop the wrapper"
note "when id -nG already lists kvm), the mode name that -help-gpu lists on emulator 37, and a console"
note "port other than 5554 with -s emulator-<port> on every adb call."
T1=$(now)
BOOT_B="nohup \$EMU -avd harness_b -no-window -no-audio -no-boot-anim -no-snapshot -gpu swiftshader -accel on -port $B_PORT > \$WORK/emulator-b.log 2>&1 &"
run "$BOOT_B"
run "\$ADB -s emulator-$B_PORT wait-for-device"
tries=0
for i in $(seq 1 48); do
  tries=$i
  [ "$($ADB -s "emulator-$B_PORT" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = "1" ] && break; sleep 5
done
note "the readiness loop with -s emulator-$B_PORT: sys.boot_completed read 1 on try $tries of 48, $(( $(now) - T1 )) seconds after the boot line"
run "\$ADB -s emulator-$B_PORT shell getprop sys.boot_completed"
run "\$ADB -s emulator-$B_PORT shell dumpsys SurfaceFlinger | grep -m1 \"GLES:\""
run 'grep -m1 -E "gles_mode_selected" "$WORK/emulator-b.log" | cut -c1-200'

procs() { # one line per emulator process on the host; the AVD name is shown only for this walk's own two
  ps -eo pid=,comm=,args= | awk '$2 ~ /^qemu-system/ {
    avd = "?"; port = "?"
    for (i = 3; i <= NF; i++) { if ($i == "-avd") avd = $(i + 1); if ($i == "-port") port = $(i + 1) }
    if (avd == "harness" || avd == "harness_b") printf "pid %s  -avd %s  -port %s\n", $1, avd, port
    else printf "pid %s  -avd (an AVD this walk did not create)  -port %s\n", $1, port
  }' | sort -k6
}
say "9. lifecycle.md, block 4 (Teardown), run as written, with two emulators up"
run '$ADB devices'
note "emulator processes on this host:"; procs
runblock "$(block lifecycle.md 4)"
for i in $(seq 1 30); do "$ADB" devices | grep -q '^emulator-5554' || break; sleep 1; done
note "after the kill (waited ${i}s for the serial to leave the list):"
run '$ADB devices'
note "emulator processes on this host:"; procs
note "the other emulator still answers: sys.boot_completed = $($ADB -s "emulator-$B_PORT" shell getprop sys.boot_completed | tr -d '\r')"

say "10. the same teardown for the second emulator, then neither of this walk's emulators is left"
run "\$ADB -s emulator-$B_PORT emu kill"
for i in $(seq 1 30); do "$ADB" devices | grep -q "^emulator-$B_PORT" || break; sleep 1; done
sleep 2
run '$ADB devices'
note "emulator processes on this host:"; procs
note "of those, started by this walk: $(procs | grep -c -E -- '-avd harness(_b)? ')"

say "11. lifecycle.md, Teardown: delete the AVD that should not outlive the run"
run '"$AVDMGR" delete avd -n harness'; echo
run '"$AVDMGR" delete avd -n harness_b'; echo
note "AVDs left in the temporary AVD directory: $("$EMU" -list-avds | wc -l)"
trap - EXIT
cleanup
if [ -e "$WORK" ]; then left=present; else left=removed; fi
note "temporary directory: $left;  /tmp/emulator.log: $([ -e /tmp/emulator.log ] && echo present || echo removed)"
say "end of walk"
