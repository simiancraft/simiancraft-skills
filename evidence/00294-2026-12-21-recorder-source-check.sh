#!/usr/bin/env bash
# Checks what references/video.md says it read in the recorder's source: an --output-format
# option with six values that the usage text does not list, and MP4 as the default.
#
#   00294-2026-12-21-recorder-source-check.sh <checkout> <head commit> <work dir>
#
# Reads video.md from the commit with git show, and cmds/screenrecord/screenrecord.cpp of
# platform/frameworks/av from android.googlesource.com (?format=TEXT, base64) at the three tags
# the sources line names and at the commit the review linked. Changes nothing.
set -u
CHECKOUT=$1; HEAD_=$2; WORK=$3
mkdir -p "$WORK" && cd "$WORK" || exit 2
V=skills/android-emulator-flow-evidence/references/video.md
BASEURL=https://android.googlesource.com/platform/frameworks/av/+
P=cmds/screenrecord/screenrecord.cpp
pass=0; fail=0
ck() { if [ "$1" = "$2" ]; then pass=$((pass+1)); echo "  PASS  $3 ($1)"; else fail=$((fail+1)); echo "  FAIL  $3 (got $1, expected $2)"; fi; }
fetch() { # fetch <ref path> <out>
  local i; for i in 1 2 3 4; do
    curl -sS --max-time 40 -o "$2.b64" "$BASEURL/$1/$P?format=TEXT" && base64 -d "$2.b64" > "$2" 2>/dev/null && [ -s "$2" ] && return 0
    sleep 3
  done; return 1
}
echo "# recorder source check; head $HEAD_; $(date -u +%Y-%m-%dT%H:%M:%SZ); $(curl --version | head -1 | cut -d' ' -f1-2)"
echo
echo "== 1. what video.md says at the head"
git -C "$CHECKOUT" show "$HEAD_:$V" > video.md
echo "the sources line that names the file:"
grep -n 'screenrecord.cpp' video.md | cut -c1-420 | sed 's/^/    /'
echo "the bullet:"
awk '/^- \*\*MP4 is the default/ {on=1} on && /^- \*\*`--bugreport`/ {exit} on {printf "    %d: %s\n", NR, $0}' video.md
url=$(grep -o 'https://android.googlesource.com[^" ]*' video.md | head -1)
echo "the URL on the sources line: $url"
ck "$(curl -sS --max-time 40 -o page.html -w '%{http_code}' "$url")" 200 "that URL answers"
ck "$(grep -c 'output-format' page.html | awk '{print ($1>0)?"yes":"no"}')" yes "the page it answers with names output-format"
echo
echo "== 2. the file at each tag the sources line names"
for tag in android-11.0.0_r1 android-14.0.0_r1 android-16.0.0_r1; do
  f=src-$tag.cpp
  echo "-- $tag"
  if ! fetch "refs/tags/$tag" "$f"; then fail=$((fail+1)); echo "  FAIL  could not fetch"; continue; fi
  echo "    sha256 $(sha256sum "$f" | cut -c1-64); $(wc -l < "$f") lines"
  echo "    the long option table entry:"; grep -n '"output-format"' "$f" | sed 's/^/        /'
  echo "    the values compared with optarg:"; grep -n 'strcmp(optarg' "$f" | sed 's/^/        /'
  echo "    the default:"; grep -n 'gOutputFormat = ' "$f" | sed 's/^/        /'
  awk '/^static void usage\(\)/ {on=1} on {print} on && /^}/ {exit}' "$f" > "usage-$tag.txt"
  echo "    usage(): $(wc -l < "usage-$tag.txt") lines; the options it lists: $(grep -oE '"(--[a-z-]+)' "usage-$tag.txt" | tr -d '"' | paste -sd' ')"
  echo "    usage() lines naming the limit: $(grep -i 'time limit\|maximum\|Default is' "usage-$tag.txt" | tr -s ' ' | paste -sd' ')"
  echo "    usage() on the file kind: $(grep -o 'Records the device.s display to a [.a-z0-9]* file' "usage-$tag.txt")"
  ck "$(grep -c '"output-format"' "$f")" 1 "the option table has one output-format entry"
  ck "$(grep -o 'strcmp(optarg, "[a-z0-9-]*")' "$f" | sed 's/.*"\(.*\)")/\1/' | paste -sd' ')" "mp4 h264 webm 3gpp frames raw-frames" "the values are the six video.md lists, in this order"
  ck "$(grep -c '^} gOutputFormat = FORMAT_MP4;' "$f")" 1 "the variable is declared with FORMAT_MP4 as its initial value"
  ck "$(grep -c 'output-format' "usage-$tag.txt")" 0 "usage() does not name output-format"
  ck "$(grep -ciE 'webm|h264|3gpp|frames' "usage-$tag.txt")" 0 "usage() names none of the other values"
  echo "    where the time limit is read: $(grep -n 'gTimeLimitSec' "$f" | cut -d: -f1 | paste -sd' ')"
  echo "    lines naming the WebM muxer or codec:"; grep -n 'FORMAT_WEBM\|OUTPUT_FORMAT_WEBM\|VP8\|kMimeTypeAvc *=' "$f" | sed 's/^/        /'
  echo "    lines naming the 3GPP muxer:"; grep -n 'FORMAT_3GPP\|OUTPUT_FORMAT_THREE_GPP' "$f" | sed 's/^/        /'
done
echo
echo "== 3. the commit the review linked"
if fetch 2c377d34a8a6264f088818828fa3255bcbb5bff2 src-review.cpp; then
  ck "$(sha256sum src-review.cpp | cut -c1-64)" "$(sha256sum src-android-14.0.0_r1.cpp | cut -c1-64)" "the file at 2c377d34 is the file at android-14.0.0_r1, byte for byte"
else fail=$((fail+1)); echo "  FAIL  could not fetch"; fi
echo
echo "== 4. the frame formats and the time limit, in the android-14.0.0_r1 file"
f=src-android-14.0.0_r1.cpp
echo "(not something video.md states; read to set beside what the device runs showed)"
echo "the loop that copies frames for the two frame formats, and the lines that read the limit:"
awk '/if \(gOutputFormat == FORMAT_FRAMES \|\| gOutputFormat == FORMAT_RAW_FRAMES\) \{/ {on=1} on && /while \(/ {printf "    %d: %s\n", NR, $0; exit}' "$f"
grep -n 'gTimeLimitSec' "$f" | sed 's/^/    /'
echo "where the functions start, to place those line numbers:"
grep -n '^static status_t runEncoder(\|^static status_t recordScreen(\|^static status_t notifyMediaScanner(\|^static void usage()\|^int main(' "$f" | sed 's/^/    /'
echo "the codec the encoder is configured with, whatever the format:"
grep -n 'kMimeTypeAvc' "$f" | sed 's/^/    /'
echo
echo "== tally: PASS $pass  FAIL $fail"
