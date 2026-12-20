#!/usr/bin/env bash
# Timed reads around "What is granted now" and the GrantPermissionsActivity case of
# skills/android-emulator-harness/references/apk.md, as written at a given commit, on one booted
# emulator with one sample APK. It repeats the reads that one run of the walk
# (00271-2026-12-20-apk-walk-03.sh, step 6) makes once, so that a statement about timing rests on
# more than one install.
#
# Usage (inside a clone of the repository; needs an Android SDK and one booted emulator):
#   [TRIALS=10] bash 00271-2026-12-20-grant-timing-04.sh <commit> <serial> <apk-dir>
# <apk-dir> holds app.apk as 00271-2026-12-20-gradle-path-03.sh leaves it (package
# com.example.apkwalk; it declares CAMERA, RECORD_AUDIO, POST_NOTIFICATIONS, and INTERNET, and asks
# for the camera permission on start when it does not hold it).
#
# The read of one permission is taken from the file at the commit (apk.md, bash block 7, first
# line) and run as it stands; for another permission only the name in it is swapped.
# Parts:
#   A  a first install without -g, TRIALS times: the named read as the next command, then reads
#      back to back until the line is there, each with the time since the install returned
#   B  the same with busy shells running inside the emulator (two per processor), to see whether
#      the gap grows on a busier device
#   C  a first install with -r -g (the text's Install block, first line), TRIALS times, same reads
#   D  POST_NOTIFICATIONS: whether the image defines it, and its line after each kind of install
#   E  the closing rule: a check for "no granted=false" against a check for granted=true, and the
#      number of granted= lines on this image
#   F  the GrantPermissionsActivity case, with the foreground read after every step of the remedy
# On the emulator it installs and removes one package, com.example.apkwalk, and starts shells that
# end by themselves (toybox timeout). On the host it writes only a temporary directory, removed
# on exit.
set -u
SHA="$1"; SERIAL="$2"; APKS="$(cd "$3" && pwd)"
REPO="$(pwd)"
TRIALS="${TRIALS:-10}"
HARNESS=skills/android-emulator-harness

block() { # block <file> <n>: the n-th fenced bash block of the file at the commit, unindented
  git -C "$REPO" show "$SHA:$HARNESS/$1" | awk -v want="$2" '
    /^ *```bash$/ { n++; inside = 1; next }
    /^ *```$/     { inside = 0 }
    inside && n == want { print }' | sed 's/^  //'
}
say()  { printf '\n### %s\n' "$*"; }
note() { printf '%s\n' "$*"; }
run()  { printf '$ %s\n' "$1"; eval "$1"; local rc=$?; printf '[exit %s]\n' "$rc"; return 0; }
resumed() { "$ADB" shell dumpsys activity activities | grep ResumedActivity | sed 's/^ */    /'; }
ms()   { echo $(( ($(date +%s%N) - T_INST) / 1000000 )); }
readfor() { printf '%s\n' "$GRANTED_READ" | sed "s/android\.permission\.CAMERA/android.permission.$1/"; }
granted() { run "$(readfor "$1")"; }
# one <PERMISSION>: the text's read, once; prints "no line" or the value on the line
# (with "(no flags)" after it when the line carries no flags=[...] part)
one() { local out; out="$(eval "$(readfor "$1")" | tr -d '\r')"; if [ -z "$out" ]; then echo "no line"; else echo "$out" | sed -e 's/^ *android.permission.[A-Z_]*: //' -e '/flags=/!s/$/ (no flags)/' -e 's/, flags=.*//'; fi; }

