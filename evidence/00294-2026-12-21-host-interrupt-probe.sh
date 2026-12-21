#!/usr/bin/env bash
# "The other stop" of skills/android-emulator-flow-evidence/references/video.md: a SIGINT sent
# to the host adb client with `kill -INT "$rec"`, where $rec is the background job the recipe
# started. Each case starts the recorder exactly as the recipe's first two lines do, with
# --time-limit 25 added so an ignored signal ends by itself, reads the client's signal
# disposition from /proc, sends the signal, and reports what the client and the recorder did.
#
#   00294-2026-12-21-host-interrupt-probe.sh <port> <work dir>
#
# Cases: (1) a plain bash script, $ADB the one-line wrapper; (2) a plain bash script, $ADB the
# adb binary with -s; (3) the same script after `set -m` (job control on, as in a terminal).
set -u
PORT=$1; WORK=$2
SCRATCH=${SCRATCH:-/tmp/proof-232}; CHECKOUT=/nonexistent
. "$(dirname "$(readlink -f "$0")")/00294-2026-12-21-lib.sh"
mkdir -p "$WORK" && cd "$WORK" || exit 2
WRAP=$ADB; BIN="$HOME/Android/Sdk/platform-tools/adb -s emulator-$PORT"

one() { # one <label> <adb command words> <set -m: yes|no>
  local label=$1 adb=$2 monitor=$3
  echo "---- $label"
  cat > case.sh <<CASE
ADB="$adb"
echo "the script's own shell at entry: SigIgn mask \$(awk '/^SigIgn/ {print \$2}' /proc/\$\$/status); SIGINT ignored: \$(( (0x\$(awk '/^SigIgn/ {print \$2}' /proc/\$\$/status) >> 1) & 1 ))"
[ "$monitor" = yes ] && set -m
\$ADB shell screenrecord --verbose --time-limit 25 /sdcard/p232-hi.mp4 > rec.log 2>&1 &
rec=\$!
for i in \$(seq 1 50); do grep -q "Content area" rec.log && break; sleep 0.2; done
\$ADB shell input swipe 540 1600 540 800 300; \$ADB shell input swipe 540 800 540 1600 300
ign=\$(awk '/^SigIgn/ {print \$2}' /proc/\$rec/status)
echo "host client process: \$(cat /proc/\$rec/comm); SigIgn mask \$ign; SIGINT ignored: \$(( (0x\$ign >> 1) & 1 ))"
t0=\${EPOCHREALTIME/./}
kill -INT "\$rec"; echo "[kill -INT \"\\\$rec\" exit \$?]"
for i in \$(seq 1 25); do kill -0 "\$rec" 2>/dev/null || break; sleep 0.2; done
if kill -0 "\$rec" 2>/dev/null; then echo "the host client is still running 5 s after the signal"; else echo "the host client was gone within \$(( (\${EPOCHREALTIME/./} - t0) / 1000 )) ms"; fi
echo "recorder on the device right after: pidof prints '\$(\$ADB shell pidof screenrecord | tr -d '\\r')'"
wait "\$rec"; echo "[wait on the host client: status \$?; \$(( (\${EPOCHREALTIME/./} - t0) / 1000 )) ms after the signal]"
for i in \$(seq 1 150); do [ -z "\$(\$ADB shell pidof screenrecord | tr -d '\\r')" ] && break; sleep 0.2; done
echo "recorder gone \$(( (\${EPOCHREALTIME/./} - t0) / 1000 )) ms after the signal"
grep -n 'Time limit reached\|Encoder stopping' rec.log | sed 's/^/    > /'
\$ADB pull /sdcard/p232-hi.mp4 hi.mp4 > /dev/null; \$ADB shell rm -f /sdcard/p232-hi.mp4
CASE
  bash ./case.sh
  ffprobe -v error -count_frames -select_streams v:0 -show_entries stream=nb_frames,nb_read_frames -of default=nw=1 hi.mp4 2>&1 | tr '\n' ' '; echo
  rm -f hi.mp4
  echo
}
{
echo "== host interrupt probe; $(date -u +%Y-%m-%dT%H:%M:%SZ); API $($ADB shell getprop ro.build.version.sdk | tr -d '\r'); bash $BASH_VERSION; $("$HOME/Android/Sdk/platform-tools/adb" version | sed -n 2p)"
echo "== paths printed as <scratch> and <home>"
echo "== the two lines every case starts with, from video.md plus --time-limit 25:"
echo '    | $ADB shell screenrecord --verbose --time-limit 25 /sdcard/p232-hi.mp4 > rec.log 2>&1 &'
echo '    | rec=$!'
echo
one "case 1: a plain bash script; \$ADB is the one-line wrapper script" "$WRAP" no
one "case 2: a plain bash script; \$ADB is the adb binary with -s" "$BIN" no
one "case 3: the same as case 2 after 'set -m' (job control on)" "$BIN" yes
one "case 4: case 2 again (repeat)" "$BIN" no
trap '' INT
one "case 5: the same as case 3, started from a shell that already ignores SIGINT" "$BIN" yes
} 2>&1 | redact
