#!/usr/bin/env bash
# Two questions about skills/android-emulator-harness/references/emulator-ui.md at a commit, on one
# emulator booted with -no-window:
#   1. Its two tables write some console commands with their arguments (`power capacity <0-100>`)
#      and some as a bare name (`network speed`, `gsm signal`, `power status`, `virtualscene-image`).
#      What does each bare name answer when sent exactly as the table writes it?
#   2. It says the display follows `emu rotate` "only when auto-rotate is on and the foreground app
#      allows the orientation". With a rotatable app in front, does the display stay put once
#      auto-rotate is off, and follow again once it is back on?
#
# Usage (inside a clone of the repository; needs an Android SDK with the API 34 google_apis x86_64
# image and KVM):
#   bash 00281-2026-12-20-bare-forms-and-auto-rotate.sh <commit> [console-port]
#
# The variable block, the create line, the boot line, and the wait block are read out of the
# harness files with `git show <commit>:<file>` (AVD name, port, and log path swapped). It creates
# one AVD in a temporary directory, boots it, stops it by its own serial, and removes the
# directory. It installs nothing into the SDK and addresses no other device. Every setting it
# changes is on that disposable AVD.
# In the output the temporary directory prints as <work>, the clone as <checkout>, the SDK's real
# location as <sdk>, and the home directory as <home>.
set -u
SHA="$1"; PORT="${2:-5596}"
REPO="$(pwd)"; SDKREAL="$(readlink -f "${ANDROID_HOME:-$HOME/Android/Sdk}")"
H=skills/android-emulator-harness
DOC="$H/references/emulator-ui.md"
AVD=uibare
WORK="$(mktemp -d /tmp/emu-ui-bare.XXXXXX)"
mkdir -p "$WORK/avd"

