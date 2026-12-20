#!/usr/bin/env bash
# Structural checks for the zone-composer tier-ladder documentation change (pull request 265).
# Reads both commits with `git show`, so the working tree does not matter.
# Usage, inside any clone that has both commits:
#   bash 00265-2026-12-20-tier-ladder-doc-checks.sh [base-sha] [head-sha]
# Part 6 asks GitHub's Markdown endpoint to render both versions and needs `gh`; set SKIP_RENDER=1 to leave it out.
# The YAML front matter is cut before rendering, since the endpoint would render it as prose.
set -u
base=${1:-4c14595ac5f2e96b586d222110226d8324583b2e}
head=${2:-7e6ca9787d2224d34a4cf04d0b8995e8f3b0b1f2}
skill=skills/zone-composer/SKILL.md
keys=skills/zone-composer/references/key-patterns.md
fail=0
check() { if [ "$2" = "$3" ]; then echo "ok    $1: $2"; else echo "FAIL  $1: got [$2], expected [$3]"; fail=1; fi; }
added() { git diff -U0 "$base" "$head" -- "$@" | grep '^+' | grep -v '^+++' | sed 's/^+//'; }

echo "base $base"
echo "head $head"

echo; echo "== 1. extent of the change =="
git diff --numstat "$base" "$head"
check "files changed" "$(git diff --name-only "$base" "$head" | tr '\n' ' ')" "$skill $keys "
check "lines added, lines removed" "$(git diff --numstat "$base" "$head" | awk '{a+=$1; d+=$2} END {print a", "d}')" "26, 0"

echo; echo "== 2. house punctuation on the added lines =="
check "em dashes on added lines" "$(added | grep -c '—')" "0"
check "en dashes on added lines" "$(added | grep -c '–')" "0"

echo; echo "== 3. every cross-reference on the added lines names a real passage at the head =="
# An italic phrase on an added line is a cross-reference. It resolves when exactly one heading or one
# bold paragraph lead in the two files begins with that phrase.
refs=$(added | sed 's/\*\*[^*]*\*\*//g' | grep -o '\*[^*]*\*' | tr -d '*' | sort -u)
echo "$refs" | sed 's/^/reference: /'
check "distinct cross-references" "$(echo "$refs" | wc -l | tr -d ' ')" "5"
while IFS= read -r ref; do
  hits=$(for f in "$skill" "$keys"; do
    git show "$head:$f" | grep -n -E "^(#+ |\*\*)" | grep -F -e "# $ref" -e "**$ref" | sed "s#^#$f:#" | cut -c1-120
  done)
  n=$(printf '%s\n' "$hits" | grep -c .)
  check "targets for \"$ref\"" "$n" "1"
  printf '%s\n' "$hits" | sed 's/^/        -> /'
done <<<"$refs"
for f in "$skill" "$keys"; do
  check "file exists at head: $f" "$(git cat-file -e "$head:$f" 2>/dev/null && echo yes || echo no)" "yes"
done
check "SKILL.md names references/key-patterns.md on an added line" "$(added "$skill" | grep -c 'references/key-patterns.md')" "1"
check "key-patterns.md names SKILL.md on an added line" "$(added "$keys" | grep -c 'SKILL.md')" "1"

echo; echo "== 4. added table rows keep the two-column shape of their tables =="
added | grep '^|' | awk -F'|' '{print NF-2}' | sort | uniq -c | sed 's/^ *\([0-9]*\) \(.*\)$/rows: \1, cells per row: \2/'
check "added table rows (header, separator, 4 tiers, 1 smell)" "$(added | grep -c '^|')" "7"
check "distinct cell counts among them" "$(added | grep '^|' | awk -F'|' '{print NF-2}' | sort -u | tr '\n' ' ')" "2 "

echo; echo "== 5. what else in the repository names the skill =="
git grep -n -i -e 'zone-composer' -e 'zone composer' "$head" -- ':!skills/zone-composer' | cut -d: -f2-3
check "TypeScript or JSON files that name the skill" "$(git grep -l -i -e 'zone-composer' -e 'zone composer' "$head" -- '*.ts' '*.json' '*.jsonc' | wc -l | tr -d ' ')" "0"
check "files outside the skill that name it" "$(git grep -l -i -e 'zone-composer' -e 'zone composer' "$head" -- ':!skills/zone-composer' | cut -d: -f2 | tr '\n' ' ')" "README.md "

if [ "${SKIP_RENDER:-0}" != 1 ]; then
  echo; echo "== 6. GitHub's own Markdown renderer, base against head =="
  count() { grep -o "$1" | wc -l | tr -d ' '; }
  for f in "$skill" "$keys"; do
    for side in base head; do
      sha=$base; [ $side = head ] && sha=$head
      html=$(git show "$sha:$f" | awk 'NR==1 && $0=="---" {fm=1; next} fm && $0=="---" {fm=0; next} !fm' | jq -Rs '{text: ., mode: "markdown"}' | gh api markdown --input -)
      eval "${side}_table=$(printf '%s' "$html" | count '<table')"
      eval "${side}_tr=$(printf '%s' "$html" | count '<tr')"
      eval "${side}_pre=$(printf '%s' "$html" | count '<pre')"
      eval "${side}_h3=$(printf '%s' "$html" | count '<h3')"
      eval "${side}_p=$(printf '%s' "$html" | count '<p[ >]')"
      [ $side = head ] && head_html=$html
    done
    echo "$f  tables $base_table -> $head_table, table rows $base_tr -> $head_tr, code blocks $base_pre -> $head_pre, level-3 headings $base_h3 -> $head_h3"
    if [ "$f" = "$skill" ]; then
      check "tables added" "$((head_table - base_table))" "1"
      check "table rows added (5 in the tier table, 1 smell row)" "$((head_tr - base_tr))" "6"
      check "code blocks added (the ladder)" "$((head_pre - base_pre))" "1"
      check "level-3 headings added" "$((head_h3 - base_h3))" "1"
      check "paragraphs added" "$((head_p - base_p))" "5"
      echo "the tier table as rendered:"
      printf '%s' "$head_html" | tr '\n' ' ' | grep -o '<table[^>]*> *<thead> *<tr> *<th>Tier</th>.*</table>' | sed 's#</table>.*#</table>#' \
        | sed 's#</tr>#</tr>\n#g' | sed 's/<[^>]*>/ /g; s/  */ /g; s/^ /        /' | cut -c1-150
    else
      check "tables added" "$((head_table - base_table))" "0"
      check "table rows added" "$((head_tr - base_tr))" "0"
      check "code blocks added" "$((head_pre - base_pre))" "0"
      check "paragraphs added" "$((head_p - base_p))" "1"
    fi
  done
fi

echo
if [ $fail = 0 ]; then echo "RESULT: every check passed"; else echo "RESULT: at least one check FAILED"; fi
exit $fail
