#!/usr/bin/env bash
# Follow "Get an APK / A local Gradle build" of
# skills/android-emulator-harness/references/apk.md, as written at a given commit, on a small
# sample Android project, and leave the APKs it builds in a directory for the on-device walk.
#
# Usage (inside a clone of the repository; needs an Android SDK with platform 36 and build-tools
# 37.0.0, a JDK 17, network access for the first Gradle run, and one booted emulator):
#   [EXTRA_SERIALS="<serial> <serial>"] bash 00271-2026-12-20-gradle-path-03.sh <commit> <sample-project> <serial> <apk-out-dir>
# <sample-project> is the unpacked 00271-2026-12-20-sample-project.tar.gz (the directory that holds
# android/). <apk-out-dir> must exist and be empty.
#
# The fenced bash blocks are read out of the files with `git show <commit>:<file>` and run as they
# stand. Where this script departs from the text it says so on a line starting "DEPARTURE".
# It writes into the sample project's build directories, <apk-out-dir>, and the Gradle user home.
# On the emulator it installs and removes one package, com.example.apkwalk.
# Second version: the harness's variable block moved from SKILL.md to references/prerequisites.md,
# so step 1 reads it from there.
# Third version: step 6 keeps the unsigned release APK for the on-device walk; step 7 reads the
# camera permission with the grep the text gives under "What is granted now", and repeats
# installDebug on each emulator named in EXTRA_SERIALS. Nothing else differs.
set -u
SHA="$1"; PROJ="$(cd "$2" && pwd)"; SERIAL="$3"; OUT="$(cd "$4" && pwd)"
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
scrub() { sed -e "s#$PROJ#<sample-project>#g" -e "s#$OUT#<apk-out-dir>#g" -e "s#$HOME#<home>#g"; }

