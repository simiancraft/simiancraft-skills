#!/usr/bin/env bash
# How often does the Power block of skills/android-emulator-harness/references/emulator-ui.md (its
# second fenced bash block: press, read, press, read) print what its comments say, `Dozing` (or
# `Asleep`) and then `Awake`, when it is run as written on an emulator booted with -no-window?
# This variant of 00281-2026-12-20-power-press-spacing.sh repeats, on another AVD, the 0.15 second pause
# at which that probe saw the second Power press dropped, and sets beside it the key events that do
# not toggle (KEYCODE_SLEEP and KEYCODE_WAKEUP).
#
# Usage (inside a clone of the repository; needs an Android SDK with the API 34 google_apis x86_64
# image and KVM):
#   bash 00281-2026-12-20-power-key-pairs.sh <commit> [console-port]
#
# The block is read out of the file with `git show <commit>:<file>` and run as it stands. It creates
# one AVD in a temporary directory, boots it, stops it by its own serial, and removes the directory.
# It installs nothing into the SDK and addresses no other device. In the output the temporary
# directory prints as <work>, the clone as <checkout>, the SDK as <sdk>, and the home directory as
# <home>.
set -u
SHA="$1"; PORT="${2:-5598}"
REPO="$(pwd)"; SDKREAL="$(readlink -f "${ANDROID_HOME:-$HOME/Android/Sdk}")"
H=skills/android-emulator-harness
DOC="$H/references/emulator-ui.md"
AVD=uipairs
WORK="$(mktemp -d /tmp/emu-ui-pairs.XXXXXX)"
mkdir -p "$WORK/avd" "$WORK/cwd"

block() { git -C "$REPO" show "$SHA:$H/$1" | awk -v want="$2" '
    /^ *```bash$/ { n++; inside = 1; next }
    /^ *```$/     { inside = 0 }
    inside && n == want { print }'; }
say()  { printf '\n### %s\n' "$*"; }
note() { printf '%s\n' "$*"; }
text() { git -C "$REPO" show "$SHA:$DOC" | grep -n -F -- "$1" | sed 's/^/  emulator-ui.md:/'; }
run()  { printf '$ %s\n' "$1"; eval "$1" 2>&1; local rc=$?; printf '[exit %s]\n' "$rc"; return 0; }
wake()  { "$ADB" shell dumpsys power | grep -m1 -o "mWakefulness=[A-Za-z]*" | sed 's/mWakefulness=//'; }
focus() { "$ADB" shell dumpsys window 2>/dev/null | grep -m1 -o "mCurrentFocus=.*" | grep -o -E "[A-Za-z.]+/[A-Za-z.]+|NotificationShade|null" | head -1; }
now()   { date +%s%N; }
settle() { # leave the device Awake, on the home screen, and untouched for eight seconds
  local v; v=$(wake)
  if [ "$v" != Awake ]; then sleep 3; "$ADB" shell input keyevent KEYCODE_WAKEUP; sleep 2; fi
  "$ADB" shell input keyevent KEYCODE_HOME; sleep 8; }
verdict() { # verdict <first read> <second read>: does the pair match the block's comments?
  if [ "$1" != Awake ] && [ "$2" = Awake ]; then echo "as the comments say"; else echo "NOT as the comments say"; fi; }

{
say "0. what this runs against"
note "commit under proof: $SHA"
note "host: $(. /etc/os-release && echo "$PRETTY_NAME"), $(uname -m); $(date -u +%FT%TZ)"
note "the block and the sentences about it:"
git -C "$REPO" show "$SHA:$DOC" | grep -n -A3 -F '$ADB shell input keyevent KEYCODE_POWER' | head -4 | sed 's/^/  emulator-ui.md:/'
text 'every read taken'
text 'within a second; the second press read'

say "1. the harness variable block, then create and boot by references/lifecycle.md (AVD name, port, and log path swapped)"
eval "$(block references/prerequisites.md 1)"
run '"$EMU" -version | head -1'
export ANDROID_AVD_HOME="$WORK/avd" ANDROID_SERIAL="emulator-$PORT"
unset DISPLAY WAYLAND_DISPLAY
note "DEPARTURE: ANDROID_AVD_HOME=<work>/avd and ANDROID_SERIAL=emulator-$PORT, so the AVD is disposable and every"
note "           adb call addresses this one emulator. DISPLAY and WAYLAND_DISPLAY are unset."
CREATE="$(block references/lifecycle.md 1 | grep AVDMGR | grep -v '^#' | sed "s/-n harness/-n $AVD/")"
eval "$CREATE" > /dev/null 2>&1
BOOT="$(block references/lifecycle.md 2 | sed -e "s/-avd harness/-avd $AVD/" -e "s/-port 5554/-port $PORT/" -e "s#/tmp/emulator.log#$WORK/emulator.log#")"
cd "$WORK/cwd" || exit 2
eval "$BOOT"
eval "$(block references/lifecycle.md 3)"
run '"$ADB" shell getprop sys.boot_completed'
run '"$ADB" emu avd windowtype'
note "emulators attached to this host's adb server while this ran (count): $("$ADB" devices | grep -c "^emulator-")"
BLOCK="$(block references/emulator-ui.md 2)"
L1="$(printf '%s\n' "$BLOCK" | sed -n 1p)"; L2="$(printf '%s\n' "$BLOCK" | sed -n 2p)"
L3="$(printf '%s\n' "$BLOCK" | sed -n 3p)"; L4="$(printf '%s\n' "$BLOCK" | sed -n 4p)"

say "2. two key events 0.15 seconds apart, ten runs for each pair (a second AVD; the pairs are not in the file)"
note "each run: make the device Awake if it is not (KEYCODE_WAKEUP), leave it five seconds, send the first key event,"
note "wait 0.15 seconds, read, send the second key event, and read at once and again three seconds later."
for pair in "KEYCODE_POWER KEYCODE_POWER" "KEYCODE_SLEEP KEYCODE_WAKEUP" "KEYCODE_POWER KEYCODE_WAKEUP" "KEYCODE_POWER KEYCODE_POWER"; do
  set -- $pair; ok=0; line=""
  for n in $(seq 1 10); do
    [ "$(wake)" = Awake ] || "$ADB" shell input keyevent KEYCODE_WAKEUP
    sleep 5
    "$ADB" shell input keyevent "$1"; t1=$(now); sleep 0.15; mid=$(wake)
    t2=$(now); "$ADB" shell input keyevent "$2"; b=$(wake)
    sleep 3; later=$(wake)
    [ "$later" = Awake ] && ok=$((ok + 1))
    line="$line $mid>$b>$later(+$(( (t2 - t1) / 1000000 ))ms)"
  done
  note "    $1, then $2: the device was Awake three seconds later in $ok of 10"
  note "        read before the second key event > read at once after it > three seconds later (when the second was sent, after the first returned):"
  note "       $line"
done

say "5. teardown by this run's serial"
settle
run '"$ADB" -s emulator-'"$PORT"' emu kill'
sleep 6
note "this run's serial in adb devices afterwards (count): $("$ADB" devices | grep -c "^emulator-$PORT")"
cd / ; rm -rf "$WORK"
note "temporary directory removed: $([ -e "$WORK" ] && echo no || echo yes)"
} 2>&1 | sed -u -e "s#$SDKREAL#<sdk>#g" -e "s#$WORK#<work>#g" -e "s#$REPO#<checkout>#g" -e "s#$HOME#<home>#g"
