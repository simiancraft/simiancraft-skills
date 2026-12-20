#!/usr/bin/env bash
# What the revision from the earlier-proved commit to the head changed, and what it left alone.
# Usage: bash revision-check.sh <checkout> [reviewed-sha] [head-sha]
# Reads files with `git show` and `git diff`; the last part runs the installed `adb help` (set ADB to its path).
cd "$1" || exit 2
P="${2:-a505eaff671e55c25af3d848db2a98c82f4ebf42}"
H="${3:-bd10197d1000bd137a14dbd895ef070785291320}"
HS=skills/android-emulator-harness
ADB="${ADB:-adb}"
sec() { printf '\n== %s ==\n' "$1"; }
echo "reviewed: $(git rev-parse "$P")"; echo "head:     $(git rev-parse "$H")"

sec '1. Commits from the reviewed commit to the head, and the files they touch'
git log --format='%H %s' "$P..$H"
git diff --numstat "$P" "$H"

sec '2. Blob of each file of the change at the reviewed commit and at the head (same blob: the file did not move)'
for f in $HS/SKILL.md $HS/references/driving.md $HS/references/capture.md $HS/references/apk.md skills/mobile-accessibility/SKILL.md; do
  a=$(git rev-parse "$P:$f"); b=$(git rev-parse "$H:$f")
  [ "$a" = "$b" ] && s=SAME || s=CHANGED
  echo "$s  $f  ${a:0:12} -> ${b:0:12}"
done

sec '3. Fenced code blocks of the two changed files: hash of each block at the reviewed commit and at the head'
blocks() { git show "$1:$2" | awk '/^```/{ if(inb){inb=0; printf "%s\n", "@@END"} else {inb=1; n++; printf "@@BLOCK %d line %d %s\n", n, NR, substr($0,4)} ; next} inb{print}'; }
for f in $HS/references/driving.md $HS/references/capture.md; do
  for rev in "$P" "$H"; do
    blocks "$rev" "$f" | awk -v rev="${rev:0:12}" -v f="$f" '
      /^@@BLOCK/{hdr=$0; body=""; next}
      /^@@END/{cmd="sha256sum | cut -c1-16"; printf "%s", body | cmd; close(cmd); split(hdr,a," "); printf "   ^ %s %s block %s (%s) starts at line %s\n", rev, f, a[2], a[5], a[4]; next}
      {body=body $0 "\n"}' | paste - - | awk '{print $1, substr($0, index($0,"^")+2)}'
  done
done | sort -k3,3 -k5,5n -k2,2
echo "-- blocks whose hash differs between the two commits:"
for f in $HS/references/driving.md $HS/references/capture.md; do
  diff <(blocks "$P" "$f" | grep -v '^@@BLOCK') <(blocks "$H" "$f" | grep -v '^@@BLOCK') > /dev/null && echo "none in $f" || echo "DIFFERENT in $f"
done

sec '4. Every changed line, without context'
git diff -U0 "$P" "$H" | grep -vE '^(diff|index|---|\+\+\+) '

sec '5. Dashes and line length on the added lines'
git diff -U0 "$P" "$H" | grep -E '^\+[^+]' | awk '{ if (index($0, "\xe2\x80\x94") || index($0, "\xe2\x80\x93")) d++; if (length($0)-1 > 100 && $0 !~ /^\+  - /) l++ } END { printf "added lines: %d; with an em or en dash: %d; prose lines over 100 characters: %d\n", NR, d+0, l+0 }'

sec '6. capture.md sources entry for adb help at the head, against the installed adb help'
git show "$H:$HS/references/capture.md" | grep -n 'adb help'
"$ADB" version 2>&1 | sed -n 2p
echo "lines of adb help: $("$ADB" help 2>&1 | wc -l)"
echo "-- lines matching logcat or -s SERIAL:"
"$ADB" help 2>&1 | grep -n -E 'logcat|-s SERIAL'
echo "-- lines containing exec (any case):"
"$ADB" help 2>&1 | grep -n -i 'exec' || echo '(no line matched)'
echo "-- where capture.md still names exec-out at the head (it rests on the developer.android.com entry):"
git show "$H:$HS/references/capture.md" | grep -n 'exec-out'
