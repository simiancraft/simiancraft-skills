#!/usr/bin/env bash
# A variant of 00294-2026-12-21-first-boot-trial.sh with one change: instead of the harness's
# readiness block, which reads sys.boot_completed once every five seconds, it reads the property
# every 0.2 s and starts the recipe as the next command. This puts the first recording inside
# the one to two and a half seconds after sys.boot_completed in which the sdcard-ready watch
# saw writes under /sdcard/ refused. The next two recordings follow on the same boot.
#
# The stored script's own description follows.
# First recording after the first boot of a newly created AVD, started as the next command
# after the harness's readiness block (no extra settling time), then two more recordings on the
# same boot. video.md reports one damaged recording of 23, "the first recording after the first
# boot of a newly created API 30 AVD"; this repeats that situation.
#
#   00294-2026-12-21-first-boot-trial-tight-poll.sh <checkout> <port> <avd name> <work dir>
#
# The AVD must exist and never have been booted (ANDROID_AVD_HOME names a private directory).
# The emulator is started with the flags of android-emulator-harness references/lifecycle.md,
# without the `sg kvm -c` wrapper (this user is in the kvm group), on <port>, and is stopped by
# serial at the end. The recipe is the "Start, drive, stop, pull" block of video.md cut from the
# file at HEAD; its drive here is three adb commands, with no Maestro.
set -u
CHECKOUT=$1; PORT=$2; AVD=$3; WORK=$4
SCRATCH=${SCRATCH:-/tmp/proof-232}
. "$(dirname "$(readlink -f "$0")")/00294-2026-12-21-lib.sh"
mkdir -p "$WORK" && cd "$WORK" || exit 2
EMU=$HOME/Android/Sdk/emulator/emulator

{
echo "== first-boot trial, tight poll; head $(git -C "$CHECKOUT" rev-parse HEAD); $(date -u +%Y-%m-%dT%H:%M:%SZ)"
echo "== paths printed as <checkout>, <scratch>, and <home>; carriage returns from adb stripped"
echo "== AVD $AVD on port $PORT; files in its directory before the boot: $(ls "$ANDROID_AVD_HOME/$AVD.avd" | tr '\n' ' ')"
setsid nohup "$EMU" -avd "$AVD" -no-window -no-audio -no-boot-anim -no-snapshot \
  -gpu swiftshader_indirect -accel on -port "$PORT" > "$SCRATCH/emu-$PORT.log" 2>&1 < /dev/null &
echo "the harness readiness block reads sys.boot_completed once every five seconds:"
block "$HARNESS/references/lifecycle.md" '^## Wait for readiness' | sed -n '1,4p' | sed 's/^/    | /'
echo "here the same read is made every 0.2 s, and the three settings lines of the block are left out:"
echo '    | $ADB wait-for-device'
echo '    | until [ "$($ADB shell getprop sys.boot_completed 2>/dev/null | tr -d '"'\\r'"')" = "1" ]; do sleep 0.2; done'
$ADB wait-for-device
until [ "$($ADB shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = "1" ]; do sleep 0.2; done
echo "the tight read ended; sys.boot_completed=$($ADB shell getprop sys.boot_completed | tr -d '\r'); API $($ADB shell getprop ro.build.version.sdk | tr -d '\r') $($ADB shell getprop ro.product.cpu.abi | tr -d '\r'); uptime $($ADB shell cat /proc/uptime | cut -d' ' -f1) s"
block "$REF/video.md" '^## Start, drive, stop, pull' > recipe.raw
cat > drive.sh <<'EOF'
$ADB shell am start -a android.settings.SETTINGS > /dev/null; sleep 2
$ADB exec-out screencap -p > trial/still-$k.png
$ADB shell am start -a android.settings.WIFI_SETTINGS > /dev/null; sleep 2
$ADB shell input keyevent KEYCODE_HOME; sleep 1
EOF
mkdir -p trial
for k in 1 2 3; do
  echo
  echo "---- recording $k of this boot (uptime at the recorder's start: $($ADB shell cat /proc/uptime | cut -d' ' -f1) s)"
  sed -e "s|sign-in/video/flow.mp4|trial/flow-$k.mp4|" -e 's|mkdir -p sign-in/video|:|' -e 's/exit 1; }/return 1; }/' -e 's|^# \.\.\. drive the flow.*$|. ./drive.sh|' recipe.raw > recipe.sh
  . ./recipe.sh; echo "[recipe status $?]"
  grep -n 'Encoder stopping\|Unable\|rror' rec.log | sed 's/^/    > /'
  test -s trial/still-$k.png && file trial/still-$k.png
  probe trial/flow-$k.mp4
  ffmpeg -v error -y -i trial/flow-$k.mp4 -vf "select='not(mod(n,12))',scale=160:-1,tile=10x1" -frames:v 1 -update 1 sheet-$k.png; echo "[frame sheet exit $?]"
done
echo
r "$HOME/Android/Sdk/platform-tools/adb" -s "emulator-$PORT" emu kill
} 2>&1 | redact
