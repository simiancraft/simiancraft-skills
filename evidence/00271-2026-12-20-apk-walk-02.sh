#!/usr/bin/env bash
# Follow skills/android-emulator-harness/references/apk.md, as written at a given commit, on one
# booted emulator with one sample APK: build identity, package lookup, install, permission grants,
# launcher dispatch, and the landing-activity read. Around each documented block it runs the
# checks that the block's prose states (exit codes, the failure messages, before-and-after state).
#
# Usage (inside a clone of the repository; needs an Android SDK and one booted emulator):
#   bash 00271-2026-12-20-apk-walk-02.sh <commit> <serial> <apk-dir>
# <apk-dir> holds app.apk, app-v2.apk, and app-x86_64-only.apk, as 00271-2026-12-20-gradle-path-02.sh
# leaves them (package com.example.apkwalk; the app asks for the camera permission on start when
# it does not hold it).
#
# The fenced bash blocks are read out of the files with `git show <commit>:<file>` and run as they
# stand. Where this script departs from the text it says so on a line starting "DEPARTURE".
# On the emulator it installs and removes one package, com.example.apkwalk, and changes nothing
# else. On the host it writes only a temporary directory, which it removes.
# Second version: the harness's variable block moved from SKILL.md to references/prerequisites.md,
# so step 1 reads it from there. Nothing else differs from the first version.
set -u
SHA="$1"; SERIAL="$2"; APKS="$(cd "$3" && pwd)"
REPO="$(pwd)"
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
runblock() { printf '%s\n' "$1" | sed 's/^/| /'; eval "$1"; }
resumed() { "$ADB" shell dumpsys activity activities | grep ResumedActivity; }
fields()  { "$ADB" shell dumpsys package "$PKG" | grep -E "versionCode|versionName|lastUpdateTime|firstInstallTime" | sed 's/^ */    /'; }
devnow()  { "$ADB" shell date '+%Y-%m-%d\ %H:%M:%S' | tr -d '\r'; }

