#!/usr/bin/env bash
# Run the emulator WITH its window, on a private virtual X display, and observe what
# skills/android-emulator-harness/references/emulator-ui.md says about the host window: that it is
# separate from the Android display, what its toolbar and Extended controls window are, and that a
# toolbar button and an Extended controls panel change the same state the documented command changes.
#
# Usage (inside a clone of the repository; needs an Android SDK with the API 34 google_apis x86_64
# image, KVM, Xvfb, xwininfo, ImageMagick, python3, and the libX11 and libXtst shared libraries):
#   bash 00281-2026-12-20-windowed-run.sh <commit> <out-dir> [console-port] [x-display-number]
# It writes four PNG files into <out-dir> and prints everything else.
#
# Buttons are pressed with real pointer clicks sent through the X server's XTEST extension. The
# click positions are offsets inside the emulator's own windows, read off emulator 37.3.10: in the
# toolbar window (54 pixels wide) the buttons sit 44 pixels apart, the two rotate buttons at
# y=259 and y=303 and More at y=479; in the Extended controls window Battery is the third entry of
# the list. Another emulator version may lay these out differently.
#
# It creates one AVD in a temporary directory, boots it, stops it by its own serial, stops the X
# display it started, and removes the directory. It addresses no other device and no other display.
# In the output the temporary directory prints as <work>, the clone as <checkout>, the home
# directory as <home>, and the SDK's real location as <sdk>.
set -u
SHA="$1"; OUT="$(cd "$2" && pwd)"; PORT="${3:-5568}"; XN="${4:-230}"
REPO="$(pwd)"; SDKREAL="$(readlink -f "${ANDROID_HOME:-$HOME/Android/Sdk}")"
H=skills/android-emulator-harness
DOC="$H/references/emulator-ui.md"
AVD=uiwin
WORK="$(mktemp -d /tmp/emu-ui-win.XXXXXX)"
mkdir -p "$WORK/avd"

