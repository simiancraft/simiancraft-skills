#!/usr/bin/env bash
# Ties a stored probe of skills/android-emulator-flow-evidence/references/video.md to one commit.
# Several of the stored probes start the recorder with lines written into the probe, not cut from
# the file, and print no commit. This prints the commit of the checkout, the blob of video.md
# there, and whether the lines the probes start from and the two stops they send are in that
# blob; then it runs the stored probe, unchanged, in the foreground. It stops before the probe if
# the checkout is not at the expected commit or the reference file differs from that commit.
#
#   00294-2026-12-21-at-head.sh <checkout> <expected full SHA> <stored script> [its arguments...]
#
# Read-only toward the checkout.
set -u
CHECKOUT=$1; WANT=$2; PROBE=$3; shift 3
V=skills/android-emulator-flow-evidence/references/video.md
head=$(git -C "$CHECKOUT" rev-parse HEAD)
echo "== at-head; $(date -u +%Y-%m-%dT%H:%M:%SZ)"
echo "== commit of the checkout: $head"
echo "== expected:               $WANT"
[ "$head" = "$WANT" ] || { echo "FAIL: the checkout is not at the expected commit"; exit 2; }
git -C "$CHECKOUT" diff --quiet HEAD -- skills/android-emulator-flow-evidence || { echo "FAIL: the working files differ from the commit"; exit 2; }
echo "== $V: blob $(git -C "$CHECKOUT" rev-parse "HEAD:$V"); sha256 $(git -C "$CHECKOUT" show "HEAD:$V" | sha256sum | cut -d' ' -f1); working file equal to the commit"
text=$(git -C "$CHECKOUT" show "HEAD:$V")
fails=0
has() { # has <label> <fixed string>: is the string a whole line of the file, or part of one?
  local n; n=$(printf '%s\n' "$text" | grep -n -F -- "$2" | head -1 | cut -d: -f1)
  if [ -n "$n" ]; then echo "PASS line $n holds: $2"; else echo "FAIL not in the file: $2"; fails=$((fails+1)); fi
}
has start   '$ADB shell screenrecord --verbose /sdcard/flow.mp4 > rec.log 2>&1 &'
has job     'rec=$!'
has setup   'for i in $(seq 1 50); do grep -q "Content area" rec.log && break; sleep 0.2; done'
has stop    '$ADB shell pkill -INT screenrecord'
has wait    'wait "$rec"'
has other   '(`kill -INT "$rec"`)'
has monitor '`set -m`'
s1=$(printf '%s\n' "$text" | grep -n -F -- '$ADB shell screenrecord --verbose /sdcard/flow.mp4 > rec.log 2>&1 &' | head -1 | cut -d: -f1)
s2=$(printf '%s\n' "$text" | grep -n -F -x -- 'rec=$!' | head -1 | cut -d: -f1)
if [ -n "$s1" ] && [ "$s2" = "$((s1+1))" ]; then echo "PASS the job line follows the start line (lines $s1 and $s2)"; else echo "FAIL the job line does not follow the start line"; fails=$((fails+1)); fi
echo "== control: a line that is not in the file"
n=$(printf '%s\n' "$text" | grep -c -F -- '$ADB shell screenrecord --quiet /sdcard/flow.mp4'); echo "   matches for the control: $n (0 is the right answer)"; [ "$n" = 0 ] || fails=$((fails+1))
[ "$fails" = 0 ] || { echo "FAIL: $fails check(s); the probe was not run"; exit 2; }
d=$(dirname "$(readlink -f "$PROBE")")
echo "== probe: $(basename "$PROBE"), sha256 $(sha256sum "$PROBE" | cut -d' ' -f1); helper 00294-2026-12-21-lib.sh, sha256 $(sha256sum "$d/00294-2026-12-21-lib.sh" | cut -d' ' -f1)"
echo "== this shell at entry: SIGINT ignored: $(( (0x$(awk '/^SigIgn/ {print $2}' /proc/$$/status) >> 1) & 1 )); the probe is run in the foreground"
echo "== emulators attached to adb: $("$HOME/Android/Sdk/platform-tools/adb" devices | grep -c '^emulator-')"
echo
case $PROBE in *.py) python3 -I "$PROBE" "$@";; *) bash "$PROBE" "$@";; esac
s=$?
echo
echo "== the probe exited $s"
exit $s
