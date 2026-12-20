#!/usr/bin/env bash
# What `eas build:run` does to an emulator, observed by calling eas-cli's own functions.
# build:run itself needs a signed-in Expo account and a project, so the command is not run; the
# probe beside this script calls the functions it runs after the download (run/android/run.js).
#
# Usage (needs node, npm, an Android SDK at $ANDROID_HOME or ~/Android/Sdk, and booted emulators):
#   bash 00271-2026-12-20-eas-run-probe.sh <serial> <apk>
# <serial> is an emulator this run may install on; <apk> is the sample app.apk (com.example.apkwalk).
# It installs eas-cli into a temporary directory, which it removes; on <serial> it installs and
# removes the sample package. Other emulators are only listed.
set -u
SERIAL="$1"; APK="$(cd "$(dirname "$2")" && pwd)/$(basename "$2")"
HERE="$(cd "$(dirname "$0")" && pwd)"
ADB="${ANDROID_HOME:-$HOME/Android/Sdk}/platform-tools/adb"
T="${EAS_INSTALL_DIR:-$(mktemp -d)}"
[ -n "${EAS_INSTALL_DIR:-}" ] || trap 'rm -rf "$T"' EXIT
run() { printf '$ %s\n' "$1"; eval "$1"; local rc=$?; printf '[exit %s]\n' "$rc"; return 0; }
{
if [ ! -d "$T/node_modules/eas-cli" ]; then
  (cd "$T" && printf '{"name":"eas-probe","private":true}\n' > package.json && npm i eas-cli@28.5.0 --no-audit --no-fund --ignore-scripts --silent)
fi
echo "eas-cli $(node -p "require('$T/node_modules/eas-cli/package.json').version"), node $(node --version); $(date -u +%FT%TZ)"
echo
echo "### 1. which emulator build:run would use (read only)"
run '"$ADB" devices | sed 1d | cut -f1,2 | tr "\t" " "'
run 'node "$HERE/00271-2026-12-20-eas-run-probe.js" "$T/node_modules/eas-cli/build"'
echo
echo "### 2. eas-cli's install and start calls on $SERIAL, then the state they leave"
"$ADB" -s "$SERIAL" shell pm path com.example.apkwalk >/dev/null 2>&1 && "$ADB" -s "$SERIAL" uninstall com.example.apkwalk >/dev/null
run '"$ADB" -s "$SERIAL" shell pm path com.example.apkwalk'
run 'node "$HERE/00271-2026-12-20-eas-run-probe.js" "$T/node_modules/eas-cli/build" "$SERIAL" "$APK"'
sleep 4
run '"$ADB" -s "$SERIAL" shell pm path com.example.apkwalk'
run '"$ADB" -s "$SERIAL" shell dumpsys package com.example.apkwalk | grep "granted="'
run '"$ADB" -s "$SERIAL" shell dumpsys activity activities | grep ResumedActivity'
echo
echo "### 3. the route apk.md gives for a build that eas build:run installed: pm grant, then launch again"
run '"$ADB" -s "$SERIAL" shell am force-stop com.example.apkwalk'
run '"$ADB" -s "$SERIAL" shell pm grant com.example.apkwalk android.permission.CAMERA'
run '"$ADB" -s "$SERIAL" shell monkey -p com.example.apkwalk -c android.intent.category.LAUNCHER 1 2>&1 | tail -2 | head -1'
sleep 3
run '"$ADB" -s "$SERIAL" shell dumpsys activity activities | grep ResumedActivity'
run '"$ADB" -s "$SERIAL" uninstall com.example.apkwalk'
echo
echo "### end"
} 2>&1 | sed -e "s#$T#<eas-install>#g" -e "s#$HERE#<scripts>#g" -e "s#$HOME#<home>#g"
