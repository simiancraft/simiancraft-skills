#!/usr/bin/env bash
# What a merge of the base into the head brought, and which stored receipts it reaches.
# Reads commits with git alone; never the working tree.
#
#   00294-2026-12-21-catch-up-check.sh <checkout> <old base> <old head> <new base> <new head> <dir of the stored 00294 scripts>
set -u
cd "$1" || exit 2
OB=$(git rev-parse "$2"); OH=$(git rev-parse "$3"); NB=$(git rev-parse "$4"); NH=$(git rev-parse "$5"); SCR=$6
N=skills/android-emulator-flow-evidence; HS=skills/android-emulator-harness
OWN="$N/SKILL.md $N/references/artifact-contract.md $N/references/flow-manifest.md $N/references/screenshots.md $N/references/video.md"
pass=0; fail=0
ok() { if [ "$2" = "$3" ]; then pass=$((pass+1)); echo "  PASS  $1 ($2)"; else fail=$((fail+1)); echo "  FAIL  $1 (got $2, expected $3)"; fi; }
echo "# catch-up check; $(date -u +%Y-%m-%dT%H:%M:%SZ); $(git --version)"
echo "old base $OB"; echo "old head $OH"; echo "new base $NB"; echo "new head $NH"
echo
echo "== 1. the merge"
echo "new head's parents: $(git rev-parse "$NH^1") $(git rev-parse "$NH^2")"
ok "first parent of the new head is the old head" "$(git rev-parse "$NH^1")" "$OH"
ok "second parent of the new head is the new base" "$(git rev-parse "$NH^2")" "$NB"
ok "the new head has two parents" "$(git rev-list --parents -n 1 "$NH" | wc -w)" 3
echo
echo "== 2. incoming: git diff --numstat <old head> <new head>"
git diff --numstat "$OH" "$NH"
echo "incoming paths: $(git diff --name-only "$OH" "$NH" | wc -l)"
ok "incoming paths among lockfile, package manifest, lint, type, and workflow configuration" "$(git diff --name-only "$OH" "$NH" | grep -cE '^(bun\.lock|bun\.lockb|package\.json|biome\.jsonc?|bunfig\.toml|tsconfig.*\.json|\.github/)')" 0
ok "incoming paths under $N/" "$(git diff --name-only "$OH" "$NH" | grep -c "^$N/")" 0
echo "incoming paths the change also touches:"
LC_ALL=C comm -12 <(git diff --name-only "$OH" "$NH" | LC_ALL=C sort) <(git diff --name-only "$OB" "$OH" | LC_ALL=C sort) | sed 's/^/    /'
echo "incoming paths under $HS/:"
git diff --name-only "$OH" "$NH" -- "$HS" | sed 's/^/    /'
echo
echo "== 3. the change: git diff --numstat <base> <head>, old pair then new pair"
git diff --numstat "$OB" "$OH"; echo "--"; git diff --numstat "$NB" "$NH"
echo "per file, git diff <base> <head> -- <file> | git patch-id --stable, old pair against new pair:"
for f in $(git diff --name-only "$OB" "$OH"); do
  a=$(git diff "$OB" "$OH" -- "$f" | git patch-id --stable | cut -d' ' -f1); b=$(git diff "$NB" "$NH" -- "$f" | git patch-id --stable | cut -d' ' -f1)
  if [ "$a" = "$b" ]; then echo "    same patch       $f"; else echo "    DIFFERENT patch  $f"; fi
done
ok "files whose patch is the same in both pairs" "$(for f in $(git diff --name-only "$OB" "$OH"); do [ "$(git diff "$OB" "$OH" -- "$f" | git patch-id --stable | cut -d' ' -f1)" = "$(git diff "$NB" "$NH" -- "$f" | git patch-id --stable | cut -d' ' -f1)" ] && echo y; done | wc -l)" 6
echo "the one file whose patch differs, old pair:"
git diff -U0 "$OB" "$OH" -- README.md | grep '^[-+]' | grep -v -e '^--- ' -e '^+++ ' | cut -c1-150 | sed 's/^/    /'
echo "new pair:"
git diff -U0 "$NB" "$NH" -- README.md | grep '^[-+]' | grep -v -e '^--- ' -e '^+++ ' | cut -c1-150 | sed 's/^/    /'
echo
echo "== 4. same blob at the old head and the new head?"
s=0
for f in $OWN $(git ls-tree -r --name-only "$NH" "$HS/references/") ; do
  x=$(git rev-parse -q --verify "$OH:$f" 2>/dev/null || echo absent); y=$(git rev-parse -q --verify "$NH:$f" 2>/dev/null || echo absent)
  if [ "$x" = "$y" ]; then s=$((s+1)); echo "    same       $f"; else echo "    DIFFERENT  $f"; fi
