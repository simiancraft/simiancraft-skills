#!/usr/bin/env bash
# The four points a review raised against skills/android-emulator-harness/references/emulator-ui.md
# at 4d8aee6, checked against the file as written at a later commit, on one emulator booted with
# -no-window: the Power key's Dozing and Asleep readings and the file's wait for Asleep, every value
# the file's value table lists for network speed, network delay, gsm signal, gsm data, gsm voice,
# power status, power health, and virtualscene-image, the bare forms of those commands, and
# resize-display. The proxy is measured by 00281-2026-12-20-proxy-probe-v2.sh.
#
# Usage (inside a clone of the repository; needs an Android SDK with the API 34 google_apis x86_64
# image, KVM, and ImageMagick's convert):
#   bash 00281-2026-12-20-review-points-probe-v2.sh <commit> [console-port]
#
# Version 2 differs from 00281-2026-12-20-review-points-probe.sh in steps 3, 4, and 5 alone: before each
# press it now makes sure the device is Awake and leaves it five seconds. In the first version a wake
# press that was not taken left the device asleep, and every later press of steps 3 and 4 then started
# from the wrong state.
#
# The fenced bash blocks are read out of the files with `git show <commit>:<file>` and run as they
# stand. The Power steps come first, so the first Power press of a new AVD's first boot is the one
# the file's block makes. It creates one AVD in a temporary directory, boots it, stops it by its own
# serial, and removes the directory. It installs nothing into the SDK and addresses no other device.
# In the output the temporary directory prints as <work>, the clone as <checkout>, the SDK as <sdk>,
# and the home directory as <home>.
set -u
SHA="$1"; PORT="${2:-5588}"
REPO="$(pwd)"; SDKREAL="$(readlink -f "${ANDROID_HOME:-$HOME/Android/Sdk}")"
H=skills/android-emulator-harness
DOC="$H/references/emulator-ui.md"
AVD=uipoints
WORK="$(mktemp -d /tmp/emu-ui-points.XXXXXX)"
mkdir -p "$WORK/avd" "$WORK/cwd"

block() { # block <file> <n>: the n-th fenced bash block of the file at the commit
  git -C "$REPO" show "$SHA:$H/$1" | awk -v want="$2" '
    /^ *```bash$/ { n++; inside = 1; next }
    /^ *```$/     { inside = 0 }
    inside && n == want { print }'
}
say()  { printf '\n### %s\n' "$*"; }
note() { printf '%s\n' "$*"; }
row()  { git -C "$REPO" show "$SHA:$DOC" | grep -n -F -- "| $1 |" | head -1 | sed 's/^/  emulator-ui.md:/'; }
text() { git -C "$REPO" show "$SHA:$DOC" | grep -n -F -- "$1" | sed 's/^/  emulator-ui.md:/'; }
run()  { printf '$ %s\n' "$1"; eval "$1" 2>&1; local rc=$?; printf '[exit %s]\n' "$rc"; return 0; }
runblock() { printf '%s\n' "$1" | sed 's/^/| /'; eval "$1"; }
wake()  { "$ADB" shell dumpsys power | grep -m1 -o "mWakefulness=[A-Za-z]*" | sed 's/mWakefulness=//'; }
ms()    { echo $(( ($(date +%s%N) - $1) / 1000000 )); }
focus() { "$ADB" shell dumpsys window 2>/dev/null | grep -m1 -o "mCurrentFocus=.*" | cut -c1-110; }
reply() { # reply <console command>: the command's reply on one line
  "$ADB" emu $1 2>&1 | tr -d '\r' | tr '\n' ' ' | sed 's/ *$//'; }
awake() { # bring the device back to Awake and leave it settled
  [ "$(wake)" = Awake ] || "$ADB" shell input keyevent KEYCODE_POWER; sleep 5
  [ "$(wake)" = Awake ] || { "$ADB" shell input keyevent KEYCODE_WAKEUP; sleep 5; }; }

