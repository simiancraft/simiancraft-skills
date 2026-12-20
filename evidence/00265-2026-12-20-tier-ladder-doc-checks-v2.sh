#!/usr/bin/env bash
# Structural checks for the zone-composer tier-ladder documentation change (pull request 265), second version.
# Parts 1 to 6 are the checks of 00265-2026-12-20-tier-ladder-doc-checks.sh, run against a newer head.
# Parts 7 and 8 are new: they compare the head with the commit that was reviewed before it.
# Reads every commit with `git show`, so the working tree does not matter.
# Usage, inside any clone that has the three commits:
#   bash 00265-2026-12-20-tier-ladder-doc-checks-v2.sh [base-sha] [reviewed-sha] [head-sha]
# Part 6 asks GitHub's Markdown endpoint to render each version and needs `gh`; set SKIP_RENDER=1 to leave it out.
# The YAML front matter is cut before rendering, since the endpoint would render it as prose.
set -u
base=${1:-4c14595ac5f2e96b586d222110226d8324583b2e}
reviewed=${2:-7e6ca9787d2224d34a4cf04d0b8995e8f3b0b1f2}
head=${3:-fde10425777b1aae470e14ef7c593827a6f7ed92}
skill=skills/zone-composer/SKILL.md
keys=skills/zone-composer/references/key-patterns.md
fail=0
check() { if [ "$2" = "$3" ]; then echo "ok    $1: $2"; else echo "FAIL  $1: got [$2], expected [$3]"; fail=1; fi; }
added() { git diff -U0 "$base" "$head" -- "$@" | grep '^+' | grep -v '^+++' | sed 's/^+//'; }
revised() { git diff -U0 "$reviewed" "$head" -- "$@" | grep '^+' | grep -v '^+++' | sed 's/^+//'; }
# How many lines of a file at a commit hold a fixed string.
holds() { git show "$1:$2" | grep -c -F -e "$3"; }
# The line numbers of a file at a commit that hold a fixed string, space separated.
where() { git show "$1:$2" | grep -n -F -e "$3" | cut -d: -f1 | tr '\n' ' '; }

echo "base     $base"
echo "reviewed $reviewed"
echo "head     $head"

echo; echo "== 1. extent of the change, base to head =="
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
  echo; echo "== 6. GitHub's own Markdown renderer: base, reviewed, and head =="
  count() { grep -o "$1" | wc -l | tr -d ' '; }
  render() { git show "$1:$2" | awk 'NR==1 && $0=="---" {fm=1; next} fm && $0=="---" {fm=0; next} !fm' | jq -Rs '{text: ., mode: "markdown"}' | gh api markdown --input -; }
  # Prints: tables, table rows, code blocks, level-3 headings, paragraphs.
  counts() { printf '%s %s %s %s %s' "$(printf '%s' "$1" | count '<table')" "$(printf '%s' "$1" | count '<tr')" "$(printf '%s' "$1" | count '<pre')" "$(printf '%s' "$1" | count '<h3')" "$(printf '%s' "$1" | count '<p[ >]')"; }
  for f in "$skill" "$keys"; do
    base_html=$(render "$base" "$f"); reviewed_html=$(render "$reviewed" "$f"); head_html=$(render "$head" "$f")
    read -r bt br bp bh bg <<<"$(counts "$base_html")"
    read -r ht hr hp hh hg <<<"$(counts "$head_html")"
    echo "$f  base to head: tables $bt -> $ht, table rows $br -> $hr, code blocks $bp -> $hp, level-3 headings $bh -> $hh, paragraphs $bg -> $hg"
    if [ "$f" = "$skill" ]; then
      check "tables added" "$((ht - bt))" "1"
      check "table rows added (5 in the tier table, 1 smell row)" "$((hr - br))" "6"
      check "code blocks added (the ladder)" "$((hp - bp))" "1"
      check "level-3 headings added" "$((hh - bh))" "1"
      check "paragraphs added" "$((hg - bg))" "5"
      echo "the tier table as rendered at the head:"
      printf '%s' "$head_html" | tr '\n' ' ' | grep -o '<table[^>]*> *<thead> *<tr> *<th>Tier</th>.*</table>' | sed 's#</table>.*#</table>#' \
        | sed 's#</tr>#</tr>\n#g' | sed 's/<[^>]*>/ /g; s/  */ /g; s/^ /        /' | cut -c1-150
    else
      check "tables added" "$((ht - bt))" "0"
      check "table rows added" "$((hr - br))" "0"
      check "code blocks added" "$((hp - bp))" "0"
      check "paragraphs added" "$((hg - bg))" "1"
    fi
    check "reviewed to head, same counts of tables, rows, code blocks, level-3 headings, and paragraphs" "$(counts "$head_html")" "$(counts "$reviewed_html")"
  done
fi