WORK="$(mktemp -d)"
trap 'cd /; rm -rf "$WORK"' EXIT
{
say "0. what this runs against"
note "commit under proof: $SHA"
note "host: $(. /etc/os-release && echo "$PRETTY_NAME"), $(uname -m); $(date -u +%FT%TZ)"

say "1. the harness variable block (references/prerequisites.md, first bash block), run as written"
note "SKILL.md at this commit routes to it (\"## Before anything\"):"
git -C "$REPO" show "$SHA:$HARNESS/SKILL.md" | grep -n -A5 "^Resolve the binaries and run the checks" | sed "s/^/  SKILL.md:/"
runblock "$(block references/prerequisites.md 1)"
note "SDK=$SDK"; note "ADB=$ADB"
export ANDROID_SERIAL="$SERIAL"
note "DEPARTURE: ANDROID_SERIAL=$SERIAL is exported, so every adb call below addresses one emulator."
note "           The text names the target with -s <serial> on each command; adb documents both:"
run '"$ADB" help 2>&1 | grep -E "^ -s SERIAL|ANDROID_SERIAL"'
run '"$ADB" devices'
note "the image: API $("$ADB" shell getprop ro.build.version.sdk | tr -d '\r'), ro.product.cpu.abilist=$("$ADB" shell getprop ro.product.cpu.abilist | tr -d '\r')"
note "versions: platform-tools $(sed -n 's/^Pkg.Revision=//p' "$SDK/platform-tools/source.properties"), emulator $(sed -n 's/^Pkg.Revision=//p' "$SDK/emulator/source.properties")"
cp "$APKS/app.apk" "$APKS/app-v2.apk" "$APKS/app-x86_64-only.apk" "$WORK/"
cd "$WORK" || exit 2
note "DEPARTURE: the commands run in a temporary directory that holds the sample as app.apk, the name the text uses."
(sha256sum app.apk app-v2.apk app-x86_64-only.apk)
if "$ADB" shell pm path com.example.apkwalk >/dev/null 2>&1; then
  note "(the sample package was already installed on this emulator; removing it so the walk starts clean)"
  "$ADB" uninstall com.example.apkwalk
fi

say "2. apk.md, block 2 (Know which build you have), run as written"
runblock "$(block references/apk.md 2)"
note "AAPT2=$AAPT2"

say "3. apk.md, block 4 (Find the package), run as written"
runblock "$(block references/apk.md 4)"
note "PKG=$PKG"
note "-- the line this replaced (SKILL.md on the base commit read the name with sed over dump badging):"
OLD_PKG=$("$AAPT2" dump badging app.apk | sed -n "s/package: name='\([^']*\)'.*/\1/p")
note "sed over dump badging gives: $OLD_PKG  ($([ "$OLD_PKG" = "$PKG" ] && echo same || echo DIFFERENT))"

say "4. before any install: pm path, and what is in the foreground"
run '"$ADB" shell pm path "$PKG"'
run '"$ADB" shell pm list packages apkwalk'
note "the landing-activity read with nothing launched ('The line names something else'):"
resumed

say "5. a refused install: the x86_64-only build against this image's ABI list"
run '"$AAPT2" dump badging app-x86_64-only.apk | grep -E "^native-code:"'
run '"$ADB" shell getprop ro.product.cpu.abilist'
run '"$ADB" install -r -g app-x86_64-only.apk'
run '"$ADB" shell pm path "$PKG"'
if "$ADB" shell pm path "$PKG" >/dev/null 2>&1; then
  note "(accepted on this image; removing it again so the next step is a first install)"
  run '"$ADB" uninstall "$PKG"'
fi

say "6. an install with no flags, then a launch: what -g is for"
note "device clock before the install: $(devnow)"
run '"$ADB" install app.apk'
run '"$ADB" shell dumpsys package "$PKG" | grep "granted="'
fields
FIRST_UPDATE="$("$ADB" shell dumpsys package "$PKG" | sed -n 's/^ *lastUpdateTime=//p' | tr -d '\r')"
note "the app asks for the camera on start; with the permission not granted, launch it and read the foreground:"
run '"$ADB" shell monkey -p "$PKG" -c android.intent.category.LAUNCHER 1 2>&1 | tail -2'
sleep 4
resumed
note "apk.md, block 10 (the poll loop and the read), run as written against that state:"
T0=$(date +%s)
runblock "$(block references/apk.md 10)"
note "the loop ended after $(( $(date +%s) - T0 )) seconds with i=$i (30 tries of one second each)"
run '"$ADB" shell am force-stop "$PKG"'
sleep 2

say "7. apk.md, block 5 (Install), run as written over the installed copy"
note "device clock before the install: $(devnow)"
runblock "$(block references/apk.md 5)"
run '"$ADB" install -r -g app.apk >/dev/null'
run '"$ADB" shell pm path "$PKG" >/dev/null'

say "8. apk.md, block 3 (What is installed), run as written"
runblock "$(block references/apk.md 3)"
note "lastUpdateTime after the first install was $FIRST_UPDATE; firstInstallTime for comparison:"
fields | grep firstInstallTime

say "9. apk.md, blocks 6 and 7 (Permission grants)"
note "-- block 7 (What is granted now), run as written, after the -g install:"
runblock "$(block references/apk.md 7)"
note "-- What the manifest declares:"
run '"$AAPT2" dump permissions app.apk'
note "-- block 6 as written (grant, then revoke), then the state; then grant again:"
runblock "$(block references/apk.md 6)"
run '"$ADB" shell dumpsys package "$PKG" | grep "CAMERA: granted="'
run '"$ADB" shell pm grant "$PKG" android.permission.CAMERA'
run '"$ADB" shell dumpsys package "$PKG" | grep "CAMERA: granted="'
note "-- an install-time permission the manifest declares, and a runtime permission it does not:"
note "   (each command's output is shown without its stack-trace lines; the second run of each shows its exit code)"
trim() { grep -v -E "^[[:space:]]+at |^[[:space:]]*$" | head -4; }
run '"$ADB" shell pm grant "$PKG" android.permission.INTERNET 2>&1 | trim'
run '"$ADB" shell pm grant "$PKG" android.permission.INTERNET >/dev/null 2>&1'
run '"$ADB" shell pm grant "$PKG" android.permission.ACCESS_FINE_LOCATION 2>&1 | trim'
run '"$ADB" shell pm grant "$PKG" android.permission.ACCESS_FINE_LOCATION >/dev/null 2>&1'
run '"$ADB" shell pm revoke "$PKG" android.permission.ACCESS_FINE_LOCATION 2>&1 | trim'
run '"$ADB" shell pm revoke "$PKG" android.permission.ACCESS_FINE_LOCATION >/dev/null 2>&1'
run '"$ADB" shell dumpsys package "$PKG" | grep -c "ACCESS_FINE_LOCATION"'

say "10. apk.md, block 8 (Launch), run as written"
runblock "$(block references/apk.md 8)"
run '"$ADB" shell monkey -p "$PKG" -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1'

say "11. apk.md, block 10 (Hand off at the landing activity), run as written"
"$ADB" shell am force-stop "$PKG"; sleep 2
note "(the app was force-stopped first; this is what one adb shell reads straight after monkey returns, then one second later)"
"$ADB" shell "monkey -p $PKG -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1; dumpsys activity activities | grep ResumedActivity; sleep 1; echo '  -- one second later:'; dumpsys activity activities | grep ResumedActivity"
"$ADB" shell am force-stop "$PKG"; sleep 2
"$ADB" shell monkey -p "$PKG" -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1
T0=$(date +%s)
runblock "$(block references/apk.md 10)"
note "the loop ended after $(( $(date +%s) - T0 )) seconds with i=$i"
note "-- the same read through the longer key that SKILL.md's launch-type fork uses, now and three seconds on:"
run '"$ADB" shell dumpsys activity activities | grep topResumedActivity'
sleep 3
run '"$ADB" shell dumpsys activity activities | grep topResumedActivity'

say "12. apk.md, block 9 (start the activity by name)"
B9="$(block references/apk.md 9)"
printf '%s\n' "$B9" | sed 's/^/| /'
note "lines 1 to 3 as written:"
eval "$(printf '%s\n' "$B9" | sed -n '1,3p')"
COMPONENT="$("$ADB" shell cmd package resolve-activity --brief -c android.intent.category.LAUNCHER "$PKG" | tail -1 | tr -d '\r')"
note "DEPARTURE: line 4 names the placeholder com.example.app/.MainActivity; it is run with the component"
note "           that line 1 printed last ($COMPONENT)."
sleep 1
run "$(printf '%s\n' "$B9" | sed -n '4p' | sed "s#com.example.app/.MainActivity#$COMPONENT#" | sed 's/ *# -W waits.*//')"
resumed

say "13. the failure ends the Launch section names"
note "-- a package that is not installed:"
run '"$ADB" shell monkey -p com.example.absent -c android.intent.category.LAUNCHER 1 2>&1 | tail -1'
run '"$ADB" shell monkey -p com.example.absent -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1'
run '"$ADB" shell cmd package resolve-activity --brief -c android.intent.category.LAUNCHER com.example.absent'
note "-- an installed package with no launcher activity (com.android.shell):"
run '"$ADB" shell pm path com.android.shell | cut -c1-40'
run '"$ADB" shell monkey -p com.android.shell -c android.intent.category.LAUNCHER 1 2>&1 | tail -1'
run '"$ADB" shell monkey -p com.android.shell -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1'
run '"$ADB" shell cmd package resolve-activity --brief -c android.intent.category.LAUNCHER com.android.shell'

say "14. 'Know which build you have': the device against the file, across a newer build and a refused install"
note "device clock: $(devnow)"
sleep 2
run '"$ADB" install -r -g app-v2.apk'
fields
note "the file the walk started with still says:"
run '"$AAPT2" dump badging app.apk | grep -E "^package:" | cut -d" " -f2-4'
note "device clock before installing that file over the newer build: $(devnow)"
sleep 2
BEFORE_REFUSED="$(devnow)"
printf '$ "$ADB" install -r -g app.apk\n'; "$ADB" install -r -g app.apk; RC=$?; printf '[exit %s]\n' "$RC"
fields
LAST="$("$ADB" shell dumpsys package "$PKG" | sed -n 's/^ *lastUpdateTime=//p' | tr -d '\r')"
if [ "$RC" -ne 0 ] && [[ "$LAST" < "$BEFORE_REFUSED" ]]; then
  note "(the install was refused; lastUpdateTime $LAST predates the clock reading $BEFORE_REFUSED taken just before it, and the device still reports the other build)"
else
  note "(NOT AS EXPECTED: exit $RC, lastUpdateTime $LAST, clock before the install $BEFORE_REFUSED)"
fi

say "15. the tools' own help for the commands the text uses, read on this emulator and this host"
run '"$ADB" help 2>&1 | sed -n "/^ install \[/,/^ uninstall/p" | grep -E "^ install \[|^ +-(r|d|g): "'
run '"$ADB" shell pm help 2>&1 | grep -E "^  (path|list packages|grant|revoke|resolve-activity) "'
run '"$ADB" shell pm help 2>&1 | grep -E "^ +-g: grant all"'
run '"$ADB" shell am help 2>&1 | grep -E "^  (start-activity|force-stop) |^ +-W: |^ +-n <COMPONENT>|^ +\[-n <COMPONENT>\]"'
run '"$AAPT2" dump 2>&1 | grep -E "^ +(badging|packagename|permissions) "'

say "16. leave the emulator as it was found"
run '"$ADB" uninstall "$PKG"'
run '"$ADB" shell pm path "$PKG"'
say "end of walk"
} 2>&1 | sed -e "s#$WORK#<tmp>#g" -e "s#$APKS#<apk-dir>#g" -e "s#$HOME#<home>#g"