{
say "0. what this runs against"
note "commit under proof: $SHA"
note "host: $(. /etc/os-release && echo "$PRETTY_NAME"), $(uname -m); $(date -u +%FT%TZ)"

say "1. the harness variable block, then create and boot by references/lifecycle.md (AVD name, port, and log path swapped)"
eval "$(block references/prerequisites.md 1)"
run '"$EMU" -version | head -1'
export ANDROID_AVD_HOME="$WORK/avd" ANDROID_SERIAL="emulator-$PORT"
unset DISPLAY WAYLAND_DISPLAY
note "DEPARTURE: ANDROID_AVD_HOME=<work>/avd and ANDROID_SERIAL=emulator-$PORT, so the AVD is disposable and every"
note "           adb call addresses this one emulator. DISPLAY and WAYLAND_DISPLAY are unset."
CREATE="$(block references/lifecycle.md 1 | grep AVDMGR | grep -v '^#' | sed "s/-n harness/-n $AVD/")"
run "$CREATE 2>&1 | tail -1"
BOOT="$(block references/lifecycle.md 2 | sed -e "s/-avd harness/-avd $AVD/" -e "s/-port 5554/-port $PORT/" -e "s#/tmp/emulator.log#$WORK/emulator.log#")"
cd "$WORK/cwd" || exit 2
runblock "$BOOT"
runblock "$(block references/lifecycle.md 3)"
run '"$ADB" shell getprop sys.boot_completed'
run '"$ADB" emu avd windowtype'
run '"$ADB" shell getprop ro.build.version.sdk'

say "2. Power: block 2 of emulator-ui.md, as written, as the first Power press of this boot"
row Power
text 'Dozing at once'
text 'every read taken'
text 'must accept either value'
note "    before: $(wake)"
runblock "$(block references/emulator-ui.md 2)"
sleep 5

say "3. Power: how long Dozing lasts (one press, then a read about every 100 ms until Asleep; five presses)"
for n in 1 2 3 4 5; do
  awake
  "$ADB" shell input keyevent KEYCODE_POWER; t0=$(date +%s%N); line=""; last=""
  for k in $(seq 1 40); do
    v=$(wake); t=$(ms "$t0")
    [ "$v" != "$last" ] && { line="$line  $v from +${t} ms;"; last="$v"; }
    [ "$v" = Asleep ] && break
    sleep 0.1
  done
  "$ADB" shell input keyevent KEYCODE_POWER; note "    press $n:$line  the next press read $(wake)"
done

say "4. the wait for Asleep (block 3 of emulator-ui.md, as written), after one Power press; eight times"
text 'for i in $(seq 1 25)'
text 'gives up silently'
for n in 1 2 3 4 5 6 7 8; do
  awake
  "$ADB" shell input keyevent KEYCODE_POWER; a=$(wake); t0=$(date +%s%N)
  [ "$n" = 1 ] && runblock "$(block references/emulator-ui.md 3)" || eval "$(block references/emulator-ui.md 3)"
  t=$(ms "$t0"); b=$(wake)
  "$ADB" shell input keyevent KEYCODE_POWER
  note "    press $n: read at once $a; the loop returned after $t ms at i=$i; read once more: $b; the next press read $(wake)"
done

say "5. the two blocks one after the other with no key press between them (block 2 ends Awake, so the loop cannot succeed)"
awake
runblock "$(block references/emulator-ui.md 2)"
t0=$(date +%s%N); eval "$(block references/emulator-ui.md 3)"
note "    the loop returned after $(ms "$t0") ms at i=$i and printed nothing; read once more: $(wake)"

say "6. a Power press sent soon after the press that woke the device (not in the file; the coder's hand-off reported it)"
note "each line: sleep with one press and the file's loop, wake with a second press, wait the gap, send a third press,"
note "run the file's loop, and read once more. A third press that is taken as a sleep press ends Asleep."
for gap in 0 0 0.5 0.5 1 1 2 2 3 3; do
  awake
  "$ADB" shell input keyevent KEYCODE_POWER; eval "$(block references/emulator-ui.md 3)"; s1=$(wake)
  "$ADB" shell input keyevent KEYCODE_POWER; s2=$(wake); t0=$(date +%s%N)
  sleep "$gap"
  between=$(ms "$t0"); "$ADB" shell input keyevent KEYCODE_POWER; t1=$(date +%s%N)
  eval "$(block references/emulator-ui.md 3)"
  note "    gap ${gap} s (third press sent +${between} ms after the second returned): first press -> $s1; second -> $s2; third -> $(wake) after $(ms "$t1") ms, loop at i=$i; $(focus)"
done
awake
note "    restored: $(wake); $(focus)"
"$ADB" shell input keyevent KEYCODE_HOME; sleep 2

say "7. the bare forms: each command of the value table sent without its value"
text 'A command sent without its value is refused'
text 'KO: missing <speed> argument'
for c in "network speed" "network delay" "gsm signal" "gsm data" "gsm voice" "power status" "power health" "virtualscene-image"; do
  note "    \$ADB emu $c  ->  $(reply "$c")"
done

say "8. the installed help the value table rests on"
text 'The values the placeholders'
for c in "network speed" "network delay" "gsm signal" "gsm data" "gsm voice" "gsm status" "power status" "power health" "virtualscene-image" "resize-display" "proxy set"; do
  run "\"\$ADB\" emu help $c"
done
text 'prints an empty value list'

say "9. every value of the value table, sent, with a readback where one exists"
row 'Cellular'
row 'Battery'
row 'Camera'
git -C "$REPO" show "$SHA:$DOC" | grep -n -F -e '| `network speed <speed>` |' -e '| `network delay <latency>` |' -e '| `gsm signal <rssi> [<ber>]` |' -e '| `gsm data <state>`, `gsm voice <state>` |' -e '| `power status <status>` |' -e '| `power health <health>` |' -e '| `virtualscene-image <wall' | sed 's/^/  emulator-ui.md:/'

note "-- network speed <speed>; readback: \$ADB emu network status"
for v in gsm hscsd gprs umts edge hsdpa lte evdo 5g full 1000 100:200; do
  r=$(reply "network speed $v"); s=$("$ADB" emu network status | tr -d '\r' | grep -i speed | tr -s ' ' | tr '\n' ';')
  note "    network speed $v  ->  $r  |  $s"
done
note "    control, a name that is not a value:  network speed nosuchspeed  ->  $(reply "network speed nosuchspeed")"
note "-- network delay <latency>; readback: \$ADB emu network status"
for v in gprs edge umts none 100 50:200; do
  r=$(reply "network delay $v"); s=$("$ADB" emu network status | tr -d '\r' | grep -i latency | tr -s ' ' | tr '\n' ';')
  note "    network delay $v  ->  $r  |  $s"
done
note "    control, a name that is not a value:  network delay nosuchdelay  ->  $(reply "network delay nosuchdelay")"
text 'read back as 35 to 200 ms'
run '"$ADB" emu network speed full; "$ADB" emu network delay none; "$ADB" emu network status'

note "-- gsm signal <rssi> [<ber>] (the reply; the file says no effect inside Android was read back)"
for v in "0" "10" "31" "32" "99" "10 0" "10 3" "10 7" "10 8" "10 99"; do
  note "    gsm signal $v  ->  $(reply "gsm signal $v")"
done
note "   beyond the file: Android's own signal reading after two of those values, ten seconds after each"
for v in 0 31; do
  "$ADB" emu gsm signal $v >/dev/null; sleep 10
  note "    after gsm signal $v: $("$ADB" shell dumpsys telephony.registry 2>/dev/null | grep -m1 -o "mSignalStrength=SignalStrength:{.*" | grep -o -E "mGsm=CellSignalStrengthGsm:[^,]*,|mLte=CellSignalStrengthLte: rssi=[-0-9]*|primary=[A-Za-z]*|level=[0-9]" | tr '\n' ' ')"
done
"$ADB" emu gsm signal 10 >/dev/null

note "-- gsm data <state>; readback: \$ADB emu gsm status"
for v in unregistered home roaming searching denied off on; do
  r=$(reply "gsm data $v"); s=$("$ADB" emu gsm status | tr -d '\r' | grep "data state" | tr -s ' ')
  note "    gsm data $v  ->  $r  |  $s"
done
note "    control:  gsm data nosuchstate  ->  $(reply "gsm data nosuchstate")"
"$ADB" emu gsm data home >/dev/null
note "-- gsm voice <state>; readback: \$ADB emu gsm status"
for v in unregistered home roaming searching denied off on; do
  r=$(reply "gsm voice $v"); s=$("$ADB" emu gsm status | tr -d '\r' | grep "voice state" | tr -s ' ')
  note "    gsm voice $v  ->  $r  |  $s"
done
"$ADB" emu gsm voice home >/dev/null
run '"$ADB" emu gsm status'

note "-- power status <status>; readback: dumpsys battery, two seconds after each"
for v in unknown charging discharging not-charging full; do
  r=$(reply "power status $v"); sleep 2
  note "    power status $v  ->  $r  |  $("$ADB" shell dumpsys battery | grep -E "^  status" | tr -s ' ')"
done
note "    control:  power status nosuchstatus  ->  $(reply "power status nosuchstatus")"
"$ADB" emu power status charging >/dev/null
note "-- power health <health>; readback: dumpsys battery, two seconds after each"
for v in unknown good overheat dead overvoltage failure; do
  r=$(reply "power health $v"); sleep 2
  note "    power health $v  ->  $r  |  $("$ADB" shell dumpsys battery | grep -E "^  health" | tr -s ' ')"
done
"$ADB" emu power health good >/dev/null; sleep 2
run '"$ADB" shell dumpsys battery | grep -E "status|health"'
text 'read back as `status: 3` and `health: 3`'

note "-- virtualscene-image <wall|table> [<image-path>] (the reply; the file says no effect inside Android was read back)"
convert -size 64x64 xc:red "$WORK/red.png"
for v in "wall" "table" "wall $WORK/red.png" "table $WORK/red.png" "wall $WORK/no-such-file.png" "ceiling" "wall" "table"; do
  note "    virtualscene-image $v  ->  $(reply "virtualscene-image $v")"
done

say "10. the cellular block (block 6 of emulator-ui.md), as written, and the undo line"
runblock "$(block references/emulator-ui.md 6)"
text 'Undo with'
run '"$ADB" emu network speed full; "$ADB" emu network delay none; "$ADB" emu gsm data home; "$ADB" emu gsm voice home'
run '"$ADB" emu network status; "$ADB" emu gsm status'

say "11. resize-display"
text '**`resize-display`.**'
text 'answered `KO: Failed to resize display`'
run '"$ADB" shell wm size'
run '"$ADB" emu resize-display 2'; sleep 2
run '"$ADB" shell wm size'

say "12. teardown by this run's serial"
run '"$ADB" -s emulator-'"$PORT"' emu kill'
sleep 6
note "this run's serial in adb devices afterwards (count): $("$ADB" devices | grep -c "^emulator-$PORT")"
note "this run's emulator processes afterwards (count): $(ps -eo comm=,args= | awk -v a="-avd $AVD " 'index($0, a) && $1 ~ /qemu/' | wc -l)"
cd / ; rm -rf "$WORK"
note "temporary directory removed: $([ -e "$WORK" ] && echo no || echo yes)"
} 2>&1 | sed -e "s#$SDKREAL#<sdk>#g" -e "s#$WORK#<work>#g" -e "s#$REPO#<checkout>#g" -e "s#$HOME#<home>#g"