WORK="$(mktemp -d)"
trap 'cd /; rm -rf "$WORK"' EXIT
{
say "0. what this runs against"
note "commit under proof: $SHA"
note "host: $(. /etc/os-release && echo "$PRETTY_NAME"), $(uname -m); $(date -u +%FT%TZ)"
eval "$(block references/prerequisites.md 1)" >/dev/null 2>&1
export ANDROID_SERIAL="$SERIAL"
note "ANDROID_SERIAL=$SERIAL is exported, so every adb call below addresses one emulator."
NPROC="$("$ADB" shell nproc | tr -d '\r')"
note "the image: API $("$ADB" shell getprop ro.build.version.sdk | tr -d '\r'), ro.product.cpu.abilist=$("$ADB" shell getprop ro.product.cpu.abilist | tr -d '\r'), $NPROC processors"
note "versions: platform-tools $(sed -n 's/^Pkg.Revision=//p' "$SDK/platform-tools/source.properties"), emulator $(sed -n 's/^Pkg.Revision=//p' "$SDK/emulator/source.properties")"
cp "$APKS/app.apk" "$WORK/"
cd "$WORK" || exit 2
(sha256sum app.apk)
PKG=com.example.apkwalk
GRANTED_READ="$(block references/apk.md 7 | sed -n '1p')"
eval "$(block references/apk.md 2 | sed -n '1p')"   # AAPT2, as the text assigns it
INSTALL_LINE="$(block references/apk.md 5 | sed -n '1p' | sed 's/ *#.*//')"
note "the text's read of one permission (apk.md block 7, first line):"
note "  $GRANTED_READ"
note "the text's install line (apk.md block 5, first line, without its comment):"
note "  $INSTALL_LINE"
"$ADB" shell pm path "$PKG" >/dev/null 2>&1 && "$ADB" uninstall "$PKG" >/dev/null

# trial <label> <install command> <value that ends the wait>
# Removes the package, installs, runs the named read as the next command, then repeats it back to
# back (no sleep) until its line holds the wanted value or 60 reads have been made, then reads
# three more times a second apart.
trial() {
  local label="$1" cmd="$2" want="$3" k v first="" last_miss="" seen=""
  "$ADB" shell pm path "$PKG" >/dev/null 2>&1 && "$ADB" uninstall "$PKG" >/dev/null
  eval "$cmd" >/dev/null 2>&1; local rc=$?; T_INST=$(date +%s%N)
  for k in $(seq 1 60); do
    local t; t=$(ms); v="$(one CAMERA)"
    seen="$seen ${t}ms=[$v]"
    if [ "${v% (no flags)}" = "$want" ]; then first=$t; break; fi
    last_miss=$t
  done
  local later=""
  for k in 1 2 3; do sleep 1; later="$later $(ms)ms=[$(one CAMERA)]"; done
  printf '  %s: install exit %s; reads begun at%s; then%s\n' "$label" "$rc" "$seen" "$later"
  printf '  %s: last read without "%s" begun at %s ms; first read with it begun at %s ms\n' "$label" "$want" "${last_miss:-(none)}" "${first:-(never in 60 reads)}"
}

say "A. a first install without -g, $TRIALS times: the named read as the next command, then back to back"
note "(each trial: uninstall, \"\$ADB\" install app.apk, then the read of CAMERA repeated with no sleep until it"
note " prints granted=false; each entry is the time the read was begun, in ms after the install returned)"
for n in $(seq 1 "$TRIALS"); do trial "A$n" '"$ADB" install app.apk' "granted=false"; done

say "B. the same with $((NPROC * 2)) busy shells running inside the emulator"
note "(each is: adb shell 'timeout 90 sh -c \"while :; do :; done\"'; they end by themselves)"
for k in $(seq 1 $((NPROC * 2))); do "$ADB" shell 'timeout 90 sh -c "while :; do :; done"' >/dev/null 2>&1 & done
sleep 2
note "load average inside the emulator once they run: $("$ADB" shell cat /proc/loadavg | tr -d '\r')"
T_B=$(date +%s)
for n in $(seq 1 "$TRIALS"); do
  [ $(( $(date +%s) - T_B )) -gt 70 ] && { note "  (stopped after $((n - 1)) trials: the busy shells are about to end)"; break; }
  trial "B$n" '"$ADB" install app.apk' "granted=false"
done
note "load average at the end of part B: $("$ADB" shell cat /proc/loadavg | tr -d '\r')"
wait
sleep 3
note "busy shells still running after their timeout: $("$ADB" shell ps -A 2>/dev/null | grep -c ' timeout$')"

say "C. a first install with the text's own install line (-r -g), $TRIALS times, same reads"
note "(each trial: uninstall, the install line above, then the read of CAMERA repeated with no sleep until it"
note " prints granted=true)"
for n in $(seq 1 "$TRIALS"); do trial "C$n" "$INSTALL_LINE" "granted=true"; done

say "D. POST_NOTIFICATIONS on this image"
note "-- does the image define the permission at all?"
run '"$ADB" shell pm list permissions -g -d 2>/dev/null | grep -c "android.permission.POST_NOTIFICATIONS"'
run '"$ADB" shell pm list permissions -g -d 2>/dev/null | grep -c "android.permission.CAMERA"'
note "-- the manifest declares it:"
run '"$AAPT2" dump permissions app.apk | grep "POST_NOTIFICATIONS"'
"$ADB" uninstall "$PKG" >/dev/null 2>&1
note "-- after a first install without -g, read five seconds later:"
"$ADB" install app.apk >/dev/null 2>&1; sleep 5
granted POST_NOTIFICATIONS
note "-- after the text's install line (-r -g) over that copy, read five seconds later:"
eval "$INSTALL_LINE" >/dev/null 2>&1; sleep 5
granted POST_NOTIFICATIONS
granted CAMERA
note "-- a pm grant of it by name, then the read:"
run '"$ADB" shell pm grant "$PKG" android.permission.POST_NOTIFICATIONS 2>&1 | grep -v -E "^[[:space:]]+at |^[[:space:]]*$" | head -3'
run '"$ADB" shell pm grant "$PKG" android.permission.POST_NOTIFICATIONS >/dev/null 2>&1'
granted POST_NOTIFICATIONS

say "E. the closing rule: 'A check that passes when it finds no granted=false also passes on a missing line'"
"$ADB" uninstall "$PKG" >/dev/null 2>&1
"$ADB" install app.apk >/dev/null 2>&1; sleep 5
note "(a first install without -g, five seconds ago; nothing is granted)"
for p in CAMERA POST_NOTIFICATIONS; do
  note "-- $p: the read, then the two checks"
  granted "$p"
  run "! \"\$ADB\" shell dumpsys package \"\$PKG\" | grep -q \"android.permission.$p: granted=false\"   # passes (exit 0) when it finds no granted=false"
  run "\"\$ADB\" shell dumpsys package \"\$PKG\" | grep -q \"android.permission.$p: granted=true\"      # passes (exit 0) when it finds granted=true"
done
note "-- 'the number of lines differs by image': the count of granted= lines here, and the list"
run '"$ADB" shell dumpsys package "$PKG" | grep -c "granted="'
run '"$ADB" shell dumpsys package "$PKG" | grep "granted="'

say "F. the GrantPermissionsActivity case: the foreground read after every step of the text's remedy"
note "(still the install without -g from part E; the app asks for the camera on start)"
run "$(block references/apk.md 8) 2>&1 | grep -E 'Events injected|aborted'"
for k in $(seq 1 20); do resumed | grep -q GrantPermissionsActivity && break; sleep 0.5; done
note "the read, once the dialog is up (try $k of 20, half a second apart):"
resumed
note "-- step 1 of the remedy: am force-stop the app; the read straight after, and again after 2 and 5 seconds"
run '"$ADB" shell am force-stop "$PKG"'
resumed; sleep 2; note "  (2 s)"; resumed; sleep 3; note "  (5 s)"; resumed
note "-- step 2: pm grant the permission; the named read, and the foreground read straight after and after 2 and 5 seconds"
run '"$ADB" shell pm grant "$PKG" android.permission.CAMERA'
granted CAMERA
resumed; sleep 2; note "  (2 s)"; resumed; sleep 3; note "  (5 s)"; resumed
note "-- step 3: launch again; the text's poll loop and read (block 10), as written"
run "$(block references/apk.md 8) 2>&1 | grep -E 'Events injected|aborted'"
T0=$(date +%s)
eval "$(block references/apk.md 10)"
note "the loop ended after $(( $(date +%s) - T0 )) seconds with i=$i"

say "G. leave the emulator as it was found"
run '"$ADB" shell am force-stop "$PKG"'
run '"$ADB" uninstall "$PKG"'
run '"$ADB" shell pm path "$PKG"'
say "end"
} 2>&1 | sed -e "s#$WORK#<tmp>#g" -e "s#$APKS#<apk-dir>#g" -e "s#$HOME#<home>#g"
