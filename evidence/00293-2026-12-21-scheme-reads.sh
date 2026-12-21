#!/usr/bin/env bash
# The scheme read of development-builds.md ("Or build it") on all six sample APKs, and, for each scheme, the
# manifest element it sits under (an activity's intent filter, or the <queries> block).
# usage: LANE=<checkout> scheme-reads.sh [samples directory]
SAMPLES=${1:-/tmp/issue-231-scratch}; SDK="$HOME/Android/Sdk"
AAPT2="$(ls "$SDK"/build-tools/*/aapt2 | sort -V | tail -1)"
echo "# Scheme reads on the six sample APKs; commit under proof: $(git -C "${LANE:?set LANE}" rev-parse HEAD); aapt2 $("$AAPT2" version 2>&1 | head -1)"
echo "# The read, as the file writes it at the commit:"
git -C "$LANE" show HEAD:skills/expo-android-emulator/references/development-builds.md | grep -n 'dump xmltree --file AndroidManifest.xml app.apk | grep' | sed 's/^/#   line /'
for apk in plain-release plain-debug-8081 plain-debug-46231 dev-debug noscheme-debug twin-release; do
  f="$SAMPLES/apks/$apk.apk"
  printf '\n## %s.apk  sha256 %s\n' "$apk" "$(sha256sum "$f" | cut -c1-64)"
  "$AAPT2" dump xmltree --file AndroidManifest.xml "$f" | grep 'android:scheme' | sed -E 's/^ +//; s/\(0x[0-9a-f]+\)//' | sort | uniq -c
  echo "   where each scheme sits:"
  "$AAPT2" dump xmltree --file AndroidManifest.xml "$f" | python3 -I -c '
import sys, re
stack = []
for line in sys.stdin:
    ind = len(line) - len(line.lstrip(" "))
    s = line.strip()
    if s.startswith("E: "):
        while stack and stack[-1][0] >= ind: stack.pop()
        stack.append([ind, s.split()[1], ""])
    elif s.startswith("A: ") and stack:
        m = re.search(r":name\([^)]*\)=\"([^\"]*)\"", s)
        if m and stack[-1][1] in ("activity", "activity-alias", "service", "receiver", "provider"): stack[-1][2] = m.group(1)
        m = re.search(r":scheme\([^)]*\)=\"([^\"]*)\"", s)
        if m:
            path = " > ".join(e[1] + ("[" + e[2] + "]" if e[2] else "") for e in stack[1:])
            print("      %-22s %s" % (m.group(1), path))
'
done