done
ok "the five files of the new skill and every file under $HS/references/ are the same blobs" "$s" "$(( 5 + $(git ls-tree -r --name-only "$NH" "$HS/references/" | wc -l) ))"
ok "tree of $N at the old head and at the new head" "$(git rev-parse "$NH:$N")" "$(git rev-parse "$OH:$N")"
for f in $HS/SKILL.md README.md; do
  x=$(git rev-parse "$OH:$f"); y=$(git rev-parse "$NH:$f"); echo "    $([ "$x" = "$y" ] && echo same || echo DIFFERENT)  $f"
done
echo
echo "== 5. where the change's lines sit in the two files the merge edited"
w() { git show "$1:$2" | grep -n -F -- "$3" | cut -d: -f1 | tr '\n' ' '; }
for c in "$OH" "$NH"; do
  echo "at $(git rev-parse --short "$c"):"
  echo "    harness SKILL.md, '**Proof of a driven flow** is the companion skill **android-emulator-flow-evidence**': line $(w "$c" $HS/SKILL.md '**Proof of a driven flow** is the companion skill **android-emulator-flow-evidence**')"
  echo "    harness SKILL.md, headings '## 4.' and '## 5.': lines $(git show "$c:$HS/SKILL.md" | grep -n '^## [45]\.' | cut -c1-60 | tr '\n' ';')"
  echo "    harness SKILL.md, lines with 'exec-out screencap -p': $(w "$c" $HS/SKILL.md 'exec-out screencap -p')"
  echo "    README.md, the entry '- **[\`android-emulator-flow-evidence\`]': line $(w "$c" README.md '- **[`android-emulator-flow-evidence`](skills/android-emulator-flow-evidence/SKILL.md)**')"
  echo "    README.md, entries between '#### Android' and '#### iOS': $(git show "$c:README.md" | awk '/^#### Android/{on=1;next} /^#### /{on=0} on && /^- \*\*\[/{n++} END{print n}')"
done
ok "the harness paragraph of the change is the same text at both heads" "$(git show "$NH:$HS/SKILL.md" | grep -A3 -F '**Proof of a driven flow**' | sha256sum | cut -c1-16)" "$(git show "$OH:$HS/SKILL.md" | grep -A3 -F '**Proof of a driven flow**' | sha256sum | cut -c1-16)"
ok "the README entry of the change is the same line at both heads" "$(git show "$NH:README.md" | grep -F '**[`android-emulator-flow-evidence`]' | sha256sum | cut -c1-16)" "$(git show "$OH:README.md" | grep -F '**[`android-emulator-flow-evidence`]' | sha256sum | cut -c1-16)"
echo
echo "== 6. the skills badge against the directories under skills/"
for c in "$OB" "$OH" "$NB" "$NH"; do
  echo "    $(git rev-parse --short "$c"): badge $(git show "$c:README.md" | grep -o 'badge/skills-[0-9]*' | head -1 | cut -d- -f2); directories $(git ls-tree -d --name-only "$c" skills/ | wc -l)"
done
b=$(git show "$NH:README.md" | grep -o 'badge/skills-[0-9]*' | head -1 | cut -d- -f2); d=$(git ls-tree -d --name-only "$NH" skills/ | wc -l)
ok "the badge at the new head equals the directories under skills/ at the new head" "$b" "$d"
echo
echo "== 7. which stored scripts read a path the merge changed"
echo "repository paths named in each stored script (file names with a slash or README.md):"
for f in "$SCR"/00294-2026-12-21-*.sh "$SCR"/00294-2026-12-21-*.py; do
  hit=$(grep -oE "README\.md|android-emulator-harness/SKILL\.md|HARNESS(_DIR)? \+ '/SKILL\.md'|\\\$HARNESS/[a-zA-Z/.-]+|agents/[a-z-]+\.md|expo-[a-z-]+" "$f" | sort -u | tr '\n' ' ')
  [ -n "$hit" ] && echo "    $(basename "$f"): $hit"
done
echo "scripts that name README.md or the harness SKILL.md: $(grep -lE "README\.md|android-emulator-harness/SKILL\.md|HARNESS(_DIR)? \+ '/SKILL\.md'" "$SCR"/00294-2026-12-21-*.sh "$SCR"/00294-2026-12-21-*.py | xargs -n1 basename | tr '\n' ' ')"
echo
echo "== tally: PASS $pass  FAIL $fail"
