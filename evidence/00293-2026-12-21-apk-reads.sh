#!/usr/bin/env bash
# The three APK reads of references/launch-kinds.md ("Before the install: read the APK"),
# cut from the file at the commit and run as written on each sample APK. No device needed
# for the reads; PORT is only used by the shared helpers.
# usage: PORT=<port> apk-reads.sh
. "$(dirname "$(readlink -f "$0")")/00293-2026-12-21-lib.sh"
OUT=$SCRATCH/walk
{
header "APK reads: launch-kinds.md, 'Before the install: read the APK', on each sample APK"
echo "# aapt2: $("$AAPT2" version 2>&1 | head -1)"

say "The block as it stands in the file at the commit"
BLOCK="$(git -C "$LANE" show HEAD:skills/expo-android-emulator/references/launch-kinds.md | awk '/^```bash/{n++; if(n==1){on=1; next}} /^```/{on=0} on')"
printf '%s\n' "$BLOCK"

say "Sample APKs (sha256, package, version)"
for f in plain-release plain-debug-8081 plain-debug-46231 dev-debug twin-release noscheme-debug; do
  a="$SAMPLES/apks/$f.apk"; [ -f "$a" ] || { echo "$f: absent"; continue; }
  printf '%s  %s\n   %s\n' "$(sha256sum "$a" | cut -c1-64)" "$f.apk" "$("$AAPT2" dump badging "$a" | grep -m1 '^package:' | cut -c1-110)"
done

say "The block, run with app.apk linked to each sample in turn"
W=$(mktemp -d); cd "$W" || exit 2
printf '%-22s | %-10s | %-15s | %-21s\n' "sample" "debuggable" "embedded bundle" "dev launcher activity"
for f in plain-release plain-debug-8081 plain-debug-46231 dev-debug twin-release noscheme-debug; do
  a="$SAMPLES/apks/$f.apk"; [ -f "$a" ] || continue
  ln -sf "$a" app.apk
  res="$(eval "$BLOCK" 2>&1 | tr '\n' ' ')"
  set -- $res
  printf '%-22s | %-10s | %-15s | %-21s\n' "$f" "$1" "$2" "$3"
done
echo
echo "The file's table: standalone 0 1 0; debug build 1 0 0; development build 1 0 1."

say "Schemes each build registers (development-builds.md, 'Or build it')"
for f in dev-debug noscheme-debug plain-debug-8081 plain-release twin-release; do
  a="$SAMPLES/apks/$f.apk"; [ -f "$a" ] || continue
  ln -sf "$a" app.apk
  printf '\n%s\n' "$f.apk"
  r '"$AAPT2" dump xmltree --file AndroidManifest.xml app.apk | grep '"'"'android:scheme'"'"' | sed -E "s/^ +//" | sort | uniq -c'
done

say "Expo Go APKs, for contrast (not one of the three table rows)"
for a in "$SAMPLES"/expo-go/*.apk; do
  ln -sf "$a" app.apk
  printf '%s\n   %s\n   three reads: %s\n' "$(basename "$a")" "$("$AAPT2" dump badging "$a" | grep -m1 '^package:' | cut -c1-110)" "$(eval "$BLOCK" 2>&1 | tr '\n' ' ')"
done
} 2>&1 | redact > "$OUT/00293-2026-12-21-apk-reads.txt"
echo "wrote $OUT/00293-2026-12-21-apk-reads.txt"
