#!/usr/bin/env bash
# What do the Power block of skills/android-emulator-harness/references/emulator-ui.md (its second
# fenced bash block, which at a1a1261 has a `sleep 1` before its second press) and the two paragraphs
# after its wait block ("Power presses sent close together can be dropped" and the one on KEYCODE_SLEEP
# and KEYCODE_WAKEUP) say, and what does an emulator booted with -no-window do?
#
# Usage (inside a clone of the repository; needs an Android SDK with the google_apis images and KVM):
#   bash 00281-2026-12-20-power-timing-v3.sh <commit> <scale: 0|1> <parts> [console-port] [api: 30|34|36]
#
# <parts> is a string of letters, run in the order given:
#   B  the block as the file has it: from a settled Awake state, twice with nothing between the two
#      runs, and in a row with one second between runs
#   A  how long after a Power press `Asleep` is first read
#   S  two Power presses with a pause between them (no read between): is the second taken?
#   T  a Power press sent a pause after the press that woke the device: is it taken?
#   K  KEYCODE_SLEEP and KEYCODE_WAKEUP: on a device already in that state, and in pairs
#
# The blocks are read out of the files with `git show <commit>:<file>` and run as they stand. The
# script creates one AVD in a temporary directory, boots it by references/lifecycle.md (which sets
# the three animation scales to 0), stops it by its own serial, and removes the directory. With
# <scale> 1 it then sets the three animation scales back to 1, the image's default, before any
# press. It installs nothing into the SDK and addresses no other device. In the output the
# temporary directory prints as <work>, the clone as <checkout>, the SDK as <sdk>, and the home
# directory as <home>. Times are from bash's EPOCHREALTIME; a pause is measured from the moment the
# earlier `adb shell input keyevent` returned to the moment just before the next one is started.
set -u
SHA="$1"; SCALE="$2"; PARTS="$3"; PORT="${4:-5610}"; API="${5:-34}"
REPO="$(pwd)"; SDKREAL="$(readlink -f "${ANDROID_HOME:-$HOME/Android/Sdk}")"
H=skills/android-emulator-harness
DOC="$H/references/emulator-ui.md"
AVD="uitiming$API"
case "$API" in 30) IMG="system-images;android-30;google_apis;x86" ;; *) IMG="system-images;android-$API;google_apis;x86_64" ;; esac
WORK="$(mktemp -d /tmp/emu-ui-timing.XXXXXX)"
mkdir -p "$WORK/avd" "$WORK/cwd"

