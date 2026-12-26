#!/bin/bash
# Text check for the device-state reference. Reads commits with git only; changes nothing.
# Second version, for a head that has merged main since the commit the earlier captures were taken at:
# the reference must be the same bytes at both, and the core file must differ from main by the pointer
# paragraph alone. The first version is 00280-2026-12-20-text-check-at-3d15540.sh.
# usage (from a checkout of the repository): bash 00280-2026-12-25-text-check-at-db0c69b.sh <base> <reviewed> <head> <reviewed-base>
#   base           the main commit the branch was last caught up with
#   reviewed       the commit the earlier device captures were taken at
#   head           the commit under proof
#   reviewed-base  the main commit the reviewed commit was caught up with
set -u
export LC_ALL=C
BASE="$1"; REVIEWED="$2"; HEAD_="$3"; RBASE="$4"
DOC=skills/android-emulator-harness/references/device-state.md
CORE=skills/android-emulator-harness/SKILL.md
fails=0
check() { if [ "$2" = "$3" ]; then echo "ok   $1: $2"; else echo "FAIL $1: got '$2', expected '$3'"; fails=$((fails + 1)); fi; }
# print one "<sha256-prefix> <lines> <name>" row per part of the document: the frontmatter, the
# introduction, and each "## " section
parts() {
  git show "$1:$DOC" | awk '
    function flush() { if (name != "") { cmd = "sha256sum | cut -c1-16"; printf "%s", buf | cmd; close(cmd); printf "  %3d lines  %s\n", n, name } }
    NR == 1 && /^---$/ { name = "frontmatter"; buf = $0 "\n"; n = 1; infm = 1; next }
    infm && /^---$/ { buf = buf $0 "\n"; n++; flush(); name = "introduction"; buf = ""; n = 0; infm = 0; next }
    !infm && /^## / { flush(); name = $0; buf = ""; n = 0 }
    { buf = buf $0 "\n"; n++ }
    END { flush() }' | paste - - | awk -F'\t' '{print $1 $2}'
}

echo "## 1. What the branch changes against its base"
echo "\$ git diff --numstat $BASE $HEAD_"
git diff --numstat "$BASE" "$HEAD_"
check "files changed" "$(git diff --name-only "$BASE" "$HEAD_" | wc -l)" 2
check "lines removed anywhere" "$(git diff --numstat "$BASE" "$HEAD_" | awk '{s += $2} END {print s + 0}')" 0
echo "\$ git diff -U0 $BASE $HEAD_ -- $CORE"
git diff -U0 "$BASE" "$HEAD_" -- "$CORE" | sed -n '5,$p'
check "$DOC at the base" "$(git cat-file -e "$BASE:$DOC" 2>/dev/null && echo present || echo absent)" absent
for f in references/lifecycle.md references/prerequisites.md references/apk.md; do
  check "blob of $f equal at base and head" "$(git rev-parse "$HEAD_:skills/android-emulator-harness/$f")" "$(git rev-parse "$BASE:skills/android-emulator-harness/$f")"
done
check "changed paths outside skills/android-emulator-harness" "$(git diff --name-only "$BASE" "$HEAD_" | grep -vc '^skills/android-emulator-harness/')" 0

echo
echo "## 2. The document part by part, at the reviewed commit and at the head"
echo "# $REVIEWED"
parts "$REVIEWED"
echo "# $HEAD_"
parts "$HEAD_"
echo "# parts whose bytes differ between the two:"
diff <(parts "$REVIEWED" | sed 's/  *[0-9]* lines//') <(parts "$HEAD_" | sed 's/  *[0-9]* lines//') | grep '^>' | sed 's/^> [0-9a-f]* */#   /'
check "parts that differ" "$(diff <(parts "$REVIEWED" | sed 's/  *[0-9]* lines//') <(parts "$HEAD_" | sed 's/  *[0-9]* lines//') | grep -c '^>')" 0
check "blob of $DOC equal at the reviewed commit and the head" "$(git rev-parse "$HEAD_:$DOC")" "$(git rev-parse "$REVIEWED:$DOC")"
echo "\$ git diff --numstat $REVIEWED $HEAD_ -- skills/android-emulator-harness skills/android-emulator-mask-testing"
git diff --numstat "$REVIEWED" "$HEAD_" -- skills/android-emulator-harness skills/android-emulator-mask-testing
check "the reviewed commit is an ancestor of the head" "$(git merge-base --is-ancestor "$REVIEWED" "$HEAD_" && echo yes || echo no)" yes
check "the base is an ancestor of the head" "$(git merge-base --is-ancestor "$BASE" "$HEAD_" && echo yes || echo no)" yes
check "the merge base of the base and the head is the base" "$(git merge-base "$BASE" "$HEAD_")" "$(git rev-parse "$BASE")"
check "the fenced command block of the status bar section, equal at both" \
  "$(git show "$HEAD_:$DOC" | awk '/^## Status bar/{s=1} s && /^```bash/{f=1} f{print} f && /^```$/{exit}' | sha256sum | cut -c1-16)" \
  "$(git show "$REVIEWED:$DOC" | awk '/^## Status bar/{s=1} s && /^```bash/{f=1} f{print} f && /^```$/{exit}' | sha256sum | cut -c1-16)"