block() { git -C "$REPO" show "$SHA:$H/$1" | awk -v want="$2" '
    /^ *```bash$/ { n++; inside = 1; next }
    /^ *```$/     { inside = 0 }
    inside && n == want { print }'; }
say()  { printf '\n### %s\n' "$*"; }
note() { printf '%s\n' "$*"; }
text() { git -C "$REPO" show "$SHA:$DOC" | grep -n -F -- "$1" | sed 's/^/  emulator-ui.md:/'; }
row()  { git -C "$REPO" show "$SHA:$DOC" | grep -n -F -- "| $1 |" | head -1 | sed 's/^/  emulator-ui.md:/'; }
run()  { printf '$ %s\n' "$1"; eval "$1" 2>&1; local rc=$?; printf '[exit %s]\n' "$rc"; return 0; }
runblock() { printf '%s\n' "$1" | sed 's/^/| /'; eval "$1"; }
rot()  { "$ADB" shell dumpsys window displays 2>/dev/null | grep -m1 -o "mCurrentRotation=[A-Z_0-9]*"; }
acc()  { "$ADB" emu sensor get acceleration | head -1; }
state() { printf '%s  %s' "$(rot)" "$(acc)"; }
level() { "$ADB" shell dumpsys battery | grep -E "^  level" | tr -s ' '; }
windows() { xwininfo -root -tree | grep '"' | grep -v "Qt Selection Owner" | sed 's/^ *0x[0-9a-f]* /    /' | cut -c1-120; }
origin() { # origin <awk pattern>: "x y" of the first top-level window whose xwininfo line matches
  xwininfo -root -tree | awk -v pat="$1" '$0 ~ pat { split($NF, p, "+"); print p[2], p[3]; exit }'; }
click() { python3 -I "$WORK/click.py" ":$XN" "$1" "$2"; }
toolbar() { # toolbar <y offset>: click the toolbar button at that offset
  set -- "$1" $(origin '"Emulator": \\("qemu-system-x86_64" "Emulator"\\)  54x'); click $(( $2 + 26 )) $(( $3 + $1 )); sleep 3; }
extended() { # extended <x offset> <y offset>: click inside the Extended controls window
  set -- "$1" "$2" $(origin '"Extended Controls'); click $(( $3 + $1 )) $(( $4 + $2 )); sleep 2; }

cat > "$WORK/click.py" <<'PY'
# click.py <display> <x> <y>: one left click at a root-window position, through the XTEST extension
import ctypes, sys, time
x11 = ctypes.CDLL('libX11.so.6'); xtst = ctypes.CDLL('libXtst.so.6')
x11.XOpenDisplay.restype = ctypes.c_void_p
d = x11.XOpenDisplay(sys.argv[1].encode())
if not d: sys.exit('cannot open display')
X, Y = int(sys.argv[2]), int(sys.argv[3])
for fn, args in ((xtst.XTestFakeMotionEvent, (-1, X, Y, 0)), (xtst.XTestFakeButtonEvent, (1, 1, 0)), (xtst.XTestFakeButtonEvent, (1, 0, 0))):
    fn(ctypes.c_void_p(d), *args); x11.XFlush(ctypes.c_void_p(d)); time.sleep(0.15)
x11.XCloseDisplay(ctypes.c_void_p(d))
PY

{
say "0. what this runs against"
note "commit under proof: $SHA"
note "host: $(. /etc/os-release && echo "$PRETTY_NAME"), $(uname -m); $(date -u +%FT%TZ)"

say "1. a private X display, the harness variable block, and a windowed boot"
if [ -e "/tmp/.X11-unix/X$XN" ]; then note "X display :$XN is already in use; pass another number"; exit 3; fi
Xvfb ":$XN" -screen 0 1500x1100x24 -nolisten tcp > "$WORK/xvfb.log" 2>&1 &
XVFB=$!
sleep 2
unset WAYLAND_DISPLAY; export DISPLAY=":$XN" QT_QPA_PLATFORM=xcb
note "started Xvfb :$XN (1500x1100); DISPLAY=:$XN for everything below"
runblock "$(block references/prerequisites.md 1)" > /dev/null
run '"$EMU" -version | head -1'
export ANDROID_AVD_HOME="$WORK/avd" ANDROID_SERIAL="emulator-$PORT"
note "DEPARTURE: ANDROID_AVD_HOME=<work>/avd and ANDROID_SERIAL=emulator-$PORT, as in the headless walk."
CREATE="$(block references/lifecycle.md 1 | grep AVDMGR | grep -v '^#' | sed "s/-n harness/-n $AVD/")"
run "$CREATE 2>&1 | tail -1"
BOOT="$(block references/lifecycle.md 2 | sed -e "s/-avd harness/-avd $AVD/" -e "s/-port 5554/-port $PORT/" -e "s#/tmp/emulator.log#$WORK/emulator.log#" -e 's/-no-window //')"
note "DEPARTURE: the boot line of lifecycle.md with -no-window taken out (and the AVD name, port, and log path swapped):"
cd "$WORK" || exit 2
runblock "$BOOT"
runblock "$(block references/lifecycle.md 3)"
run '"$ADB" shell getprop sys.boot_completed'
note "the emulator process of this run:"
ps -eo pid=,comm=,args= | awk -v a="-avd $AVD " 'index($0, a) && $2 ~ /qemu/ { $1 = ""; print "   " $0 }'
sleep 3

say "2. which mode it is (block 1 of emulator-ui.md, as written)"
text 'only the headless reply was observed'
runblock "$(block references/emulator-ui.md 1)"

say "3. the host window: the emulator's top-level X windows"
text 'window title that shows the console port'
text 'panel on the right side of a separate window'
note "name, class, and geometry (width x height + x + y) of each:"
windows
note "(the 54 pixel wide window to the right of the display window is the toolbar)"

say "4. the host window is not in screencap, and not in the view hierarchy"
text 'so it never'
import -window root "$WORK/host-full.png"
run '"$ADB" exec-out screencap -p > "$WORK/screencap.png"; identify -format "%f %wx%h\n" "$WORK/screencap.png"'
run '"$ADB" shell wm size'
note "the capture of the whole X display (the host side), cropped to the emulator's windows:"
convert "$WORK/host-full.png" -crop 470x900+90+90 +repage "$OUT/01-host-window.png"
identify -format "    %f %wx%h\n" "$OUT/01-host-window.png"
convert "$WORK/screencap.png" -resize 396x880 "$OUT/02-screencap.png"
note "screencap, scaled from 1080x2400 to the size the display has in the window:"
identify -format "    %f %wx%h\n" "$OUT/02-screencap.png"
note "the display area of the host capture against the screencap, both at 396x880 (RMSE, 0 is identical):"
convert "$WORK/host-full.png" -crop 396x880+100+100 +repage "$WORK/host-display.png"
compare -metric RMSE "$WORK/host-display.png" "$OUT/02-screencap.png" null: 2>&1 | sed 's/^/    /'; echo
note "the 54 pixel strip of the host capture right of the display (the toolbar) is not in screencap: screencap is"
note "exactly the display, 1080x2400, with nothing beside it."
"$ADB" shell am start -W -a android.settings.SETTINGS >/dev/null 2>&1; sleep 2
run '"$ADB" shell uiautomator dump /sdcard/ui-0281.xml'
run '"$ADB" shell cat /sdcard/ui-0281.xml | grep -o "package=\"[^\"]*\"" | sort | uniq -c'
run '"$ADB" shell cat /sdcard/ui-0281.xml | grep -c -i -E "rotate|extended controls|qemu|emulator"'
"$ADB" shell rm /sdcard/ui-0281.xml

say "5. a toolbar action: the two rotate buttons against '\$ADB emu rotate' (Settings in front)"
row 'Rotate left, Rotate right'
text 'Rotate left is three calls'
run '"$ADB" emu help rotate'
note "    start:                                   $(state)"
toolbar 303; note "    click, lower rotate button (Rotate right): $(state)"
toolbar 259; note "    click, upper rotate button (Rotate left):  $(state)"
"$ADB" emu rotate >/dev/null; sleep 3
note "    \$ADB emu rotate:                          $(state)"
toolbar 259; note "    click, upper rotate button (Rotate left):  $(state)"
toolbar 259; note "    click, upper rotate button (Rotate left):  $(state)"
"$ADB" emu rotate >/dev/null; sleep 3
note "    \$ADB emu rotate:                          $(state)"
for i in 1 2 3; do "$ADB" emu rotate >/dev/null; sleep 2; done
note "    \$ADB emu rotate, three calls:             $(state)"
"$ADB" emu rotate >/dev/null; sleep 3
note "    \$ADB emu rotate:                          $(state)"
note "(which button is which was read from the effect: the documentation's Rotate right is the clockwise one,"
note " and the lower button's step equals the step of the console command whose help says clockwise)"

say "6. More opens the Extended controls window"
row More
"$ADB" shell input keyevent KEYCODE_HOME; sleep 2
toolbar 479
windows
import -window root "$WORK/host-more.png"
set -- $(origin '"Extended Controls')
convert "$WORK/host-more.png" -crop "820x620+$1+$2" +repage "$OUT/03-extended-controls.png"
identify -format "    %f %wx%h (the Extended controls window as it opens; its list of panels is on the left)\n" "$OUT/03-extended-controls.png"
run '"$ADB" exec-out screencap -p > "$WORK/screencap-2.png"; identify -format "%f %wx%h\n" "$WORK/screencap-2.png"'
note "(screencap with the Extended controls window open: still the display alone)"

say "7. an extended control: the Battery panel's Charge level against '\$ADB emu power capacity'"
row Battery
run '"$ADB" emu power display'
note "    before:                                         $(level)"
extended 66 112
note "the Battery entry of the list was clicked; the panel:"
import -window root "$WORK/host-battery.png"
set -- $(origin '"Extended Controls')
convert "$WORK/host-battery.png" -crop "820x260+$1+$2" +repage "$OUT/04-battery-panel.png"
identify -format "    %f %wx%h\n" "$OUT/04-battery-panel.png"
extended 328 72; note "    click on the Charge level slider's track:        $(level)"
extended 328 72; note "    click on the Charge level slider's track again:  $(level)"
run '"$ADB" emu power capacity 42'
note "    \$ADB emu power capacity 42:                      $(level)"
run '"$ADB" emu power display'
run '"$ADB" emu power capacity 100'

say "8. teardown by this run's serial"
run '"$ADB" -s emulator-'"$PORT"' emu kill'
sleep 6
note "this run's serial in adb devices afterwards (count): $("$ADB" devices | grep -c "^emulator-$PORT")"
kill "$XVFB" 2>/dev/null; sleep 1
note "X display :$XN afterwards: $([ -e "/tmp/.X11-unix/X$XN" ] && echo still there || echo gone)"
cd / ; rm -rf "$WORK"
note "temporary directory removed: $([ -e "$WORK" ] && echo no || echo yes)"
} 2>&1 | sed -e "s#$SDKREAL#<sdk>#g" -e "s#$WORK#<work>#g" -e "s#$OUT#<out>#g" -e "s#$REPO#<checkout>#g" -e "s#$HOME#<home>#g"
