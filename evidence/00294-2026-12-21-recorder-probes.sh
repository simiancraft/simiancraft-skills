#!/usr/bin/env bash
# Probes each statement skills/android-emulator-flow-evidence/references/video.md makes about
# `adb shell screenrecord` on one booted emulator, and the screencap statements of
# screenshots.md. Read-only toward the checkout; writes only under the work directory and
# /sdcard/p232-* on the emulator, which it removes.
#
#   00294-2026-12-21-recorder-probes.sh <checkout> <port> <work dir>
#
# $ADB is a one-line wrapper that adds this emulator's serial.
set -u
CHECKOUT=$1; PORT=$2; WORK=$3
SCRATCH=${SCRATCH:-/tmp/proof-232}
. "$(dirname "$(readlink -f "$0")")/00294-2026-12-21-lib.sh"
mkdir -p "$WORK" && cd "$WORK" || exit 2

# start <device path> [recorder options...]: start a --verbose recorder in the background, wait
# for its last setup line as video.md does, and leave its host pid in $rec and its log in $log.
n=0
start() {
  n=$((n+1)); log=rec-$n.log; local path=$1; shift
  $ADB shell screenrecord --verbose "$@" "$path" > "$log" 2>&1 &
  rec=$!
  for i in $(seq 1 50); do grep -q "Content area" "$log" && break; sleep 0.2; done
  grep -q "Content area" "$log" && echo "[recorder $n set up after try $i]" || echo "[recorder $n never printed its setup lines]"
}
stir() { # change the screen for about <n> seconds
  local end=$(( $(date +%s) + $1 ))
  while [ "$(date +%s)" -lt "$end" ]; do $ADB shell input swipe 540 1600 540 800 200; $ADB shell input swipe 540 800 540 1600 200; done
}

