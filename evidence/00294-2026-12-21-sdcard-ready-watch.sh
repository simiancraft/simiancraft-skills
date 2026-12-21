#!/usr/bin/env bash
# video.md: "On a first boot, /sdcard/ may not be ready yet." This measures when the shell user
# can first create a file under /sdcard/ on one boot of an AVD, against the moment
# sys.boot_completed turns 1 (what the harness's readiness check waits for). It does not run
# the recipe; the first-boot trial does that.
#
#   00294-2026-12-21-sdcard-ready-watch.sh <port> <avd name> <work dir>
#
# ANDROID_AVD_HOME names a private directory. The emulator is started with the flags of
# android-emulator-harness references/lifecycle.md, without the `sg kvm -c` wrapper, and is
# stopped by serial at the end. From the moment adb answers, about four times a second, it reads
# /proc/uptime and sys.boot_completed and tries `touch /sdcard/p232-w`; a line is printed each
# time the answer changes. It stops five seconds after the first write that works, or at 120 s.
set -u
PORT=$1; AVD=$2; WORK=$3
SCRATCH=${SCRATCH:-/tmp/proof-232}; CHECKOUT=/nonexistent
. "$(dirname "$(readlink -f "$0")")/00294-2026-12-21-lib.sh"
mkdir -p "$WORK" && cd "$WORK" || exit 2
EMU=$HOME/Android/Sdk/emulator/emulator
{
echo "== sdcard ready watch; $(date -u +%Y-%m-%dT%H:%M:%SZ); AVD $AVD on port $PORT"
echo "== paths printed as <scratch> and <home>; carriage returns from adb stripped"
echo "== files in the AVD directory before this boot: $(ls "$ANDROID_AVD_HOME/$AVD.avd" | tr '\n' ' ')"
echo "== emulators attached to adb when this one starts: $("$HOME/Android/Sdk/platform-tools/adb" devices | grep -c '^emulator-')"
setsid nohup "$EMU" -avd "$AVD" -no-window -no-audio -no-boot-anim -no-snapshot \
  -gpu swiftshader_indirect -accel on -port "$PORT" > "$SCRATCH/emu-$PORT.log" 2>&1 < /dev/null &
last=""; ok_at=""; t_end=$(( $(date +%s) + 120 ))
while [ "$(date +%s)" -lt "$t_end" ]; do
  out=$($ADB shell 'u=$(cut -d" " -f1 /proc/uptime); b=$(getprop sys.boot_completed); m=$(touch /sdcard/p232-w 2>&1); echo "$u|${b:-0}|$?|$m"' 2>/dev/null | tr -d '\r')
  [ -z "$out" ] && { sleep 0.25; continue; }
  IFS='|' read -r up boot st msg <<< "$out"
  key="$boot|$st|$msg"
  if [ "$key" != "$last" ]; then
    echo "uptime $up s: sys.boot_completed=$boot; touch /sdcard/p232-w exit $st${msg:+; $msg}"
    last=$key
  fi
  if [ "$st" = 0 ] && [ -z "$ok_at" ]; then ok_at=$(date +%s); fi
  [ -n "$ok_at" ] && [ $(( $(date +%s) - ok_at )) -ge 5 ] && break
  sleep 0.25
done
echo "last read: uptime $up s: sys.boot_completed=$boot; touch exit $st"
echo "API $($ADB shell getprop ro.build.version.sdk | tr -d '\r') $($ADB shell getprop ro.product.cpu.abi | tr -d '\r')"
$ADB shell rm -f /sdcard/p232-w
r "$HOME/Android/Sdk/platform-tools/adb" -s "emulator-$PORT" emu kill
} 2>&1 | redact
