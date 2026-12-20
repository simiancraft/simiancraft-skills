#!/usr/bin/env bash
# Follow skills/android-emulator-harness/references/emulator-ui.md, as written at a given commit,
# on one emulator booted with -no-window: every row of its "Toolbar actions" and "Extended
# controls" tables and every entry of "Explicit limits when headless" is run or read, and each
# change is read back from inside Android or from the console where a readback exists.
#
# Usage (inside a clone of the repository; needs an Android SDK with the API 34 google_apis x86_64
# image, KVM, ImageMagick's identify, and ffprobe):
#   bash 00281-2026-12-20-headless-walk-v2.sh <commit> [console-port]
#
# Version 2 follows the file as it stands at 8f4c98f, where the bash blocks are numbered
# 1 windowtype, 2 Power, 3 the wait for Asleep, 4 rotate, 5 battery, and 6 cellular (at 4d8aee6
# they were 1 windowtype, 2 Power, 3 rotate, and 4 battery). It differs from
# 00281-2026-12-20-headless-walk.sh in the Power, Cellular, Battery, and Camera parts and in the
# resize-display and proxy lines of step 7; every other step is the same text.
#
# The fenced bash blocks are read out of the files with `git show <commit>:<file>` and run as they
# stand. Where this script departs from the text it says so on a line starting "DEPARTURE".
# It creates one AVD in a temporary directory, boots it, stops it by its own serial, and removes
# the directory. It installs nothing into the SDK and addresses no other device.
# In the output the temporary directory prints as <work>, the clone as <checkout>, and the home
# directory as <home>.
set -u
SHA="$1"; PORT="${2:-5566}"
REPO="$(pwd)"; SDKREAL="$(readlink -f "${ANDROID_HOME:-$HOME/Android/Sdk}")"
H=skills/android-emulator-harness
DOC="$H/references/emulator-ui.md"
AVD=uiwalk
WORK="$(mktemp -d /tmp/emu-ui-walk.XXXXXX)"
mkdir -p "$WORK/avd" "$WORK/cwd" "$WORK/shots"

block() { # block <file> <n>: the n-th fenced bash block of the file at the commit
  git -C "$REPO" show "$SHA:$H/$1" | awk -v want="$2" '
    /^ *```bash$/ { n++; inside = 1; next }
    /^ *```$/     { inside = 0 }
    inside && n == want { print }'
}
say()  { printf '\n### %s\n' "$*"; }
note() { printf '%s\n' "$*"; }
row()  { # row <first cell>: that table row of emulator-ui.md at the commit, with its line number
  git -C "$REPO" show "$SHA:$DOC" | grep -n -F -- "| $1 |" | head -1 | sed 's/^/  emulator-ui.md:/'
}
text() { # text <fixed string>: the lines of emulator-ui.md at the commit that hold it
  git -C "$REPO" show "$SHA:$DOC" | grep -n -F -- "$1" | sed 's/^/  emulator-ui.md:/'
}
run()  { printf '$ %s\n' "$1"; eval "$1" 2>&1; local rc=$?; printf '[exit %s]\n' "$rc"; return 0; }
runblock() { printf '%s\n' "$1" | sed 's/^/| /'; eval "$1"; }
focus()   { "$ADB" shell dumpsys window 2>/dev/null | grep -m1 mCurrentFocus | sed 's/^ */    /'; }
rot()     { "$ADB" shell dumpsys window displays 2>/dev/null | grep -m1 -o "mCurrentRotation=[A-Z_0-9]*"; }
acc()     { "$ADB" emu sensor get acceleration | head -1; }
volume()  { "$ADB" shell cmd media_session volume --stream 3 --get 2>&1 | tail -1; }
size()    { identify -format '%f %wx%h %m\n' "$@"; }
streams() { ffprobe -v error -show_entries stream=codec_type,codec_name,width,height -of csv=p=0 "$1" | sed 's/^/    stream: /'; }

