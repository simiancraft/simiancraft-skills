#!/usr/bin/env bash
# video.md at 451113b says the recorder's source parses an --output-format option the help does
# not list, with six values, "read in the source, not run here". This runs it: one recording per
# value on one booted emulator, plus a recording with no format option, a value the source does
# not name, and the option together with a file name of another format. Read-only for the
# repository; on the device it writes and removes files under /sdcard/.
#
#   00294-2026-12-21-output-format-probe-v2.sh <port> <work dir>
#
# v2: the first version (00294-2026-12-21-output-format-probe.sh) had no bounded stop, and on
# the API 34 image the two frame formats ran on past --time-limit until stopped by hand. This
# version checks each recorder a fixed time after its limit and, if it is still running, stops it
# with pkill -INT and says so; it prints how long each recorder ran; and it pulls a file only
# when it is under 60 MB, reading the first 16 bytes on the device otherwise.
#
# $ADB is a one-line wrapper that adds this emulator's serial (see 00294-2026-12-21-lib.sh).
set -u
PORT=$1; WORK=$2
SCRATCH=${SCRATCH:-/tmp/proof3-232}; CHECKOUT=${CHECKOUT:-/nonexistent-checkout}
. "$(dirname "$(readlink -f "$0")")/00294-2026-12-21-lib.sh"
mkdir -p "$WORK" && cd "$WORK" || exit 2
[ -z "$(ls -A .)" ] || { echo "work directory is not empty"; exit 2; }

read_back() { # read_back <local file>
  printf '    host size: %s bytes\n' "$(stat -c %s "$1")"
  printf '    file(1):   %s\n' "$(file -b "$1" | cut -c1-110)"
  printf '    first 16 bytes: %s\n' "$(head -c 16 "$1" | xxd -p | sed 's/../& /g')"
  printf '    ffprobe:   %s\n' "$(ffprobe -v error -count_frames -select_streams v:0 -show_entries format=format_name:format_tags=major_brand:stream=codec_name,width,height,nb_read_frames -of default=nw=1 "$1" 2>&1 | tr '\n' ' ' | cut -c1-260)"
}
one() { # one <label> <device file> <seconds> <swipes> [recorder arguments...]
  local label=$1 dev=$2 secs=$3 swipes=$4; shift 4
  echo "-- $label"
  $ADB shell rm -f "$dev"
  ( sleep 0.7; i=0; while [ "$i" -lt "$swipes" ]; do $ADB shell input swipe 540 1700 540 700 150; $ADB shell input swipe 540 700 540 1700 150; i=$((i+1)); done ) &
  local mover=$!
  rm -f watchdog.txt
  ( sleep $((secs + 6))
    if [ -n "$($ADB shell pidof screenrecord | tr -d '\r')" ]; then
      $ADB shell pkill -INT screenrecord
      echo "    still running $((secs + 6)) s after its start, with a limit of $secs s; stopped with pkill -INT" > watchdog.txt
    fi ) &
  local dog=$!
  local t0; t0=$(now)
  printf '    $ adb shell screenrecord --time-limit %s %s %s\n' "$secs" "$*" "$dev"
  $ADB shell "screenrecord --time-limit $secs $* $dev; echo \"[recorder exit \$?]\"" 2>&1 | sed 's/^/    > /'
  echo "    the recorder returned after $(( $(now) - t0 )) ms"
  wait "$mover" "$dog"
  [ -f watchdog.txt ] && cat watchdog.txt || echo "    ended without being stopped"
  local listing; listing=$($ADB shell ls -l "$dev" 2>&1)
  printf '    on the device: %s\n' "$listing"
  local size; size=$(printf '%s' "$listing" | awk '{print $5}')
  local name; name=$(basename "$dev")
  case $size in ''|*[!0-9]*) echo "    not pulled: no file";;
    *) if [ "$size" -gt 60000000 ]; then echo "    not pulled: larger than 60 MB"; printf '    first 16 bytes, read on the device: %s\n' "$($ADB exec-out head -c 16 "$dev" | xxd -p | sed 's/../& /g')"
       else $ADB pull "$dev" "./$name" > pull.log 2>&1; echo "    pull exit $?"; [ -f "./$name" ] && read_back "./$name"; fi;;
  esac
  $ADB shell rm -f "$dev"
  echo
}
{
echo "== output-format probe, version 2; $(date -u +%Y-%m-%dT%H:%M:%SZ)"
echo "== paths printed as <scratch> and <home>; carriage returns from adb stripped"
echo "== host: $("$HOME/Android/Sdk/emulator/emulator" -version 2>/dev/null | head -1)"
echo "== host: $("$HOME/Android/Sdk/platform-tools/adb" version | head -1); $(ffprobe -version | head -1 | cut -d' ' -f1-3)"
echo "== device: sdk $($ADB shell getprop ro.build.version.sdk), abi $($ADB shell getprop ro.product.cpu.abi), release $($ADB shell getprop ro.build.version.release), build $($ADB shell getprop ro.build.id), uptime $($ADB shell cat /proc/uptime | cut -d' ' -f1) s"
echo
echo "---- A. the help on this image"
$ADB shell screenrecord --help > help.txt 2>&1
echo "first non-empty line: $(grep -m1 . help.txt)"
echo "lines of help: $(wc -l < help.txt)"
echo "lines naming output-format: $(grep -c -- 'output-format' help.txt)"
echo "lines naming webm, h264, 3gpp, or frames: $(grep -ciE 'webm|h264|3gpp|frames' help.txt)"
echo "lines naming mp4: $(grep -c 'mp4' help.txt)"
grep -n 'mp4' help.txt | sed 's/^/    > /'
echo "the options the help lists: $(grep -oE '^ *--[a-z-]+' help.txt | tr -d ' ' | paste -sd' ')"
echo
echo "---- B. a moving screen: the Settings list, swiped up and down during each recording"
$ADB shell am start -W -a android.settings.SETTINGS 2>&1 | grep -E 'Status|Activity' | sed 's/^/    > /'
sleep 2
echo
echo "---- C. one recording per case (3 seconds each; 1 second for the two frame formats)"
one "no format option (what the recipe does)"              /sdcard/of-default.mp4   3 3
one "--output-format mp4"                                  /sdcard/of-mp4.mp4       3 3 --output-format mp4
one "--output-format h264"                                 /sdcard/of-h264.h264     3 3 --output-format h264
one "--output-format webm"                                 /sdcard/of-webm.webm     3 3 --output-format webm
one "--output-format 3gpp"                                 /sdcard/of-3gpp.3gp      3 3 --output-format 3gpp
one "--output-format frames"                               /sdcard/of-frames.bin    1 1 --output-format frames
one "--output-format raw-frames"                           /sdcard/of-rawframes.bin 1 1 --output-format raw-frames
one "--output-format gif (not one of the six values)"      /sdcard/of-gif.gif       3 0 --output-format gif
one "--output-format webm with a file named .mp4"          /sdcard/of-named.mp4     3 3 --output-format webm
one "no format option with a file named .webm"             /sdcard/of-named.webm    3 3
echo "---- D. afterwards"
echo "recorders still running: $($ADB shell pidof screenrecord | wc -w)"
echo "files left under /sdcard/ by this probe: $($ADB shell 'ls /sdcard/ | grep -c "^of-"')"
} 2>&1 | redact
