#!/usr/bin/env bash
# Build layer: runs the "Read a failed Gradle build" block of references/build-failures.md, cut
# from the file at the commit, against a copy of one sample project with one failure induced at
# a time. No device. Usage: build-failures.sh <checkout> <commit> <scratch> <sample project dir>
LANE=$1 HEAD=$2 SCR=$3 PROJ=$4 PORT=0
. "$(dirname "$(readlink -f "$0")")/00295-2026-12-21-lib.sh"
export JAVA_HOME=/usr/lib/jvm/java-17-openjdk-amd64 CI=1; export PATH="$JAVA_HOME/bin:$PATH"
W=$SCR/work/build; mkdir -p "$W"
echo "# Build failures: the documented read, on four builds of one sample project"
echo "# commit under proof: $HEAD; captured $(date -u +%Y-%m-%dT%H:%MZ)"
echo "# sample: Expo $(grep -oE '"expo": "[^"]+"' "$PROJ/package.json"), $(grep -oE '"react-native": "[^"]+"' "$PROJ/package.json"); $(java -version 2>&1 | head -1)"
echo "# Two environment variables make the block's plain './gradlew assembleDebug' build one ABI and"
echo "# leave no daemon: ORG_GRADLE_PROJECT_reactNativeArchitectures=x86_64 and"
echo "# GRADLE_OPTS=-Dorg.gradle.daemon=false. No project file is changed for that."
echo "# Paths print as <checkout>, <scratch>, and ~."
export ORG_GRADLE_PROJECT_reactNativeArchitectures=x86_64 GRADLE_OPTS=-Dorg.gradle.daemon=false
cd "$PROJ/android" || exit 2
blk $T/references/build-failures.md "## Read a failed Gradle build" 1 > "$W/read.sh"
K="$(find app/src/main -name MainActivity.kt | head -1)"
cp "$K" "$W/MainActivity.kt.keep"; cp ../App.js "$W/App.js.keep"

one() { # one <label> <task>
  say "$1"
  sed "s/assembleDebug/$2/" "$W/read.sh" > "$W/run.sh"
  [ "$2" = assembleDebug ] || note "the block's task name is changed to $2 for this build"
  local s=$SECONDS; runblk "$W/run.sh"; echo "  (took $((SECONDS - s)) s)"
  cp build.log "$W/$3.log"
}

say "the JVM read from 'The wrong JDK' (no build is run under a wrong JDK here either)"
blk $T/references/build-failures.md "### The wrong JDK" 1 > "$W/jvm.sh"; runblk "$W/jvm.sh"

mv local.properties "$W/local.properties.keep" 2>/dev/null
say "1. no SDK location: ANDROID_HOME and ANDROID_SDK_ROOT unset, no local.properties"
( unset ANDROID_HOME ANDROID_SDK_ROOT; one "1. block output" assembleDebug nosdk )
cp "$W/nosdk.log" build.log
r 'grep -nE "^\* (Where|What went wrong)|^Build file|SDK location not found" build.log | cut -c1-200'
r 'grep -c "> Task .* FAILED" build.log'
[ -f "$W/local.properties.keep" ] && mv "$W/local.properties.keep" local.properties
export ANDROID_HOME=$HOME/Android/Sdk

say "2. a compile error: one line appended to MainActivity.kt"
echo 'val triageBroken: Int = "not an int"' >> "$K"
one "2. block output" assembleDebug kotlin
note "the next check the SKILL.md table and this section name"
r 'grep -n "^e: " build.log'
r 'grep -nE "> Task :app:compileDebugKotlin|^Execution failed|Compilation error" build.log'
cp "$W/MainActivity.kt.keep" "$K"

say "3. a JavaScript syntax error: one line appended to App.js, release build"
echo 'const broken = ;' >> ../App.js
one "3. block output" assembleRelease js-release
r 'grep -nE "BundleReleaseJsAndAssets|Android Bundling failed|SyntaxError|finished with non-zero exit value" build.log | cut -c1-200'

say "4. the same source, debug build"
one "4. block output" assembleDebug js-debug
note "how many lines of this build name a bundle task"
r 'grep -ciE "bundle.*JsAndAssets" build.log'
cp "$W/App.js.keep" ../App.js

say "restored"
r 'git -C "$PROJ" status --short 2>/dev/null | head -5; cmp "$K" "$W/MainActivity.kt.keep" && cmp ../App.js "$W/App.js.keep" && echo "both source files are back to their bytes"'