block() { git -C "$REPO" show "$SHA:$H/$1" | awk -v want="$2" '
    /^ *```bash$/ { n++; inside = 1; next }
    /^ *```$/     { inside = 0 }
    inside && n == want { print }'; }
say()  { printf '\n### %s\n' "$*"; }
note() { printf '%s\n' "$*"; }
run()  { printf '$ %s\n' "$1"; eval "$1" 2>&1; local rc=$?; printf '[exit %s]\n' "$rc"; return 0; }
wake() { "$ADB" shell dumpsys power | grep -m1 -o "mWakefulness=[A-Za-z]*" | sed 's/mWakefulness=//'; }
key()  { "$ADB" shell input keyevent "$1"; }
ms()   { local t=$EPOCHREALTIME; t=${t/[.,]/}; echo $(( t / 1000 )); }
pause() { [ "$1" = 0 ] || sleep "$1"; }
settle() { # leave the device Awake and untouched for three seconds
  local n=0
  while [ "$(wake)" != Awake ] && [ $n -lt 5 ]; do sleep 1.5; key KEYCODE_WAKEUP; sleep 1.5; n=$((n + 1)); done
  sleep 3; }
vals() { grep -o "mWakefulness=[A-Za-z]*" | sed 's/mWakefulness=//' | tr '\n' ' ' | sed 's/ $//'; }

{
say "0. what this runs against"
note "commit under proof: $SHA"
note "arguments: animation scales $SCALE, parts $PARTS, console port $PORT, API $API ($IMG)"
note "host: $(. /etc/os-release && echo "$PRETTY_NAME"), $(uname -m); $(date -u +%FT%TZ)"
note "the block and the paragraphs about it, as the file has them at that commit:"
git -C "$REPO" show "$SHA:$DOC" | awk '/^Confirm a key press by its effect/ { on = 1 } /^\*\*Rotation\.\*\*/ { on = 0 } on { printf "  emulator-ui.md:%d: %s\n", NR, $0 }'

say "1. the harness variable block, then create and boot by references/lifecycle.md (AVD name, image, port, and log path swapped)"
eval "$(block references/prerequisites.md 1)"
run '"$EMU" -version | head -1'
export ANDROID_AVD_HOME="$WORK/avd" ANDROID_SERIAL="emulator-$PORT"
unset DISPLAY WAYLAND_DISPLAY
note "DEPARTURE: ANDROID_AVD_HOME=<work>/avd and ANDROID_SERIAL=emulator-$PORT, so the AVD is disposable and every"
note "           adb call addresses this one emulator. DISPLAY and WAYLAND_DISPLAY are unset."
CREATE="$(block references/lifecycle.md 1 | grep AVDMGR | grep -v '^#' | sed -e "s/-n harness/-n $AVD/" -e "s#system-images;android-34;google_apis;x86_64#$IMG#")"
note "create line as run: $CREATE"
eval "$CREATE" > /dev/null 2>&1
BOOT="$(block references/lifecycle.md 2 | sed -e "s/-avd harness/-avd $AVD/" -e "s/-port 5554/-port $PORT/" -e "s#/tmp/emulator.log#$WORK/emulator.log#")"
cd "$WORK/cwd" || exit 2
eval "$BOOT"
eval "$(block references/lifecycle.md 3)"
run '"$ADB" shell getprop sys.boot_completed'
run '"$ADB" shell getprop ro.build.version.sdk'
run '"$ADB" emu avd windowtype'
if [ "$SCALE" = 1 ]; then
  note "DEPARTURE: the three animation scales that lifecycle.md sets to 0 are set back to 1 here:"
  for s in window_animation_scale transition_animation_scale animator_duration_scale; do "$ADB" shell settings put global "$s" 1; done
fi
for s in window_animation_scale transition_animation_scale animator_duration_scale; do
  note "  $s = $("$ADB" shell settings get global "$s" | tr -d '\r')"
done
note "emulators attached to this host's adb server now (count, this one included): $("$ADB" devices | grep -c "^emulator-")"
BLOCK="$(block references/emulator-ui.md 2)"
note "the block (fenced bash block 2 of emulator-ui.md):"
printf '%s\n' "$BLOCK" | sed 's/^/| /'
sleep 8

for part in $(printf '%s' "$PARTS" | sed 's/./& /g'); do
case "$part" in
B)
  say "B1. the block as written, whole: ten runs, each from Awake after three idle seconds (run 1 is the first Power press of this boot)"
  ok=0
  for n in $(seq 1 10); do
    [ "$n" = 1 ] || settle
    before=$(wake); t0=$(ms)
    v="$(eval "$BLOCK" 2>&1 | vals)"; t1=$(ms)
    sleep 2; later=$(wake)
    set -- $v; a="${1:-none}"; b="${2:-none}"
    if [ "$a" != Awake ] && [ "$a" != none ] && [ "$b" = Awake ]; then r="as the comments say"; ok=$((ok + 1)); else r="NOT as the comments say"; fi
    note "    run $n: before $before; the block printed [$v] in $((t1 - t0)) ms; two seconds later $later: $r"
  done
  note "    B1 tally: printed a value that is not Awake, then Awake, in $ok of 10 runs"

  say "B2. the block twice with nothing between the two runs: five pairs, each from Awake after three idle seconds"
  note "the file says the second run then 'prints \`Awake\`, then \`Dozing\`'"
  ok=0
  for n in $(seq 1 5); do
    settle
    v="$( { eval "$BLOCK"; eval "$BLOCK"; } 2>&1 | vals)"
    sleep 2; later=$(wake)
    set -- $v
    if [ "${1:-x}" != Awake ] && [ "${2:-x}" = Awake ] && [ "${3:-x}" = Awake ] && [ "${4:-x}" = Dozing ]; then r="as the file says"; ok=$((ok + 1)); else r="NOT as the file says"; fi
    note "    pair $n: the two runs printed [$v]; two seconds later $later: $r"
  done
  note "    B2 tally: second run printed Awake, then Dozing, in $ok of 5 pairs"

  say "B3. the block eight times in a row with \`sleep 1\` between runs (and nothing else), from Awake after three idle seconds"
  settle; ok=0
  for n in $(seq 1 8); do
    v="$(eval "$BLOCK" 2>&1 | vals)"
    set -- $v; a="${1:-none}"; b="${2:-none}"
    if [ "$a" != Awake ] && [ "$a" != none ] && [ "$b" = Awake ]; then r="as the comments say"; ok=$((ok + 1)); else r="NOT as the comments say"; fi
    note "    run $n: the block printed [$v]: $r"
    sleep 1
  done
  note "    B3 tally: printed a value that is not Awake, then Awake, in $ok of 8 runs"
  ;;
A)
  say "A. one Power press from Awake, then \`dumpsys power\` read again and again until it says Asleep (six presses)"
  note "each entry is the value read and the milliseconds from the press returning to that read returning"
  for n in $(seq 1 6); do
    settle
    key KEYCODE_POWER; t0=$(ms); line=""; first=""
    for i in $(seq 1 60); do
      v=$(wake); t=$(( $(ms) - t0 )); line="$line $v@$t"
      [ "$v" = Asleep ] && { first=$t; break; }
    done
    note "    press $n:$line"
    note "    press $n: Asleep first read ${first:-never} ms after the press returned"
  done
  ;;