{
echo "== recorder probes; head $(git -C "$CHECKOUT" rev-parse HEAD); $(date -u +%Y-%m-%dT%H:%M:%SZ)"
echo "== paths printed as <checkout>, <scratch>, and <home>; carriage returns from adb stripped"
echo "== image: API $($ADB shell getprop ro.build.version.sdk | tr -d '\r') $($ADB shell getprop ro.product.cpu.abi | tr -d '\r'); $("$HOME/Android/Sdk/emulator/emulator" -version 2>/dev/null | head -1); $(ffprobe -version | head -1 | cut -d' ' -f1-3)"
echo
$ADB shell am start -a android.settings.SETTINGS > /dev/null 2>&1; sleep 2

echo "---- A. help text: the lines video.md and screenshots.md quote"
$ADB shell screenrecord --help > help.txt 2>&1
grep -n -i -E 'screenrecord v|Records the device|time-limit|Default|maximum|Set to 0|Ctrl-C|bit-rate|--size|bugreport|verbose' -A1 help.txt | sed 's/^/    /'
$ADB shell screencap -h > screencap-help.txt 2>&1
sed 's/^/    screencap -h | /' screencap-help.txt
$ADB shell pkill --help 2>&1 | head -12 | sed 's/^/    pkill --help | /'
echo

echo "---- B. stop with no recorder running"
r $ADB shell pidof screenrecord
r $ADB shell pkill -INT screenrecord
echo

echo "---- C. a path the shell cannot write, and a directory that does not exist"
for p in /data/p232-flow.mp4 /sdcard/p232-no-such-dir/flow.mp4; do
  printf '$ $ADB shell screenrecord --verbose %s\n' "$p"; timeout 20 $ADB shell screenrecord --verbose "$p" 2>&1 | sed 's/^/    > /'; echo "[exit ${PIPESTATUS[0]}]"
done
echo

echo "---- D. --time-limit 200 and --time-limit 0 (each stopped after about 3 s when accepted)"
for t in 200 0; do
  printf '$ $ADB shell screenrecord --verbose --time-limit %s /sdcard/p232-limit.mp4\n' "$t"
  $ADB shell screenrecord --verbose --time-limit "$t" /sdcard/p232-limit.mp4 > limit-$t.log 2>&1 &
  lp=$!; sleep 3
  if $ADB shell pidof screenrecord > /dev/null; then echo "    still recording after 3 s: accepted"; $ADB shell pkill -INT screenrecord; fi
  wait $lp; echo "[exit $?]"; sed 's/^/    > /' limit-$t.log
done
$ADB shell rm -f /sdcard/p232-limit.mp4
echo

echo "---- E. the limit reached: --time-limit 4, never interrupted, screen kept changing"
start /sdcard/p232-e.mp4 --time-limit 4
t0=$(now); stir 6 & sp=$!; wait "$rec"; echo "[the recorder exited by itself with status $? after $(( $(now) - t0 )) ms]"; wait $sp
sed 's/^/    > /' "$log"
r $ADB pull /sdcard/p232-e.mp4 e.mp4; probe e.mp4
echo

echo "---- F. a pull before the stop, then the same recording pulled after it"
start /sdcard/p232-f.mp4
stir 3
r $ADB pull /sdcard/p232-f.mp4 f-before-stop.mp4
r $ADB shell pkill -INT screenrecord
wait "$rec"; echo "[wait on the recorder: status $?]"
r $ADB pull /sdcard/p232-f.mp4 f-after-stop.mp4
echo "before the stop:"; probe f-before-stop.mp4
echo "after the stop:"; probe f-after-stop.mp4
echo "closing lines of the recorder log:"; tail -4 "$log" | sed 's/^/    > /'
echo

echo "---- G. a screen that does not change for five seconds"
$ADB shell am start -a android.settings.SETTINGS > /dev/null 2>&1; sleep 3
start /sdcard/p232-g.mp4
sleep 5
$ADB shell pkill -INT screenrecord; wait "$rec"; echo "[wait: status $?]"
$ADB pull /sdcard/p232-g.mp4 g.mp4 > /dev/null; probe g.mp4
echo

echo "---- H. about six seconds of scrolling: size, bit rate line, streams"
start /sdcard/p232-h.mp4
t0=$(now); stir 6
$ADB shell pkill -INT screenrecord; wait "$rec"; echo "[wait: status $?; recorded for $(( $(now) - t0 )) ms of wall time]"
grep -n 'Configuring recorder\|Display is\|Content area' "$log" | sed 's/^/    > /'
$ADB pull /sdcard/p232-h.mp4 h.mp4 > /dev/null; probe h.mp4
echo

echo "---- I. two recorders at once, and what one pkill does"
start /sdcard/p232-i1.mp4; rec1=$rec
start /sdcard/p232-i2.mp4; rec2=$rec
r $ADB shell pidof screenrecord
stir 2
r $ADB shell pkill -INT screenrecord
wait $rec1; echo "[first recorder: status $?]"; wait $rec2; echo "[second recorder: status $?]"
r $ADB shell pidof screenrecord
$ADB pull /sdcard/p232-i1.mp4 i1.mp4 > /dev/null; $ADB pull /sdcard/p232-i2.mp4 i2.mp4 > /dev/null
echo "first:"; probe i1.mp4; echo "second:"; probe i2.mp4
echo

echo "---- J. the other stop: SIGINT to the host adb client"
start /sdcard/p232-j.mp4
stir 3
printf '$ kill -INT "$rec"\n'; kill -INT "$rec"; t0=$(now); wait "$rec"; echo "[the host client exited with status $? after $(( $(now) - t0 )) ms]"
for i in $(seq 1 50); do
  pid=$($ADB shell pidof screenrecord | tr -d '\r'); echo "    pidof at $(( $(now) - t0 )) ms: '${pid}'"; [ -z "$pid" ] && break; sleep 0.2
done
$ADB pull /sdcard/p232-j.mp4 j.mp4 > /dev/null; probe j.mp4
echo "closing lines of the recorder log:"; tail -3 "$log" | sed 's/^/    > /'
echo

echo "---- K. a still taken while a recording runs"
start /sdcard/p232-k.mp4
stir 1
$ADB exec-out screencap -p > k-still.png; echo "[screencap exit $?]"
test -s k-still.png && file k-still.png
stir 1
$ADB shell pkill -INT screenrecord; wait "$rec"; echo "[wait: status $?]"
$ADB pull /sdcard/p232-k.mp4 k.mp4 > /dev/null; probe k.mp4
echo

echo "---- L. a failed capture leaves an empty file (screenshots.md): screencap against a serial that is not attached"
printf '$ adb -s emulator-5598 exec-out screencap -p > l-still.png\n'
timeout 10 "$HOME/Android/Sdk/platform-tools/adb" -s emulator-5598 exec-out screencap -p > l-still.png 2> l-err.txt; echo "[exit $?]"; sed 's/^/    > /' l-err.txt
printf '$ test -s l-still.png && file l-still.png\n'; test -s l-still.png && file l-still.png; echo "[exit $?]"; ls -l l-still.png | awk '{print "    size " $5 " bytes"}'
echo

echo "---- M. a recording given a .webm name"
start /sdcard/p232-m.webm
stir 2
$ADB shell pkill -INT screenrecord; wait "$rec"; echo "[wait: status $?]"
$ADB pull /sdcard/p232-m.webm m.webm > /dev/null; r file m.webm; probe m.webm
echo

echo "---- N. --bugreport: the first frame and a later frame, saved as n-first.png and n-later.png"
start /sdcard/p232-n.mp4 --bugreport
stir 3
$ADB shell pkill -INT screenrecord; wait "$rec"; echo "[wait: status $?]"
$ADB pull /sdcard/p232-n.mp4 n.mp4 > /dev/null; probe n.mp4
ffmpeg -v error -y -i n.mp4 -vf "select='eq(n,0)'" -frames:v 1 -update 1 n-first.png; echo "[first frame exit $?]"
ffmpeg -v error -y -i n.mp4 -vf "select='eq(n,30)'" -frames:v 1 -update 1 n-later.png; echo "[later frame exit $?]"
echo

echo "---- O. clean up"
r $ADB shell 'rm -f /sdcard/p232-*; ls /sdcard/ | grep -c p232'
r $ADB shell pidof screenrecord
} 2>&1 | redact
