#!/usr/bin/env bash
# Which side of "> Task :app:compileDebugKotlin FAILED" does the "e:" line land on? The documented
# build line of references/build-failures.md ("Read a failed Gradle build"), run N times on one
# sample project with one type error appended to MainActivity.kt. No device.
# Usage: compile-order.sh <checkout> <commit> <scratch> <sample project dir> <N> [flag]
# With "flag" as the sixth argument the daemon is turned off by "--no-daemon" on the block's gradlew line
# instead of by GRADLE_OPTS in the environment.
LANE=$1 HEAD=$2 SCR=$3 PROJ=$4 N=$5 MODE=${6:-env} PORT=0
[ -d "$PROJ/android" ] && [ -n "$N" ] || { echo "usage: see the first lines"; exit 2; }
. "$(dirname "$(readlink -f "$0")")/00295-2026-12-21-lib.sh"
export JAVA_HOME=/usr/lib/jvm/java-17-openjdk-amd64 CI=1; export PATH="$JAVA_HOME/bin:$PATH"
export ORG_GRADLE_PROJECT_reactNativeArchitectures=x86_64 GRADLE_OPTS=-Dorg.gradle.daemon=false ANDROID_HOME=$HOME/Android/Sdk
W=$SCR/work/order-$MODE; mkdir -p "$W"
echo "# The order of the compile-error lines over $N builds of one broken source"
echo "# commit under proof: $HEAD; captured $(date -u +%Y-%m-%dT%H:%MZ); $(java -version 2>&1 | head -1)"
if [ "$MODE" = flag ]; then
  unset GRADLE_OPTS
  echo "# ORG_GRADLE_PROJECT_reactNativeArchitectures=x86_64 is set in the environment; GRADLE_OPTS is not set, and the block's"
  echo "# line is changed to './gradlew --no-daemon assembleDebug'. No project file is changed. Paths print as <checkout>, <scratch>, and ~."
else
  echo "# As in the build capture: ORG_GRADLE_PROJECT_reactNativeArchitectures=x86_64 and GRADLE_OPTS=-Dorg.gradle.daemon=false"
  echo "# are set in the environment, and no project file is changed for that. Paths print as <checkout>, <scratch>, and ~."
fi
cd "$PROJ/android" || exit 2
blk $T/references/build-failures.md "## Read a failed Gradle build" 1 > "$W/read.sh"
[ "$MODE" = flag ] && sed -i 's#^./gradlew assembleDebug#./gradlew --no-daemon assembleDebug#' "$W/read.sh"
say "the block, cut from the file at the commit$([ "$MODE" = flag ] && echo ", with --no-daemon added")"; sed 's/^/  | /' "$W/read.sh"
K="$(find app/src/main -name MainActivity.kt | head -1)"; cp "$K" "$W/MainActivity.kt.keep"
echo 'val triageBroken: Int = "not an int"' >> "$K"
above=0; below=0; other=0
for i in $(seq 1 "$N"); do
  bash "$W/read.sh" > "$W/block-$i.out" 2>&1; cp build.log "$W/build-$i.log"
  e=$(grep -n "^e: " build.log | head -1 | cut -d: -f1); f=$(grep -n "^> Task :app:compileDebugKotlin FAILED" build.log | cut -d: -f1)
  if [ -n "$e" ] && [ -n "$f" ] && [ "$e" -lt "$f" ]; then side=above; above=$((above + 1))
  elif [ -n "$e" ] && [ -n "$f" ]; then side=below; below=$((below + 1)); else side="not both found"; other=$((other + 1)); fi
  echo "build $i: $(grep -c '' build.log) lines; '> Task :app:compileDebugKotlin FAILED' on line ${f:-none}; 'e:' on line ${e:-none}; the e: line is $side; grep -n \"^e: \" printed $(grep -c '^e: ' build.log) line(s); last block line: $(tail -n 1 "$W/block-$i.out")"
done
cp "$W/MainActivity.kt.keep" "$K"
say "tally"; echo "e: line above the FAILED line: $above of $N; below: $below of $N; other: $other"
say "the two lines of the last build, with their neighbours"; grep -n -B1 -A1 -E "^e: |^> Task :app:compileDebugKotlin FAILED" build.log | cut -c1-170
say "restored"; cmp "$K" "$W/MainActivity.kt.keep" && echo "MainActivity.kt is back to its bytes"
