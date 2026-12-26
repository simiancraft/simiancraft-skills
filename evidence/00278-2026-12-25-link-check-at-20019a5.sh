#!/usr/bin/env bash
# Every relative reference, skill name, and named section in the changed files resolves at the head.
# Usage: bash link-check.sh <checkout> [head-sha]      Reads files with `git show <head>:<path>`.
cd "$1" || exit 2
H="${2:-84abde67eadba626c6817cf08b46969e18e8dae8}"
HS=skills/android-emulator-harness
FILES="$HS/SKILL.md $HS/references/driving.md $HS/references/capture.md $HS/references/apk.md skills/mobile-accessibility/SKILL.md"
sec() { printf '\n== %s ==\n' "$1"; }
exists() { git cat-file -e "$H:$1" 2>/dev/null && echo "EXISTS " || echo "MISSING"; }
echo "head: $(git rev-parse "$H")"

sec '1. Markdown files named in backticks, resolved from the naming file'
for f in $FILES; do
  dir=$(dirname "$f")
  git show "$H:$f" | grep -noE '`[A-Za-z0-9_./-]+\.md`' | tr -d '`' | while IFS=: read -r ln ref; do
    case "$ref" in
      SKILL.md) # "the core SKILL.md" from a reference means the skill's own SKILL.md
        case "$dir" in */references) t="$(dirname "$dir")/SKILL.md";; *) t="$dir/SKILL.md";; esac;;
      *) t="$dir/$ref";;
    esac
    r=$(exists "$t")
    # mobile-accessibility names another skill's references/driving.md; those are resolved in 1b
    if [ "$r" = "MISSING" ] && [ "$f" = skills/mobile-accessibility/SKILL.md ] && [ "$ref" = references/driving.md ]; then
      echo "OTHER   $f:$ln \`$ref\` names another skill's file, not one under $dir; resolved in 1b"
    elif [ "$r" = "MISSING" ] && [ "$f" = "$HS/SKILL.md" ]; then
      # main's launch-type text names files of the skill it bolds in the same sentence (expo-android-emulator)
      o="skills/expo-android-emulator/$ref"
      echo "OTHER   $f:$ln \`$ref\` is not under $dir; the sentence names **expo-android-emulator**: $(exists "$o")-> $o"
    else echo "$r $f:$ln \`$ref\` -> $t"; fi
  done
done
sec '1b. mobile-accessibility names `references/driving.md` twice: once for ios-simulator, once for android-emulator-harness'
git show "$H:skills/mobile-accessibility/SKILL.md" | grep -nE -B1 'references/driving\.md'
echo "$(exists skills/ios-simulator/references/driving.md) skills/ios-simulator/references/driving.md"
echo "$(exists $HS/references/driving.md) $HS/references/driving.md"

sec '2. Skill names in bold, each must be skills/<name>/SKILL.md with a matching name: field'
for f in $FILES; do
  git show "$H:$f" | grep -noE '\*\*[a-z0-9]+(-[a-z0-9]+)+\*\*' | tr -d '*' | while IFS=: read -r ln name; do
    t="skills/$name/SKILL.md"
    if git cat-file -e "$H:$t" 2>/dev/null; then
      fm=$(git show "$H:$t" | awk '/^name:/{print $2; exit}')
      echo "EXISTS  $f:$ln **$name** -> $t (frontmatter name: $fm)"
    else
      echo "MISSING $f:$ln **$name** -> $t"
    fi
  done
done