S)
  say "S. KEYCODE_POWER, a pause, KEYCODE_POWER, with no read between: six runs at each pause, each from Awake after three idle seconds"
  note "'taken' means the second press woke the device: the read two seconds after it is Awake."
  for p in 0 0.05 0.1 0.13 0.15 0.2 0.25 0.27 0.3 0.5 1; do
    ok=0; line=""
    for n in $(seq 1 6); do
      settle
      key KEYCODE_POWER; t1=$(ms); pause "$p"; t2=$(ms); key KEYCODE_POWER
      sleep 2; later=$(wake)
      [ "$later" = Awake ] && ok=$((ok + 1))
      line="$line $later(+$((t2 - t1))ms)"
    done
    note "    pause $p s: second press taken in $ok of 6"
    note "        read two seconds later (when the second press was started, after the first returned):$line"
  done
  ;;
T)
  say "T. a Power press sent a pause after the press that woke the device: five runs at each pause"
  note "each run, from Awake after three idle seconds: KEYCODE_POWER (to sleep), two seconds, KEYCODE_POWER (to wake), the pause,"
  note "KEYCODE_POWER, and a read two seconds later. 'taken' means that read is not Awake. A read of Awake means the third press"
  note "was ignored, on the reading that the wake press two seconds after the sleep press was itself taken (part S, pause 1)."
  for p in 0 0.1 0.15 0.2 0.25 0.3 0.5 1; do
    ok=0; line=""
    for n in $(seq 1 5); do
      settle
      key KEYCODE_POWER; sleep 2; key KEYCODE_POWER; t1=$(ms); pause "$p"; t2=$(ms); key KEYCODE_POWER
      sleep 2; later=$(wake)
      [ "$later" != Awake ] && ok=$((ok + 1))
      line="$line $later(+$((t2 - t1))ms)"
    done
    note "    pause $p s: third press taken in $ok of 5"
    note "        read two seconds later (when the third press was started, after the wake press returned):$line"
  done
  ;;
K)
  say "K1. KEYCODE_WAKEUP sent to a device that is Awake, and KEYCODE_SLEEP sent to one that is asleep: five each, read one second later"
  settle; line=""
  for n in $(seq 1 5); do b=$(wake); key KEYCODE_WAKEUP; sleep 1; line="$line $b>$(wake)"; sleep 1; done
  note "    KEYCODE_WAKEUP, before>after:$line"
  key KEYCODE_SLEEP; sleep 2; line=""
  for n in $(seq 1 5); do b=$(wake); key KEYCODE_SLEEP; sleep 1; line="$line $b>$(wake)"; sleep 1; done
  note "    KEYCODE_SLEEP,  before>after:$line"

  say "K2. KEYCODE_SLEEP, a pause, KEYCODE_WAKEUP, from Awake after three idle seconds: six runs at each pause, read two seconds later"
  for p in 0 0.1 0.15 0.2 0.25 0.5; do
    ok=0; line=""
    for n in $(seq 1 6); do
      settle
      key KEYCODE_SLEEP; t1=$(ms); pause "$p"; t2=$(ms); key KEYCODE_WAKEUP
      sleep 2; later=$(wake)
      [ "$later" = Awake ] && ok=$((ok + 1))
      line="$line $later(+$((t2 - t1))ms)"
    done
    note "    pause $p s: Awake two seconds later in $ok of 6"
    note "       $line"
  done

  say "K3. the reverse pair, KEYCODE_WAKEUP, a pause, KEYCODE_SLEEP: five runs at each pause, read two seconds later"
  for from in Awake asleep; do
    for p in 0 0.15 0.5; do
      ok=0; line=""
      for n in $(seq 1 5); do
        settle
        [ "$from" = asleep ] && { key KEYCODE_SLEEP; sleep 2; }
        b=$(wake)
        key KEYCODE_WAKEUP; t1=$(ms); pause "$p"; t2=$(ms); key KEYCODE_SLEEP
        sleep 2; later=$(wake)
        [ "$later" != Awake ] && ok=$((ok + 1))
        line="$line $b>$later(+$((t2 - t1))ms)"
      done
      note "    from $from, pause $p s: not Awake two seconds later in $ok of 5"
      note "       $line"
    done
  done
  ;;
esac
done

say "Z. teardown by this run's serial"
note "emulators attached to this host's adb server now (count, this one included): $("$ADB" devices | grep -c "^emulator-")"
run '"$ADB" -s emulator-'"$PORT"' emu kill'
sleep 6
note "this run's serial in adb devices afterwards (count): $("$ADB" devices | grep -c "^emulator-$PORT")"
cd / ; rm -rf "$WORK"
note "temporary directory removed: $([ -e "$WORK" ] && echo no || echo yes)"
} 2>&1 | sed -u -e "s#$SDKREAL#<sdk>#g" -e "s#$WORK#<work>#g" -e "s#$REPO#<checkout>#g" -e "s#$HOME#<home>#g" | tr -d '\r'
