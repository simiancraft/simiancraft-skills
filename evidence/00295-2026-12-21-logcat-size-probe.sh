#!/usr/bin/env bash
# When is the logcat buffer 2 MiB? Boots one newly made emulator and reads `logcat -g` and
# sys.boot_completed twice a second, printing a line whenever either answer changes, then prints
# the two lines the emulator itself logs at that point. adb only; nothing on the device is set.
# Usage: logcat-size-probe.sh <avd home> <avd name> <port> <seconds> [more serials to read once at the end]
set -u
export ANDROID_AVD_HOME=$1; NAME=$2 PORT=$3 SECS=$4; shift 4
SDK=$HOME/Android/Sdk; ADB="$SDK/platform-tools/adb"; S=emulator-$PORT
[ -n "$NAME" ] && [ -n "$PORT" ] || exit 2
echo "# logcat buffer size across one boot; $(date -u +%Y-%m-%dT%H:%MZ)"
echo "# $("$SDK/emulator/emulator" -version 2>/dev/null | grep -oE 'version [0-9.]+' | head -1 | sed 's/^/emulator /'); $("$ADB" version | head -1)"
echo "# device: $S, an AVD made for this probe (API 34 google_apis x86_64, pixel_6), started with -no-window -no-audio -no-boot-anim -no-snapshot"
echo no | "$SDK/cmdline-tools/bootstrap/bin/avdmanager" create avd -n "$NAME" -k "system-images;android-34;google_apis;x86_64" -d pixel_6 > /dev/null 2>&1 || { echo "no AVD"; exit 3; }
LOG=$(mktemp)
setsid nohup "$SDK/emulator/emulator" -avd "$NAME" -port "$PORT" -no-window -no-audio -no-boot-anim -no-snapshot -gpu swiftshader_indirect > "$LOG" 2>&1 < /dev/null &
t0=$EPOCHREALTIME; last=
echo "seconds since the emulator was started (read after both answers came back; each read is cut off at 2 s) | sys.boot_completed | the main line of logcat -g"
while :; do
  b=$(timeout 2 "$ADB" -s "$S" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r'); g=$(timeout 2 "$ADB" -s "$S" logcat -g 2>/dev/null | grep '^main' | sed -E 's/ \(.*//')
  now=$EPOCHREALTIME; el=$(awk -v a="$t0" -v b="$now" 'BEGIN{printf "%.1f", b-a}')   # stamped after both reads returned
  [ "${el%.*}" -ge "$SECS" ] && break
  cur="[${b}] ${g:-no answer}"
  [ "$cur" != "$last" ] && { printf '%6s s | %s\n' "$el" "$cur"; last=$cur; }
  sleep 0.5
done
echo
echo "the emulator's own log around boot completion:"
grep -nE "Boot completed|logcat buffer size" "$LOG" | sed -E 's/^/    /'
echo
echo "one read at the end, this emulator and any others named:"
for s in "$S" "$@"; do echo "    $s: $("$ADB" -s "$s" logcat -g 2>&1 | grep '^main' | sed -E 's/ \(.*//')"; done
"$ADB" -s "$S" emu kill > /dev/null 2>&1; rm -f "$LOG"
echo "emulator $S stopped"