block() { git -C "$REPO" show "$SHA:$H/$1" | awk -v want="$2" '
    /^ *```bash$/ { n++; inside = 1; next }
    /^ *```$/     { inside = 0 }
    inside && n == want { print }'; }
say()  { printf '\n### %s\n' "$*"; }
note() { printf '%s\n' "$*"; }
row()  { git -C "$REPO" show "$SHA:$DOC" | grep -n -F -- "| $1 |" | head -1 | sed 's/^/  emulator-ui.md:/'; }
text() { git -C "$REPO" show "$SHA:$DOC" | grep -n -F -- "$1" | sed 's/^/  emulator-ui.md:/'; }
run()  { printf '$ %s\n' "$1"; eval "$1" 2>&1; local rc=$?; printf '[exit %s]\n' "$rc"; return 0; }
rot()  { "$ADB" shell dumpsys window displays 2>/dev/null | grep -m1 -o "mCurrentRotation=[A-Z_0-9]*"; }
acc()  { "$ADB" emu sensor get acceleration | head -1; }
focus() { "$ADB" shell dumpsys window 2>/dev/null | grep -m1 -o "mCurrentFocus=.*" | cut -c1-110; }

{
say "0. what this runs against"
note "commit under proof: $SHA"
note "host: $(. /etc/os-release && echo "$PRETTY_NAME"), $(uname -m); $(date -u +%FT%TZ)"
eval "$(block references/prerequisites.md 1)"
run '"$EMU" -version | head -1'
export ANDROID_AVD_HOME="$WORK/avd" ANDROID_SERIAL="emulator-$PORT"
unset DISPLAY WAYLAND_DISPLAY
CREATE="$(block references/lifecycle.md 1 | grep AVDMGR | grep -v '^#' | sed "s/-n harness/-n $AVD/")"
run "$CREATE 2>&1 | tail -1"
BOOT="$(block references/lifecycle.md 2 | sed -e "s/-avd harness/-avd $AVD/" -e "s/-port 5554/-port $PORT/" -e "s#/tmp/emulator.log#$WORK/emulator.log#")"
cd "$WORK" || exit 2
printf '%s\n' "$BOOT" | sed 's/^/| /'; eval "$BOOT"
eval "$(block references/lifecycle.md 3)"
run '"$ADB" shell getprop sys.boot_completed'
run '"$ADB" emu avd windowtype'

say "1. the console commands the two tables write, split by how the table writes them"
note "the table cells, at the commit:"
for r in Cellular Battery Camera Fingerprint Microphone 'Virtual sensors' Snapshots; do row "$r"; done
note ""
note "-- written as a bare name that takes a value: sent exactly as written"
for c in 'network speed' 'network delay' 'gsm signal' 'gsm data' 'gsm voice' 'power status' 'power health' 'virtualscene-image'; do
  run "\"\$ADB\" emu $c"
done
note "-- written as a bare name that takes no value: sent exactly as written"
for c in 'network status' 'sensor status' 'finger remove' 'avd hostmicon' 'avd hostmicoff' 'avd snapshot list' 'screenrecord stop' 'rotate' 'rotate' 'rotate' 'rotate'; do
  run "\"\$ADB\" emu $c | tail -2"
done
note "(rotate was sent four times, so the device is back where it started: $(acc))"
note "-- written with placeholders: sent with the placeholder left out"
for c in 'power capacity' 'power ac' 'geo fix' 'gsm call' 'gsm cancel' 'sms send' 'finger touch' 'sensor get' 'sensor set' 'multidisplay add' 'multidisplay del' 'avd snapshot save' 'screenrecord start'; do
  run "\"\$ADB\" emu $c | tail -3"
done
note "the sentence of the file that covers rows it did not run:"
text 'check `$ADB emu help <command>` on your'
note "what that help prints for the Camera row's command:"
run '"$ADB" emu help virtualscene-image'

say "2. 'only when auto-rotate is on and the foreground app allows the orientation'"
text 'follows only when auto-rotate is on'
"$ADB" shell am start -W -a android.settings.SETTINGS >/dev/null 2>&1; sleep 2
note "Settings in front: $(focus)"
run '"$ADB" shell settings get system accelerometer_rotation'
note "    auto-rotate on, before:        $(rot)  $(acc)"
"$ADB" emu rotate >/dev/null; sleep 3
note "    auto-rotate on, one call:      $(rot)  $(acc)"
for i in 1 2 3; do "$ADB" emu rotate >/dev/null; sleep 2; done
note "    three more calls (restored):   $(rot)  $(acc)"
run '"$ADB" shell settings put system accelerometer_rotation 0; "$ADB" shell settings get system accelerometer_rotation'
sleep 1
note "    auto-rotate off, before:       $(rot)  $(acc)"
"$ADB" emu rotate >/dev/null; sleep 3
note "    auto-rotate off, one call:     $(rot)  $(acc)"
"$ADB" emu rotate >/dev/null; sleep 3
note "    auto-rotate off, second call:  $(rot)  $(acc)"
for i in 1 2; do "$ADB" emu rotate >/dev/null; sleep 2; done
note "    two more calls (restored):     $(rot)  $(acc)"
run '"$ADB" shell settings put system accelerometer_rotation 1; "$ADB" shell settings get system accelerometer_rotation'
sleep 1
"$ADB" emu rotate >/dev/null; sleep 3
note "    auto-rotate on again, one call: $(rot)  $(acc)"

say "3. teardown by this run's serial"
run '"$ADB" -s emulator-'"$PORT"' emu kill'
sleep 6
note "this run's serial in adb devices afterwards (count): $("$ADB" devices | grep -c "^emulator-$PORT")"
cd / ; rm -rf "$WORK"
note "temporary directory removed: $([ -e "$WORK" ] && echo no || echo yes)"
} 2>&1 | sed -e "s#$SDKREAL#<sdk>#g" -e "s#$WORK#<work>#g" -e "s#$REPO#<checkout>#g" -e "s#$HOME#<home>#g"
