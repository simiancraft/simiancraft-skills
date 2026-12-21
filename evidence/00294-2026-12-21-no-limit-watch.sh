#!/usr/bin/env bash
# video.md, "The other stop works only with job control": "With --time-limit 0 on the API 34
# and API 36 images there is no limit to reach." This starts the recorder from a plain bash
# script as the recipe's first two lines do, with --time-limit 0, sends `kill -INT "$rec"`,
# and reads the client and the recorder at intervals until 200 s after the signal (past the
# default 180-second limit). Then the on-device interrupt ends it and the file is decoded.
# A bounded watch: it shows the recorder outliving the default limit, not that it never ends.
#
#   00294-2026-12-21-no-limit-watch.sh <port> <work dir>
set -u
PORT=$1; WORK=$2
SCRATCH=${SCRATCH:-/tmp/proof-232}; CHECKOUT=/nonexistent
. "$(dirname "$(readlink -f "$0")")/00294-2026-12-21-lib.sh"
mkdir -p "$WORK" && cd "$WORK" || exit 2
{
echo "== no-limit watch; $(date -u +%Y-%m-%dT%H:%M:%SZ); API $($ADB shell getprop ro.build.version.sdk | tr -d '\r'); bash $BASH_VERSION"
echo "== paths printed as <scratch> and <home>"
echo "== this script's own shell at entry: SIGINT ignored: $(( (0x$(awk '/^SigIgn/ {print $2}' /proc/$$/status) >> 1) & 1 )); job control: $(case $- in *m*) echo on;; *) echo off;; esac)"
$ADB shell am start -a android.settings.SETTINGS > /dev/null 2>&1; sleep 2
echo '$ $ADB shell screenrecord --verbose --time-limit 0 /sdcard/p232-nl.mp4 > rec.log 2>&1 &'
$ADB shell screenrecord --verbose --time-limit 0 /sdcard/p232-nl.mp4 > rec.log 2>&1 &
rec=$!
for i in $(seq 1 50); do grep -q "Content area" rec.log && break; sleep 0.2; done
if ! grep -q "Content area" rec.log; then echo "the recorder did not start:"; sed 's/^/    > /' rec.log; wait "$rec"; echo "[exit $?]"; exit 0; fi
ign=$(awk '/^SigIgn/ {print $2}' /proc/$rec/status)
echo "host client: SIGINT ignored: $(( (0x$ign >> 1) & 1 ))"
t0=$(now)
kill -INT "$rec"; echo "[kill -INT \"\$rec\" exit $?]"
for at in 5 60 120 170 185 200; do
  while [ $(( ($(now) - t0) / 1000 )) -lt "$at" ]; do
    $ADB shell input swipe 540 1600 540 800 200; $ADB shell input swipe 540 800 540 1600 200; sleep 1
  done
  echo "$(( ($(now) - t0) / 1000 )) s after the signal: host client $(kill -0 "$rec" 2>/dev/null && echo running || echo gone); pidof screenrecord prints '$($ADB shell pidof screenrecord | tr -d '\r')'"
done
r $ADB shell pkill -INT screenrecord
wait "$rec"; echo "[wait on the host client: status $?; $(( ($(now) - t0) / 1000 )) s after the signal]"
grep -n 'Time limit reached\|Encoder stopping' rec.log | sed 's/^/    > /'
$ADB pull /sdcard/p232-nl.mp4 nl.mp4 > /dev/null; $ADB shell rm -f /sdcard/p232-nl.mp4
probe nl.mp4
rm -f nl.mp4
} 2>&1 | redact