echo; echo "== 7. extent of the revision, reviewed to head =="
git diff --numstat "$reviewed" "$head"
check "files changed" "$(git diff --name-only "$reviewed" "$head" | tr '\n' ' ')" "$skill "
check "lines added, lines removed" "$(git diff --numstat "$reviewed" "$head" | awk '{a+=$1; d+=$2} END {print a", "d}')" "3, 3"
check "lines of SKILL.md replaced in place (old start,count to new start,count)" "$(git diff -U0 "$reviewed" "$head" -- "$skill" | grep -o '^@@ [^@]*@@' | tr '\n' ' ')" "@@ -292 +292 @@ @@ -331 +331 @@ @@ -333 +333 @@ "
check "line count of SKILL.md, reviewed and head" "$(git show "$reviewed:$skill" | wc -l | tr -d ' ') $(git show "$head:$skill" | wc -l | tr -d ' ')" "335 335"
check "key-patterns.md is the same blob at reviewed and head" "$(git rev-parse "$head:$keys")" "$(git rev-parse "$reviewed:$keys")"
check "em dashes on the revised lines" "$(revised | grep -c '—')" "0"
check "en dashes on the revised lines" "$(revised | grep -c '–')" "0"

echo; echo "== 8. the wording the review of the earlier commit asked to change =="
echo "-- the three replaced lines as they stand at the head --"
for n in 292 331 333; do printf 'L%s: ' "$n"; git show "$head:$skill" | sed -n "${n}p"; done
echo "-- point 1a: the repair no longer stops one tier down --"
check "\"so both sides import it from below\", lines at reviewed" "$(where "$reviewed" "$skill" 'so both sides import it from below')" "292 333 "
check "\"so both sides import it from below\", lines at head" "$(where "$head" "$skill" 'so both sides import it from below')" ""
check "\"down a tier\", lines at head" "$(where "$head" "$skill" 'down a tier')" ""
check "\"to a tier that every one of its importers can legally import from\", lines at head" "$(where "$head" "$skill" 'to a tier that every one of its importers can legally import from')" "292 333 "
check "\"one tier down is not always far enough\", lines at head" "$(where "$head" "$skill" 'one tier down is not always far enough')" "333 "
echo "-- point 1b: the second repair moves the dependency up and passes values down --"
check "\"move the importer up into the domain instead\", lines at reviewed" "$(where "$reviewed" "$skill" 'move the importer up into the domain instead')" "333 "
check "\"move the importer up into the domain instead\", lines at head" "$(where "$head" "$skill" 'move the importer up into the domain instead')" ""
check "\"passes the lower component what it needs as props\", lines at head" "$(where "$head" "$skill" 'passes the lower component what it needs as props')" "333 "
check "\"pass the lower component what it needs as props\", lines at head" "$(where "$head" "$skill" 'pass the lower component what it needs as props')" "292 "
echo "-- point 1c: a two-way dependency is conditional, and the defect does not depend on it --"
check "\"that also depends on it, a two-way dependency\", lines at reviewed" "$(where "$reviewed" "$skill" 'that also depends on it, a two-way dependency')" "333 "
check "\"that also depends on it, a two-way dependency\", lines at head" "$(where "$head" "$skill" 'that also depends on it, a two-way dependency')" ""
check "\"when that feature also depends on it the two form a two-way dependency\", lines at head" "$(where "$head" "$skill" 'when that feature also depends on it the two form a two-way dependency')" "333 "
check "\"whether or not anything imports back\", lines at head" "$(where "$head" "$skill" 'whether or not anything imports back')" "333 "
echo "-- point 2: the ladder no longer places the shared-language folders --"
check "\"they sit below Domain with the portable tiers\", lines at reviewed" "$(where "$reviewed" "$skill" 'they sit below Domain with the portable tiers')" "331 "
check "\"they sit below Domain with the portable tiers\", lines at head" "$(where "$head" "$skill" 'they sit below Domain with the portable tiers')" ""
check "\"they never import from a\", lines at head" "$(where "$head" "$skill" 'they never import from a')" ""
check "\"charts/\", lines of SKILL.md at base (the folder tree)" "$(where "$base" "$skill" 'charts/')" "303 "
check "\"charts/\", lines of SKILL.md at reviewed" "$(where "$reviewed" "$skill" 'charts/')" "306 331 "
check "\"charts/\", lines of SKILL.md at head (the folder tree only)" "$(where "$head" "$skill" 'charts/')" "306 "
check "\"datetime/\", lines of SKILL.md at head (the folder tree only)" "$(where "$head" "$skill" 'datetime/')" "306 "
check "\"charts/\" or \"datetime/\" in key-patterns.md at head" "$(holds "$head" "$keys" 'charts/') $(holds "$head" "$keys" 'datetime/')" "0 0"
check "line 331 at head, whole" "$(git show "$head:$skill" | sed -n 331p)" "The route shell sits above the ladder and imports into it."
check "the ladder line at head (UI is above Primitives)" "$(git show "$head:$skill" | sed -n 321p)" "Screen → Domain → UI → Primitives"

echo
if [ $fail = 0 ]; then echo "RESULT: every check passed"; else echo "RESULT: at least one check FAILED"; fi
exit $fail