added() { git diff -U0 "$1" "$2" -- "$CORE" | grep '^[+-]' | grep -v -e '^+++' -e '^---'; }
echo "# lines the branch adds to or removes from $CORE, against the base it was caught up with, at the reviewed commit and at the head:"
added "$RBASE" "$REVIEWED" | sha256sum | cut -c1-16
added "$BASE" "$HEAD_" | sha256sum | cut -c1-16
check "the pointer paragraph is the same lines at the reviewed commit and the head" "$(added "$BASE" "$HEAD_" | sha256sum | cut -c1-16)" "$(added "$RBASE" "$REVIEWED" | sha256sum | cut -c1-16)"
check "lines of $CORE the head removes from the base's copy" "$(added "$BASE" "$HEAD_" | grep -c '^-')" 0
check "conflict marker lines under skills/android-emulator-harness at the head" "$(git grep -c -E '^(<<<<<<<|=======|>>>>>>>)( |$)' "$HEAD_" -- skills/android-emulator-harness | wc -l)" 0
echo "# the paragraphs around the pointer in $CORE at the head (first words of each paragraph after the loop list):"
git show "$HEAD_:$CORE" | awk '/^\*\*/{print NR": "substr($0,1,60)}' | sed -n '1,12p'


echo
echo "## 3. The core pointer and the references the document names"
echo "\$ git show $HEAD_:$CORE | grep -n 'device-state'"
git show "$HEAD_:$CORE" | grep -n 'device-state'
check "references/device-state.md at the head" "$(git cat-file -e "$HEAD_:$DOC" 2>/dev/null && echo present || echo absent)" present
echo "# names in backticks or bold in the document's opening and See also that point at files or skills:"
for target in skills/android-emulator-harness/references/prerequisites.md skills/android-emulator-harness/references/lifecycle.md skills/android-emulator-mask-testing/SKILL.md; do
  check "$target at the head" "$(git cat-file -e "$HEAD_:$target" 2>/dev/null && echo present || echo absent)" present
done
echo "\$ git show $HEAD_:$DOC | grep -n -o -E '\`[a-z-]+\\.md\`|\\*\\*android-[a-z-]+\\*\\*' | sort -t: -k2 -u"
git show "$HEAD_:$DOC" | grep -n -o -E '`[a-z-]+\.md`|\*\*android-[a-z-]+\*\*' | sort -t: -k2 -u
check "distinct file and skill names in the document" "$(git show "$HEAD_:$DOC" | grep -o -E '`[a-z_-]+\.md`|\*\*android-[a-z-]+\*\*' | sort -u | tr '\n' ' ')" '**android-emulator-harness** **android-emulator-mask-testing** `demo_mode.md` `lifecycle.md` `prerequisites.md` '
echo "# \$ADB and \$MAESTRO, which the document's commands use, are assigned in prerequisites.md:"
git show "$HEAD_:skills/android-emulator-harness/references/prerequisites.md" | grep -n -E '(^| )ADB=|^MAESTRO='
check "variables used in the document's commands" "$(git show "$HEAD_:$DOC" | grep -o -E '\$[A-Z_]+' | sort -u | tr '\n' ' ')" '$ADB $MAESTRO '

echo
echo "## 4. The five operations the issue names, each with its four parts"
for h in '## Status bar (SystemUI demo mode)' '## Location (`geo fix`)' '## Dark mode' '## Seed media' '## Clipboard'; do
  body="$(git show "$HEAD_:$DOC" | awk -v h="$h" '$0 == h {s=1; next} s && /^## /{exit} s{print}')"
  line="$(git show "$HEAD_:$DOC" | grep -n -x -F "$h" | cut -d: -f1)"
  printf '%-40s line %3s  bash blocks %s  Prerequisite %s  Recognize it %s  Limits %s\n' "$h" "$line" \
    "$(printf '%s\n' "$body" | grep -c '^ *```bash')" \
    "$(printf '%s\n' "$body" | grep -c -E '^- \*\*Prerequisites?\.\*\*')" \
    "$(printf '%s\n' "$body" | grep -c -E '^- \*\*Recognize it\.\*\*')" \
    "$(printf '%s\n' "$body" | grep -c -E '^- \*\*Limits\.\*\*')"
done
check "sections with a bash block, a Prerequisite, a Recognize it, and Limits" "$(for h in '## Status bar (SystemUI demo mode)' '## Location (`geo fix`)' '## Dark mode' '## Seed media' '## Clipboard'; do
  body="$(git show "$HEAD_:$DOC" | awk -v h="$h" '$0 == h {s=1; next} s && /^## /{exit} s{print}')"
  [ "$(printf '%s\n' "$body" | grep -c '^ *```bash')" -ge 1 ] && printf '%s\n' "$body" | grep -q -E '^- \*\*Prerequisites?\.\*\*' && printf '%s\n' "$body" | grep -q -E '^- \*\*Recognize it\.\*\*' && printf '%s\n' "$body" | grep -q -E '^- \*\*Limits\.\*\*' && echo yes
done | wc -l)" 5

echo
echo "## 5. Sources and house punctuation"
check "source entries in the frontmatter" "$(git show "$HEAD_:$DOC" | awk '/^sources:/{s=1; next} s && /^  - /{n++} s && !/^  - /{exit} END{print n}')" 21
check "of which URLs" "$(git show "$HEAD_:$DOC" | awk '/^sources:/{s=1; next} s && /^  - https?:/{n++} s && !/^  - /{exit} END{print n}')" 15
check "em or en dashes in the two changed files" "$( { git show "$HEAD_:$DOC"; git show "$HEAD_:$CORE"; } | grep -c -e $'\xe2\x80\x94' -e $'\xe2\x80\x93')" 0
check "lines in the document" "$(git show "$HEAD_:$DOC" | wc -l)" 289

echo
echo "$fails checks failed"
exit $((fails > 0))
