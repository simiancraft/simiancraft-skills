#!/usr/bin/env bash
# More cases for "The other stop works only with job control" in
# skills/android-emulator-flow-evidence/references/video.md. The stored
# 00294-2026-12-21-host-interrupt-probe.sh has cases 1 to 5 (bash scripts); this adds the ways
# of starting the recipe that the paragraph describes from a `sleep` job only, with the real
# adb client and a real recorder:
#
#   6. `bash -c` with the text                          (the paragraph: "seen with a sleep job")
#   7. an `sh` script                                   (the same)
#   8. an `sh` script that runs `set -m` first          (the paragraph: "the sleep job still ignored")
#   9. a bash script, with `set -m`, that another bash script starts with `&`
#  10. an interactive bash on a terminal (a pty from script(1)), nothing set by hand
#
#   00294-2026-12-21-host-interrupt-more-cases.sh <port> <work dir>
#
# Every case starts the recorder with the recipe's first two lines plus --time-limit 25, so an
# ignored signal ends by itself. The case text is plain POSIX sh so the same file runs under
# bash and dash; times are whole tenths of a second counted by the poll, not a clock read.
set -u
PORT=$1; WORK=$2
SCRATCH=${SCRATCH:-/tmp/proof-232}; CHECKOUT=/nonexistent
. "$(dirname "$(readlink -f "$0")")/00294-2026-12-21-lib.sh"
mkdir -p "$WORK" && cd "$WORK" || exit 2
BIN="$HOME/Android/Sdk/platform-tools/adb -s emulator-$PORT"

cat > case.sh <<CASE
ADB="$BIN"
ign() { awk '/^SigIgn/ {print \$2}' /proc/\$1/status; }
bit() { echo \$(( (0x\$1 >> 1) & 1 )); }
e=\$(ign \$\$)
echo "the shell at entry: \$(readlink /proc/\$\$/exe | sed 's#.*/##'); SIGINT ignored: \$(bit \$e); options \$-; stdin is a terminal: \$([ -t 0 ] && echo yes || echo no)"
[ "\${MON:-no}" = yes ] && set -m
case \$- in *m*) echo "job control (monitor) is on";; *) echo "job control (monitor) is off";; esac
\$ADB shell screenrecord --verbose --time-limit 25 /sdcard/p232-hi.mp4 > rec.log 2>&1 &
rec=\$!
i=0; while [ \$i -lt 50 ]; do grep -q "Content area" rec.log && break; sleep 0.2; i=\$((i+1)); done
\$ADB shell input swipe 540 1600 540 800 300; \$ADB shell input swipe 540 800 540 1600 300
echo "host client process: \$(cat /proc/\$rec/comm); SIGINT ignored: \$(bit \$(ign \$rec))"
kill -INT "\$rec"; echo "[kill -INT \"\\\$rec\" exit \$?]"
i=0; while [ \$i -lt 50 ]; do kill -0 "\$rec" 2>/dev/null || break; sleep 0.1; i=\$((i+1)); done
if kill -0 "\$rec" 2>/dev/null; then echo "the host client is still running 5 s after the signal"; else echo "the host client was gone within \$i tenths of a second"; fi
echo "recorder on the device right after: pidof prints '\$(\$ADB shell pidof screenrecord | tr -d '\\r')'"
wait "\$rec"; echo "[wait on the host client: status \$?]"
i=0; while [ \$i -lt 300 ]; do [ -z "\$(\$ADB shell pidof screenrecord | tr -d '\\r')" ] && break; sleep 0.1; i=\$((i+1)); done
echo "recorder gone after \$i more polls of pidof"
grep -n 'Time limit reached\|Encoder stopping' rec.log | sed 's/^/    > /'
\$ADB pull /sdcard/p232-hi.mp4 hi.mp4 > /dev/null; \$ADB shell rm -f /sdcard/p232-hi.mp4
CASE

after() { # the decode check on what the case pulled
  ffprobe -v error -count_frames -select_streams v:0 -show_entries stream=nb_frames,nb_read_frames -of default=nw=1 hi.mp4 2>&1 | tr '\n' ' '; echo
  rm -f hi.mp4; echo
}
{
echo "== host interrupt, more cases; $(date -u +%Y-%m-%dT%H:%M:%SZ); API $($ADB shell getprop ro.build.version.sdk | tr -d '\r'); bash $BASH_VERSION; /bin/sh is $(basename "$(readlink -f /bin/sh)"); $("$HOME/Android/Sdk/platform-tools/adb" version | sed -n 2p)"
echo "== paths printed as <scratch> and <home>"
echo "== this script's own shell at entry: SIGINT ignored: $(( (0x$(awk '/^SigIgn/ {print $2}' /proc/$$/status) >> 1) & 1 ))"
echo "== the case text, the same file for every case:"
sed 's/^/    | /' case.sh
echo
echo "---- case 6: bash -c with the text";                         bash -c "$(cat case.sh)" bash; after
echo "---- case 7: an sh script";                                  sh ./case.sh; after
echo "---- case 8: an sh script that runs 'set -m' first";         MON=yes sh ./case.sh; after
echo "---- case 9: a bash script with 'set -m', started with & by another bash script"
printf 'MON=yes bash ./case.sh &\nwait $!\n' > outer.sh; sed 's/^/    outer.sh | /' outer.sh
bash ./outer.sh; after
echo "---- case 10: an interactive bash on a terminal (script -qec 'bash --norc --noprofile -i ./case.sh' /dev/null), nothing set by hand"
script -qec 'bash --norc --noprofile -i ./case.sh' /dev/null < /dev/null | tr -d '\r'; after
echo "== 5 cases run"
} 2>&1 | redact
