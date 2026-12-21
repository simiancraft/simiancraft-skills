#!/usr/bin/env bash
# The logcat filter React Native documents, over the launch of a debug build that reaches no Metro,
# beside a plain grep of the same window. Usage: rn-filter-probe.sh <checkout> <commit> <scratch> <port> <debug apk>
export LANE=$1 HEAD=$2 SCR=$3 PORT=$4; DBG=$5
export LIB="$(dirname "$(readlink -f "$0")")/00295-2026-12-21-lib.sh"; . "$LIB"
W=$SCR/work/rnfilter-$PORT; mkdir -p "$W"; cd "$W" || exit 2
header "React Native's documented logcat filter over a launch that wrote only unknown:ReactNative lines"
booted || exit 3
r '"$ADB" install -r "$DBG" 2>&1 | tail -n 1'
r 'ss -ltn | grep -c ":46233 "'
"$ADB" shell am force-stop $SAMPLE
r 'T0="$("$ADB" shell "date '"'"'+%m-%d %H:%M:%S.000'"'"'")"; echo "T0=$T0"'
launch $SAMPLE; sleep 9
r '"$ADB" logcat -d -t "$T0" > window.log; wc -l < window.log'
note "the filter as React Native's page gives it, bounded to the window"
r '"$ADB" logcat -d -t "$T0" "*:S" ReactNative:V ReactNativeJS:V | grep -vc "^--------- beginning"'
note "what the window holds"
r 'grep -oE " [VDIWEF] [A-Za-z:.]*ReactNative[A-Za-z]*" window.log | sort | uniq -c'
r 'grep -c "unknown:ReactNative" window.log'