{
say "0. what this runs against"
note "commit under proof: $SHA"
note "host: $(. /etc/os-release && echo "$PRETTY_NAME"), $(uname -m); $(date -u +%FT%TZ)"

say "1. the harness variable block (references/prerequisites.md, first bash block), run as written"
note "SKILL.md at this commit routes to it (\"## Before anything\"):"
git -C "$REPO" show "$SHA:$HARNESS/SKILL.md" | grep -n -A5 "^Resolve the binaries and run the checks" | sed "s/^/  SKILL.md:/"
runblock "$(block references/prerequisites.md 1)"
note "SDK=$SDK"; note "ADB=$ADB"; note "JAVA_HOME=$JAVA_HOME"
export ANDROID_SERIAL="$SERIAL"
note "DEPARTURE: ANDROID_SERIAL=$SERIAL is exported, so every adb call and Gradle's install task"
note "           address one emulator. The text names the target with -s <serial> on each command."
if [ -n "${GRADLE_USER_HOME:-}" ]; then
  note "DEPARTURE: GRADLE_USER_HOME is set by the caller, so Gradle's downloads stay out of the default ~/.gradle."
fi
run '"$ADB" devices'
run '"$ADB" shell getprop ro.build.version.sdk'

say "2. where the wrapper is: the android directory, not the project root"
cd "$PROJ" || exit 2
run 'ls'
run 'ls gradlew'
run 'ls android/gradlew'
cd "$PROJ/android" || exit 2
note "project files (the whole sample, apart from the wrapper):"
run 'find . -type f -not -path "./.gradle/*" -not -path "*/build/*" -not -name "gradlew*" -not -path "./gradle/*" | sort'
run 'grep -E "com.android.application|distributionUrl" build.gradle gradle/wrapper/gradle-wrapper.properties'
note "DEPARTURE: ./gradlew clean first, so the build below starts with no outputs. The text has no such line."
./gradlew clean -q 2>&1 | tail -3
run "find . -path '*/build/outputs/apk/*' -name '*.apk' | wc -l"

say "3. apk.md, block 1 (A local Gradle build), run as written from the android directory"
runblock "$(block references/apk.md 1)"
DEBUG_APK="$(find . -path '*/build/outputs/apk/*' -name '*-debug.apk' | head -1)"
note "the debug APK: $DEBUG_APK"
cp "$DEBUG_APK" "$OUT/app.apk"

say "4. 'It is already signed with the debug key, so it installs as is'"
APKSIGNER="$(ls "$SDK"/build-tools/*/apksigner 2>/dev/null | sort -V | tail -1)"
run '"$APKSIGNER" verify --print-certs "$DEBUG_APK" | grep -E "certificate DN"'
run '"$ADB" shell pm path com.example.apkwalk'
run '"$ADB" install "$DEBUG_APK"'
run '"$ADB" shell pm path com.example.apkwalk'
run '"$ADB" uninstall com.example.apkwalk'

say "5. 'swap it for another (assembleRelease ...)': the task names Gradle lists for this project"
run './gradlew :app:tasks --all 2>/dev/null | grep -E "^(assemble|install|uninstall)[A-Za-z]* - "'

say "6. assembleRelease with no release signing configured: built, unsigned, and refused by the device"
run './gradlew assembleRelease 2>&1 | grep -E "BUILD|actionable"'
run "find . -path '*/build/outputs/apk/*' -name '*.apk'"
RELEASE_APK="$(find . -path '*/build/outputs/apk/release/*' -name '*.apk' | head -1)"
run '"$APKSIGNER" verify "$RELEASE_APK" 2>&1 | head -3'
run '"$ADB" install -r -g "$RELEASE_APK"'
run '"$ADB" shell pm path com.example.apkwalk'
cp "$RELEASE_APK" "$OUT/app-release-unsigned.apk"

say "7. ./gradlew installDebug: builds and installs in one step"
run './gradlew installDebug 2>&1 | grep -E "Installing|Installed|BUILD|actionable"'
run '"$ADB" shell pm path com.example.apkwalk'
note "'then pick up at Find the package': with no APK file at hand, ask the device"
run '"$ADB" shell pm list packages apkwalk'
note "what installDebug granted ('./gradlew installDebug granted no runtime permission to the sample walked'):"
note "-- the read the text gives under 'What is granted now' (apk.md, block 7, first line), with PKG set:"
PKG=com.example.apkwalk
GRANTED_READ="$(block references/apk.md 7 | sed -n '1p')"
run "$GRANTED_READ"
run '"$ADB" shell dumpsys package "$PKG" | grep "granted="'
run '"$ADB" uninstall com.example.apkwalk'
for extra in ${EXTRA_SERIALS:-}; do
  note "-- the same task and the same reads on $extra (API $("$ADB" -s "$extra" shell getprop ro.build.version.sdk | tr -d '\r')):"
  export ANDROID_SERIAL="$extra"
  run './gradlew installDebug 2>&1 | grep -E "Installing|Installed|BUILD|actionable"'
  run '"$ADB" shell pm path com.example.apkwalk | cut -c1-30'
  run "$GRANTED_READ"
  run '"$ADB" shell dumpsys package "$PKG" | grep "granted="'
  run '"$ADB" uninstall com.example.apkwalk'
done
export ANDROID_SERIAL="$SERIAL"

say "8. three more builds of the same project, kept for the on-device walk"
note "-- the same app with versionCode 2:"
run './gradlew assembleDebug -PappVersionCode=2 2>&1 | grep -E "BUILD"'
cp "$DEBUG_APK" "$OUT/app-v2.apk"
note "-- the same app (versionCode 1) carrying one placeholder file under lib/x86_64/, so it declares exactly one ABI:"
run './gradlew assembleDebug -PwithNativeDir 2>&1 | grep -E "BUILD"'
cp "$DEBUG_APK" "$OUT/app-x86_64-only.apk"
note "-- the plain debug build again, so the project's output is the versionCode 1 build:"
run './gradlew assembleDebug 2>&1 | grep -E "BUILD"'
AAPT2="$(ls "$SDK"/build-tools/*/aapt2 2>/dev/null | sort -V | tail -1)"
for f in app.apk app-v2.apk app-x86_64-only.apk app-release-unsigned.apk; do
  note "$f: $("$AAPT2" dump badging "$OUT/$f" | grep -E "^package:" | cut -d' ' -f2-4)  $("$AAPT2" dump badging "$OUT/$f" | grep -E "^native-code:" || echo "native-code: (none)")"
done
(cd "$OUT" && sha256sum app.apk app-v2.apk app-x86_64-only.apk app-release-unsigned.apk)

say "9. versions"
run './gradlew --version 2>/dev/null | grep -E "^(Gradle|Launcher JVM|Daemon JVM)"'
note "Android Gradle plugin: $(sed -n "s/.*com.android.application' version '\([^']*\)'.*/\1/p" build.gradle)"
note "build-tools: $(basename "$(dirname "$AAPT2")"); platform-tools: $(sed -n 's/^Pkg.Revision=//p' "$SDK/platform-tools/source.properties")"
say "end"
} 2>&1 | scrub
