#!/usr/bin/env bash
# What the revision from the earlier-proved commit to the head changed, and what it left alone.
# Usage: bash revision-check.sh <checkout> [reviewed-sha] [head-sha]
# Reads files with `git show` and `git diff`; the last part runs the installed `adb help` (set ADB to its path).
# The log and the diffs are limited to the five files of the change, since the head also merges main.
cd "$1" || exit 2
P="${2:-bd10197d1000bd137a14dbd895ef070785291320}"
H="${3:-84abde67eadba626c6817cf08b46969e18e8dae8}"
HS=skills/android-emulator-harness
ADB="${ADB:-adb}"
FIVE="$HS/SKILL.md $HS/references/driving.md $HS/references/capture.md $HS/references/apk.md skills/mobile-accessibility/SKILL.md"
sec() { printf '\n== %s ==\n' "$1"; }
echo "reviewed: $(git rev-parse "$P")"; echo "head:     $(git rev-parse "$H")"

sec '1. Commits from the reviewed commit to the head, and the files they touch'
git log --format='%H %s' "$P..$H" -- $FIVE
echo "-- all commits in the range: $(git rev-list --count "$P..$H"); merges among them that are parents of the head's first-parent line:"
git log --first-parent --format='%H %s' "$P..$H"
git diff --numstat "$P" "$H" -- $FIVE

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
git diff -U0 "$P" "$H" -- $FIVE | grep -vE '^(diff|index|---|\+\+\+) '

sec '5. Dashes and line length on the added lines'
git diff -U0 "$P" "$H" -- $FIVE | grep -E '^\+[^+]' | awk '{ if (index($0, "\xe2\x80\x94") || index($0, "\xe2\x80\x93")) d++; if (length($0)-1 > 100 && $0 !~ /^\+  - /) l++ } END { printf "added lines: %d; with an em or en dash: %d; prose lines over 100 characters: %d\n", NR, d+0, l+0 }'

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

sec '7. The three review points in the text: where each phrase sits at the reviewed commit and at the head (line numbers; a phrase check shows presence only)'
where() { # file, fixed phrase
  for rev in "$P" "$H"; do
    n=$(git show "$rev:$HS/references/$1" | grep -n -F -- "$2" | cut -d: -f1 | paste -sd, -)
    printf '  %s %-11s %-72s %s\n' "${rev:0:7}" "$1" "\"$2\"" "${n:-absent}"
  done
}
where driving.md 'means the app never set a `testID`'
where driving.md 'does not show that the app never set a `testID`'
where driving.md 'the dump holds only what the current screen exposes'
where driving.md 'Check the screen state first'
where driving.md 'Only when the component sets none is it a source gap'
where driving.md 'no usable SeekBar bounds'
where driving.md 'validate the bounds, then act'
where driving.md "tr -c '0-9' ' '"
where capture.md 'Three things make the gate trustworthy'
where capture.md 'Four things make the gate trustworthy'
where capture.md 'Check that every step ran'
where capture.md "READY='Displayed com.android.settings/'"
where capture.md 'then gate=fail; else gate=pass; fi'
where capture.md '[[ $flow -eq 0 && $gate == pass ]]'
where capture.md 'the gate found nothing'
where capture.md 'the gate passed'

sec '8. capture.md sources entry for grep at the head, against the installed grep --help'
git show "$H:$HS/references/capture.md" | grep -n 'grep --help'
/usr/bin/grep --version | head -1
/usr/bin/grep --help | /usr/bin/grep -n -i -A1 'exit status is'
