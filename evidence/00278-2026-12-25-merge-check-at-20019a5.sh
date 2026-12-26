#!/usr/bin/env bash
# What the two merges of main did to the five files of the change, and what the change removes from main as it stands.
# Usage: bash merge-check.sh <checkout> [head-sha] [main-sha] [first-content-base]
# Reads only git objects (`git show`, `git diff`, `git grep <rev>`); no working-tree file is read.
cd "$1" || exit 2
H="${2:-20019a5a695ddc29c0aaaf023480a5c569fada39}"
M="${3:-247cbfeb85ce82591aa8fe7acbe04a24c13a8aff}"
B="${4:-0063b7ffed8908f914539d837c64c797d04a711f}"   # the main commit the branch last held before these two merges
HS=skills/android-emulator-harness
CORE=$HS/SKILL.md
sec() { printf '\n== %s ==\n' "$1"; }
echo "head: $(git rev-parse "$H")"; echo "main: $(git rev-parse "$M")"; echo "earlier main held by the branch: $(git rev-parse "$B")"

sec '1. main is an ancestor of the head, so the diff against main is the whole change'
git merge-base --is-ancestor "$M" "$H" && echo "yes: $M is an ancestor of $H"
echo "merge base: $(git merge-base "$M" "$H")"
git diff --stat "$M" "$H"

sec '2. The two merge commits on the branch since 84abde6, and their combined diffs under the two skill directories'
for c in 10007b7f4087241ad5f871f3b2df8959670b2645 "$H"; do
  echo "-- $c parents: $(git show -s --format=%P "$c")"
  n=$(git show --cc --format= "$c" -- $HS skills/mobile-accessibility | wc -l)
  echo "   combined diff lines under the two directories: $n"
  git show --cc --format= "$c" -- $HS skills/mobile-accessibility
done

sec '3. The core SKILL.md: every line the change removes from main, and whether main changed that line since the earlier main'
git diff -U0 "$M" "$H" -- $CORE | grep -E '^-[^-]|^-$' | sed 's/^-//' > /tmp/merge-check-removed.$$
total=$(wc -l < /tmp/merge-check-removed.$$); kept=0; new=0
while IFS= read -r line; do
  if git show "$B:$CORE" | grep -qxF -- "$line"; then kept=$((kept+1)); else new=$((new+1)); echo "   NOT IN EARLIER MAIN: $line"; fi
done < /tmp/merge-check-removed.$$
rm -f /tmp/merge-check-removed.$$
echo "lines removed from main: $total; present word for word in the earlier main: $kept; written on main since: $new"

sec '4. The span the change edits, main against the earlier main (from the Auth/login paragraph to the CAN/CANNOT heading)'
span() { git show "$1:$CORE" | awk '/^\*\*Auth\/login/{f=1} /^## What the emulator CAN and CANNOT validate/{f=0} f'; }
echo "lines in the span: earlier main $(span "$B" | wc -l), main $(span "$M" | wc -l)"
diff <(span "$B") <(span "$M") && echo "(no difference)"

sec '5. The Expo paragraph of section 4 at the head against main (the change must leave it alone)'
para() { git show "$1:$CORE" | awk '/^\*\*Expo Go and development builds:\*\*/{f=1} f&&/^$/{exit} f'; }
echo "lines: main $(para "$M" | wc -l), head $(para "$H" | wc -l)"
diff <(para "$M") <(para "$H") && echo "identical"

sec '6. The whole diff of the core SKILL.md against main'
git diff "$M" "$H" -- $CORE

sec '7. The other two edited files against main'
git diff "$M" "$H" -- $HS/references/apk.md skills/mobile-accessibility/SKILL.md

sec '8. Conflict markers under skills/ at the head'
hits=$(git grep -n -E '^(<<<<<<<|>>>>>>>|=======$)' "$H" -- skills | sed "s/^$H://")
[ -n "$hits" ] && echo "$hits" || echo "(no line matched)"

sec '9. The reworded sentence of driving.md, and the text on main it summarizes'
git show "$H:$HS/references/driving.md" | grep -n -B1 -A1 'exception to `launchApp`'
echo '-- core section 4 at the head (main wording):'
git show "$H:$CORE" | grep -n -A7 '^\*\*Expo Go and development builds:\*\*'
echo '-- expo-android-emulator, the references that paragraph names, lines on launchApp:'
git grep -n 'launchApp' "$H" -- skills/expo-android-emulator | sed "s/^$H://" | cut -c1-230

sec '10. Files of the change under directories the issue says to leave alone'
for d in skills/ios-simulator skills/ios-simulator-flow-evidence skills/ios-simulator-triage skills/expo-ios-simulator skills/android-emulator-mask-testing skills/expo-android-emulator skills/android-emulator-triage skills/android-emulator-flow-evidence README.md; do
  echo "$(git diff --name-only "$M" "$H" -- "$d" | wc -l) changed: $d"
done