{
say "0. what this runs against"
note "commit under proof: $SHA"
note "host: $(. /etc/os-release && echo "$PRETTY_NAME"), $(uname -m); $(date -u +%FT%TZ)"

say "1. the harness variable block (references/prerequisites.md, first bash block), run as written"
runblock "$(block references/prerequisites.md 1)"
note "EMU=$EMU"; note "ADB=$ADB"
run '"$EMU" -version | head -1'
run '"$ADB" version | head -2'
export ANDROID_AVD_HOME="$WORK/avd"
export ANDROID_SERIAL="emulator-$PORT"
unset DISPLAY WAYLAND_DISPLAY
note "DEPARTURE: ANDROID_AVD_HOME=<work>/avd, so the AVD is disposable and no existing AVD is touched."
note "DEPARTURE: ANDROID_SERIAL=emulator-$PORT is exported, so every adb call below addresses this one"
note "           emulator while other devices are attached. The text says to add -s emulator-<port>:"
text 'add `-s emulator-<port>`'
run '"$ADB" help 2>&1 | grep -E "^ -s SERIAL|ANDROID_SERIAL"'
note "DEPARTURE: DISPLAY and WAYLAND_DISPLAY are unset for the whole run, so no window could be drawn."

say "2. create and boot, by references/lifecycle.md (AVD name, port, and log path swapped)"
note "DEPARTURE: the sdkmanager line of the create block is not run; the image is already installed:"
run 'ls "$SDK/system-images/android-34/google_apis"'
CREATE="$(block references/lifecycle.md 1 | grep AVDMGR | grep -v '^#' | sed "s/-n harness/-n $AVD/")"
run "$CREATE 2>&1 | tail -1"
BOOT="$(block references/lifecycle.md 2 | sed -e "s/-avd harness/-avd $AVD/" -e "s/-port 5554/-port $PORT/" -e "s#/tmp/emulator.log#$WORK/emulator.log#")"
note "the emulator is started from <work>/cwd, so a relative path it writes can be found (step 6, Record and Playback)"
cd "$WORK/cwd" || exit 2
runblock "$BOOT"
runblock "$(block references/lifecycle.md 3)"
run '"$ADB" shell getprop sys.boot_completed'
note "attached devices: this run's line, and how many others are attached"
"$ADB" devices | grep "^emulator-$PORT" ; note "  others attached: $("$ADB" devices | grep -c -E "^[^L ].*device$" | awk '{print $1 - 1}')"
note "the emulator process of this run:"
ps -eo pid=,comm=,args= | awk -v a="-avd $AVD " 'index($0, a) && $2 ~ /qemu/ { $1 = ""; print "   " $0 }'
run '"$ADB" shell getprop ro.build.version.sdk'
run '"$ADB" shell wm size'

say "3. 'Host window versus Android display': ask the emulator which mode it is (block 1 of emulator-ui.md, as written)"
runblock "$(block references/emulator-ui.md 1)"
text 'only the headless reply was observed'
run '"$ADB" emu help avd | grep windowtype'

say "4. 'What -no-window removes': the installed help, and the two substitutes"
run '"$EMU" -help-no-window'
run '"$EMU" -help-qt-hide-window'
note "the console's command list (\$ADB emu help):"
run '"$ADB" emu help'
note "'A reply ends in OK, or is KO: <reason> on refusal':"
run '"$ADB" emu ping'
run '"$ADB" emu nosuchcommand'
note "'\$ADB shell input prints the usage':"
run '"$ADB" shell input 2>&1 | grep -n -E "keyevent|tap <|swipe <"'

say "5. Toolbar actions, row by row"

note "-- Power (block 2 of emulator-ui.md, as written; the first Power press of this boot)"
row Power
text 'Dozing at once'
text 'must accept either value'
wake() { "$ADB" shell dumpsys power | grep -m1 -o "mWakefulness=[A-Za-z]*"; }
run '"$ADB" shell dumpsys power | grep -m1 mWakefulness='
runblock "$(block references/emulator-ui.md 2)"
sleep 4
note "the same block twice more, four seconds apart:"
runblock "$(block references/emulator-ui.md 2)"
sleep 4
runblock "$(block references/emulator-ui.md 2)"
sleep 4
note "one press, then the read repeated over the next seconds (no key press in between):"
"$ADB" shell input keyevent KEYCODE_POWER; t0=$(date +%s%N)
for i in 1 2 3 4 5 6; do
  note "    +$(( ($(date +%s%N) - t0) / 1000000 )) ms: $(wake)"; sleep 0.4
done
"$ADB" shell input keyevent KEYCODE_POWER; note "    the next press: $(wake)"
sleep 4
note "-- the wait for Asleep (block 3 of emulator-ui.md, as written), after one Power press; three times, four seconds apart"
text 'gives up silently'
for n in 1 2 3; do
  note "press $n:"
  "$ADB" shell input keyevent KEYCODE_POWER; a=$(wake); t0=$(date +%s%N)
  runblock "$(block references/emulator-ui.md 3)"
  note "    read at once: $a; the loop returned after $(( ($(date +%s%N) - t0) / 1000000 )) ms with i=$i; read once more: $(wake)"
  "$ADB" shell input keyevent KEYCODE_POWER; note "    the next press: $(wake)"
  sleep 4
done

note "-- Volume up, Volume down (read back as the music stream's volume)"
row 'Volume up, Volume down'
note "    before: $(volume)"
for k in KEYCODE_VOLUME_UP KEYCODE_VOLUME_UP KEYCODE_VOLUME_DOWN KEYCODE_VOLUME_DOWN KEYCODE_VOLUME_DOWN; do
  "$ADB" shell input keyevent "$k"; rc=$?; sleep 1; note "    \$ADB shell input keyevent $k [exit $rc] -> $(volume)"
done

note "-- Rotate left, Rotate right"
row 'Rotate left, Rotate right'
run '"$ADB" emu help rotate'
run '"$ADB" shell settings get system accelerometer_rotation'
note "the home screen is in front:"; focus
note "    before: $(rot)  $(acc)"
note "block 4 of emulator-ui.md, as written:"
runblock "$(block references/emulator-ui.md 4)"
note "    after call 1: $(rot)  $(acc)"
for i in 2 3 4; do "$ADB" emu rotate >/dev/null; sleep 2; note "    after call $i: $(rot)  $(acc)"; done
note "the same four calls with a rotatable app (Settings) in front:"
"$ADB" shell am start -W -a android.settings.SETTINGS >/dev/null 2>&1; sleep 2; focus
for i in 1 2 3 4; do "$ADB" emu rotate >/dev/null; sleep 2; note "    after call $i: $(rot)  $(acc)"; done
note "'Rotate left is three calls' (Settings still in front): three calls, then one more to return"
for i in 1 2 3; do "$ADB" emu rotate >/dev/null; sleep 2; done; note "    after three calls: $(rot)  $(acc)"
"$ADB" emu rotate >/dev/null; sleep 2; note "    after the fourth:   $(rot)  $(acc)"

note "-- Take screenshot"
row 'Take screenshot'
"$ADB" shell input keyevent KEYCODE_HOME; sleep 2
run '"$ADB" exec-out screencap -p > "$WORK/shots/shot.png"; size "$WORK/shots/shot.png"'
run '"$ADB" emu help screenrecord screenshot'
mkdir -p "$WORK/console-shots"
run '"$ADB" emu screenrecord screenshot "$WORK/console-shots"; sleep 1; size "$WORK"/console-shots/*.png'
note "'that image follows the device's physical rotation even when the display has not rotated':"
note "one rotate call with the home screen in front, then both captures again"
"$ADB" emu rotate >/dev/null; sleep 2; note "    $(rot)  $(acc)"
run '"$ADB" exec-out screencap -p > "$WORK/shots/shot-turned.png"; size "$WORK/shots/shot-turned.png"'
rm -f "$WORK"/console-shots/*.png
run '"$ADB" emu screenrecord screenshot "$WORK/console-shots"; sleep 1; size "$WORK"/console-shots/*.png'
for i in 1 2 3; do "$ADB" emu rotate >/dev/null; sleep 1; done; note "    restored: $(rot)  $(acc)"
run '"$EMU" -help-save-path'

note "-- Back, Home, and Overview (read back as the focused window)"
row 'Back, Home, and Overview'
"$ADB" shell am start -W -a android.settings.SETTINGS >/dev/null 2>&1; sleep 2; note "Settings started:"; focus
run '"$ADB" shell input keyevent KEYCODE_HOME'; sleep 2; focus
"$ADB" shell am start -W -a android.settings.SETTINGS >/dev/null 2>&1; sleep 2; note "Settings started:"; focus
run '"$ADB" shell input keyevent KEYCODE_BACK'; sleep 2; focus
"$ADB" shell am start -W -a android.settings.SETTINGS >/dev/null 2>&1; sleep 2; note "Settings started:"; focus
run '"$ADB" shell input keyevent KEYCODE_APP_SWITCH'; sleep 3; focus
run '"$ADB" shell dumpsys activity activities | grep -m2 -E "ResumedActivity|topResumedActivity" | cut -c1-160'
"$ADB" shell input keyevent KEYCODE_HOME; sleep 2

note "-- Fold, Unfold"
row 'Fold, Unfold'
run '"$ADB" emu fold'
run '"$ADB" emu unfold'

note "-- Menu"
row 'Menu (Control+M)'
run '"$ADB" shell input keyevent KEYCODE_MENU'
run '"$ADB" shell input keyevent 82'
note "(no effect was read back: nothing on this image's home screen answers the Menu key)"

note "-- Close is step 8. Minimize, Resize, Enter zoom mode, and More have no command; see step 7."
row Close; row 'Minimize, Resize, and Enter zoom mode'; row More
text 'The Wear OS buttons'

say "6. Extended controls, row by row"

note "-- Displays"
row Displays
run '"$ADB" emu help multidisplay add'
run '"$ADB" shell dumpsys display | grep -c "DisplayDeviceInfo{"'
run '"$ADB" emu multidisplay add 1 1200 800 240 0'; sleep 2
run '"$ADB" shell dumpsys display | grep "DisplayDeviceInfo{" | cut -c1-110'
note "the colon form that the help's syntax line shows:"
run '"$ADB" emu multidisplay add 2:1200:800:240:0'
run '"$ADB" emu multidisplay del 1'; sleep 2
run '"$ADB" shell dumpsys display | grep -c "DisplayDeviceInfo{"'

note "-- Cellular"
row Cellular
run '"$ADB" emu network status'
run '"$ADB" emu network speed edge'
run '"$ADB" emu network delay gprs'
run '"$ADB" emu network status'
run '"$ADB" emu network speed full; "$ADB" emu network delay none'
run '"$ADB" emu gsm status'
run '"$ADB" shell dumpsys telephony.registry 2>/dev/null | grep -m1 -o "mIsDataRoamingFromRegistration=[a-z]*"'
run '"$ADB" emu gsm signal 10'
run '"$ADB" emu gsm data roaming'
run '"$ADB" emu gsm voice roaming'
sleep 3
run '"$ADB" emu gsm status'
run '"$ADB" shell dumpsys telephony.registry 2>/dev/null | grep -m1 -o "mIsDataRoamingFromRegistration=[a-z]*"'
note "(gsm signal: the reply only; no Android-side reading of the signal was taken)"
run '"$ADB" emu gsm data home; "$ADB" emu gsm voice home'
sleep 2
note "block 6 of emulator-ui.md, as written:"
runblock "$(block references/emulator-ui.md 6)"
note "'Undo with network speed full, network delay none, gsm data home, and gsm voice home':"
text 'Undo with'
run '"$ADB" emu network speed full; "$ADB" emu network delay none; "$ADB" emu gsm data home; "$ADB" emu gsm voice home'
run '"$ADB" emu network status'
run '"$ADB" emu gsm status'

note "-- Battery (block 5 of emulator-ui.md, as written)"
row Battery
run '"$ADB" emu help power'
runblock "$(block references/emulator-ui.md 5)"
run '"$ADB" emu power status discharging'
run '"$ADB" emu power health overheat'
run '"$ADB" emu power display'
run '"$ADB" shell dumpsys battery | grep -E "status|health"'
run '"$ADB" emu power ac on; "$ADB" emu power capacity 100; "$ADB" emu power status charging; "$ADB" emu power health good'

note "-- Camera"
row Camera
run '"$ADB" emu help virtualscene-image'
note "with a surface named and no image path (the help: restore the default image):"
run '"$ADB" emu virtualscene-image wall'
run '"$ADB" emu virtualscene-image table'
note "(the reply only; no Android-side reading was taken)"

note "-- Location"
row Location
run '"$ADB" emu help geo'
run '"$ADB" emu help geo fix'
run '"$ADB" emu geo fix -122.084 37.422'; sleep 2
run '"$ADB" shell cmd location is-location-enabled'
run '"$ADB" shell dumpsys location | sed -n "/^    gps provider:/,/^    [a-z]* provider:/p" | grep -m1 "last location"'
note "(no app on this image had asked for a location, so there was no Android-side reading of the fix)"

note "-- Phone"
row Phone
run '"$ADB" shell dumpsys telephony.registry 2>/dev/null | grep -m1 mCallState'
run '"$ADB" emu gsm call 5551230230'; sleep 2
run '"$ADB" shell dumpsys telephony.registry 2>/dev/null | grep -m1 mCallState'
run '"$ADB" emu gsm cancel 5551230230'; sleep 2
run '"$ADB" shell dumpsys telephony.registry 2>/dev/null | grep -m1 mCallState'
run '"$ADB" emu sms send 5551230230 walk-text-0281'; sleep 5
run '"$ADB" shell dumpsys notification --noredact | grep -c walk-text-0281'

note "-- Directional Pad"
row 'Directional Pad'
for k in UP DOWN LEFT RIGHT CENTER; do run "\"\$ADB\" shell input keyevent KEYCODE_DPAD_$k"; done
note "(exit status only; the effect was not read back)"
"$ADB" shell input keyevent KEYCODE_HOME; sleep 1

note "-- Microphone"
row Microphone
run '"$ADB" emu help avd hostmicon'
run '"$ADB" emu avd hostmicon'
run '"$ADB" emu avd hostmicoff'
text 'has no effect on the harness boot'
run '"$ADB" shell input keyevent KEYCODE_ASSIST'; sleep 3; focus
"$ADB" shell input keyevent KEYCODE_HOME; sleep 1

note "-- Fingerprint"
row Fingerprint
run '"$ADB" emu help finger'
run '"$ADB" emu finger touch 1'
run '"$ADB" emu finger remove'
note "no fingerprint is enrolled on this image:"
run '"$ADB" shell dumpsys fingerprint | grep -m2 -i -E "\"count\"|enrolled" | cut -c1-120'

note "-- Virtual sensors"
row 'Virtual sensors'
run '"$ADB" emu sensor status'
run '"$ADB" emu sensor get acceleration'
run '"$ADB" emu sensor set acceleration 1:2:3'
run '"$ADB" emu sensor get acceleration'
run '"$ADB" emu sensor set acceleration 0:9.81:0'
run '"$ADB" emu sensor get acceleration'

note "-- Bug report"
row 'Bug report'
run '"$ADB" emu help avd bugreport'
note "\$ADB emu avd bugreport (the reply names this host, so only its shape is printed):"
"$ADB" emu avd bugreport > "$WORK/avd-bugreport.txt" 2>&1
note "    $(wc -l < "$WORK/avd-bugreport.txt") lines; first: $(head -1 "$WORK/avd-bugreport.txt"); last: $(tail -1 "$WORK/avd-bugreport.txt")"
note "    field names: $(grep -o -E '^[A-Za-z][A-Za-z /().>-]*:' "$WORK/avd-bugreport.txt" | tr '\n' ' ')"
note "\$ADB bugreport <path>:"
start=$(date +%s); "$ADB" bugreport "$WORK/bugreport.zip" > "$WORK/bugreport.log" 2>&1; rc=$?
note "    [exit $rc] in $(( $(date +%s) - start )) seconds; $(tail -1 "$WORK/bugreport.log")"
note "    $(ls -l "$WORK/bugreport.zip" | awk '{print $5}') bytes; $(file -b "$WORK/bugreport.zip" | cut -c1-40)"

note "-- Record and Playback"
row 'Record and Playback'
text 'Record and Playback.** The console recorder'
run '"$ADB" emu help screenrecord start'
note "an absolute path:"
run '"$ADB" emu screenrecord start --time-limit 4 "$WORK/abs.webm"'; sleep 7
run '"$ADB" emu screenrecord stop'
run 'ls -l "$WORK/abs.webm" | awk "{print \$5, \"bytes\"}"; streams "$WORK/abs.webm"'
note "a bare file name:"
run '"$ADB" emu screenrecord start --time-limit 3 bare-0281.webm'; sleep 6
run '"$ADB" emu screenrecord stop'
run 'find "$WORK" "$HOME/.android/avd" -name bare-0281.webm 2>/dev/null'
run 'ls -d "$WORK/avd/$AVD.avd/console_out"'
note "    (<work>/cwd is the directory the emulator was started from, step 2)"
note "another extension:"
run '"$ADB" emu screenrecord start --time-limit 3 "$WORK/other.mp4"'
note "on the device:"
run '"$ADB" shell screenrecord --time-limit 3 /sdcard/walk-0281.mp4'
run '"$ADB" shell ls -l /sdcard/walk-0281.mp4'
"$ADB" pull /sdcard/walk-0281.mp4 "$WORK/device.mp4" >/dev/null 2>&1; streams "$WORK/device.mp4"
"$ADB" shell rm /sdcard/walk-0281.mp4

note "-- Snapshots"
row Snapshots
run '"$ADB" emu help avd snapshot'
run '"$ADB" emu avd snapshot list'
run '"$ADB" emu avd snapshot save walk0281'
run '"$ADB" emu avd snapshot list'
run '"$ADB" emu avd snapshot load walk0281'; sleep 3
run '"$ADB" shell getprop sys.boot_completed'
run '"$ADB" emu avd snapshot delete walk0281'
run '"$ADB" emu avd snapshot list'
run '"$EMU" -help-no-snapshot'

note "-- Google Play, Settings, and Help"
row 'Google Play'; row Settings; row Help
run '"$EMU" -help-http-proxy | head -12'
run '"$ADB" devices | grep "^emulator-$PORT"'
run '"$EMU" -version | head -1'

say "7. 'Explicit limits when headless'"
note "-- the display size is the AVD's, and screencap returns it whole"
text 'screencap` returns it whole'
run 'size "$WORK/shots/shot.png"; "$ADB" shell wm size'
note "-- taps and swipes; no pinch in the input usage"
run '"$ADB" shell input 2>&1 | grep -E "tap <|swipe <"'
run '"$ADB" shell input 2>&1 | grep -c -i pinch'
run '"$ADB" shell input tap 540 1200'
run '"$ADB" shell input swipe 540 1800 540 600 200'
"$ADB" shell input keyevent KEYCODE_HOME
note "-- the geo commands"
run '"$ADB" emu help geo | grep "   geo"'
note "-- resize-display, and proxy set"
text '**`resize-display`.**'
text '`proxy set` is not in this list'
run '"$ADB" emu help resize-display'
run '"$ADB" emu resize-display 2'; sleep 2
run '"$ADB" shell wm size'
run '"$ADB" emu help proxy'
run '"$ADB" emu proxy set 127.0.0.1:46239'
run '"$ADB" emu proxy clear'
note "(the reply only; whether the proxy took effect is measured in 00281-2026-12-20-proxy-probe-v2.sh)"

say "8. Close: teardown by this run's serial"
row Close
run '"$ADB" -s emulator-'"$PORT"' emu kill'
sleep 6
note "this run's serial in adb devices afterwards (count): $("$ADB" devices | grep -c "^emulator-$PORT")"
note "this run's emulator processes afterwards (count): $(ps -eo comm=,args= | awk -v a="-avd $AVD " 'index($0, a) && $1 ~ /qemu/' | wc -l)"
cd / ; rm -rf "$WORK/avd" "$WORK/cwd" "$WORK/shots" "$WORK/console-shots"
rm -f "$WORK"/*.webm "$WORK"/*.mp4 "$WORK"/*.zip "$WORK"/*.log "$WORK"/*.txt; rmdir "$WORK" 2>/dev/null
note "temporary directory removed: $([ -e "$WORK" ] && echo no || echo yes)"
} 2>&1 | sed -e "s#$SDKREAL#<sdk>#g" -e "s#$WORK#<work>#g" -e "s#$REPO#<checkout>#g" -e "s#$HOME#<home>#g"