sec '3. Sections and blocks the text points at by name'
show() { printf '%s\n' "-- $1"; shift; "$@" || echo "   NOT FOUND"; }
show 'apk.md points at driving.md "Log in"'            sh -c "git show $H:$HS/references/apk.md | grep -n 'Log in'; git show $H:$HS/references/driving.md | grep -n '^## Log in'"
show 'driving.md ladder points at "Coordinates" below' sh -c "git show $H:$HS/references/driving.md | grep -nE 'see \"Coordinates\" below|^## Coordinates'"
show 'core loop step 4 and driving.md point at the Expo Go and development builds paragraph in core section 4' sh -c "git show $H:$HS/SKILL.md | grep -nE 'section 4 below|^## 4\\.|Expo Go and development builds:'; git show $H:$HS/references/driving.md | grep -n 'the caveat is in the core'"
show 'core loop step 3 points at section 3 below'      sh -c "git show $H:$HS/SKILL.md | grep -nE 'section 3 below|^## 3\\.'"
show 'prerequisites.md variable block defines \$MAESTRO and \$ADB' sh -c "git show $H:$HS/references/prerequisites.md | grep -nE '^MAESTRO=|ADB=\"'"
show 'capture.md points at lifecycle.md for the fixed serial' sh -c "git show $H:$HS/references/capture.md | grep -n 'fixed serial'; git show $H:$HS/references/lifecycle.md | grep -nE 'fixes the console port|emulator-5554' | head -3"
show 'capture.md says driving.md tells where Maestro puts a takeScreenshot file' sh -c "git show $H:$HS/references/capture.md | grep -n 'where Maestro puts the file'; git show $H:$HS/references/driving.md | grep -n 'takeScreenshot/<name>.png'"
show 'driving.md and capture.md name the pixel space of each other' sh -c "git show $H:$HS/references/driving.md | grep -n 'capture.md'; git show $H:$HS/references/capture.md | grep -n 'driving.md'"

sec '4. Mutual discoverability: the pointers, file:line'
echo '-- the harness names mobile-accessibility'
git grep -n 'mobile-accessibility' "$H" -- "$HS" | sed "s/^$H://" | cut -c1-200
echo '-- mobile-accessibility names android-emulator-harness'
git grep -n 'android-emulator-harness' "$H" -- skills/mobile-accessibility | sed "s/^$H://" | cut -c1-200

sec '5. Pointers into the removed text, searched across skills/, agents/, and README.md at the head'
for pat in 'section 5' 'section 4' 'refcount' 'env file' 'Dark Office' 'interactive picker' 'auto-targets' 'Detox|Appium' 'get\.maestro\.mobile\.dev'; do
  echo "-- pattern: $pat"
  git grep -n -iE "$pat" "$H" -- skills/android-emulator-harness skills/android-emulator-mask-testing skills/mobile-accessibility skills/android-accessibility-audit skills/expo-developer-tools skills/expo-ios-simulator skills/ios-simulator skills/android-emulator-triage skills/android-emulator-flow-evidence skills/expo-android-emulator agents README.md | sed "s/^$H://" | cut -c1-220 || true
  [ "${PIPESTATUS[0]}" = 0 ] || echo "   (no hit)"
done
echo '-- any statement that login lives in the core SKILL.md'
git grep -n -iE 'login|log in' "$H" -- skills/android-emulator-harness skills/android-emulator-mask-testing skills/mobile-accessibility skills/android-accessibility-audit skills/android-emulator-triage skills/android-emulator-flow-evidence skills/expo-android-emulator agents README.md | sed "s/^$H://" | grep -viE 'relogin|login package|A new login|any login after|amd64/login|playwright-harness' | cut -c1-220
echo '-- statements elsewhere about where the harness gate or driving text lives'
git grep -n -iE "harness.{0,60}(logcat gate|assertion model|section)|base's (HARD )?logcat gate" "$H" -- skills agents README.md | sed "s/^$H://" | cut -c1-240

sec '6. What the two new files say about android-emulator-mask-testing, against that skill at the head (unchanged by this diff)'
git show "$H:$HS/references/capture.md" | grep -nE 'mask-testing' -A1 | cut -c1-200
git show "$H:$HS/references/driving.md" | grep -nE 'mask-testing' | cut -c1-200
echo '-- the mask skill, lines 29-33 and 84-90'
git show "$H:skills/android-emulator-mask-testing/SKILL.md" | sed -n '29,33p;84,90p' | cut -c1-200
echo "-- files changed under the mask skill, origin/main...$H: $(git diff --name-only origin/main...$H -- skills/android-emulator-mask-testing | wc -l)"

sec '7. Pointers at the harness from the skills that reached main after this branch was cut'
git grep -n -E 'android-emulator-harness' "$H" -- skills/android-emulator-triage skills/android-emulator-flow-evidence skills/expo-android-emulator skills/android-accessibility-audit | sed "s/^$H://" | cut -c1-260
echo '-- harness step numbers and section names those skills cite, against the core at the head'
git show "$H:$HS/SKILL.md" | grep -nE '^[0-9]\. \*\*|^## '
