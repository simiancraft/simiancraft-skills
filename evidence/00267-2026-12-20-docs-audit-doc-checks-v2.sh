#!/usr/bin/env bash
# Structural checks for the how-to-plan pre-destruction docs audit change (pull request 267), version 2.
# Reads three commits with `git show`, so the working tree does not matter:
#   base      the commit of main the head contains
#   reviewed  the commit the first review read
#   head      the commit under proof
# Usage, inside any clone that has the three commits:
#   bash 00267-2026-12-20-docs-audit-doc-checks-v2.sh [base] [reviewed] [head]
# Parts 1 to 11 are the first version's checks of base against head, with the wording of the two lines the
# revision changed brought up to the head. Part 12 is new: the revision itself, reviewed against head.
# Part 8 fetches the body of issue 2, and parts 10 and 12 ask GitHub's Markdown endpoint to render files;
# those need `gh`. Set SKIP_GH=1 to leave them out.
# The checks show where text stands and how it renders. A phrase check shows presence only; whether a
# sentence says the right thing is for a reader.
set -u
base=${1:-65a63377584b5db38bd5b655fecce78a868e85d0}
reviewed=${2:-619e7241d4e271091b1d1ba0e7360f86195d9463}
head=${3:-ac7025266906cc8a7c1e77ffb5fd4c0e341a6cea}
first_base=e07f578b761f00e69b0ad2f69c4c8b2c549987d8
first_head=5948d1f07cc9d55a6f7324c305bdeeb5331f7bf7
repo=simiancraft/simiancraft-skills
folder=skills/how-to-plan
skill=$folder/SKILL.md
tmpl=$folder/references/plan-template.md
ex=$folder/references/example-plan.md
fail=0
check() { if [ "$2" = "$3" ]; then echo "ok    $1: $2"; else echo "FAIL  $1: got [$2], expected [$3]"; fail=1; fi; }
added() { git diff -U0 "$base" "$head" -- "$@" | grep '^+' | grep -v '^+++' | sed 's/^+//'; }
removed() { git diff -U0 "$base" "$head" -- "$@" | grep '^-' | grep -v '^---' | sed 's/^-//'; }
# The line numbers of a file at a commit that hold a fixed string, space separated.
where() { git show "$1:$2" | grep -n -F -e "$3" | cut -d: -f1 | tr '\n' ' '; }
# The line numbers of a file at a commit that are exactly a string.
whole() { git show "$1:$2" | grep -n -x -F -e "$3" | cut -d: -f1 | tr '\n' ' '; }
line() { git show "$1:$2" | sed -n "${3}p"; }

echo "base     $base"
echo "reviewed $reviewed"
echo "head     $head"

echo; echo "== 1. extent of the change =="
git diff --numstat "$base" "$head"
check "the base is an ancestor of the head (so base against head is the change and nothing else)" "$(git merge-base --is-ancestor "$base" "$head" && echo yes)" "yes"
check "parent of the head is the reviewed commit" "$(git rev-parse "$head^")" "$reviewed"
check "parents of the reviewed commit: the first proof's head, then the base (a merge of main)" "$(git rev-parse "$reviewed^1" "$reviewed^2" | tr '\n' ' ')" "$first_head $base "
check "the skill folder is the same tree at the base and at the first proof's base" "$(git rev-parse "$base:$folder")" "$(git rev-parse "$first_base:$folder")"
check "the skill folder is the same tree at the reviewed commit and at the first proof's head" "$(git rev-parse "$reviewed:$folder")" "$(git rev-parse "$first_head:$folder")"
check "files changed" "$(git diff --name-only "$base" "$head" | tr '\n' ' ')" "$skill $ex $tmpl "
check "lines added, lines removed" "$(git diff --numstat "$base" "$head" | awk '{a+=$1; d+=$2} END {print a", "d}')" "63, 9"
check "other files of the skill folder are the same blobs (anti-patterns.md, file-tree-annotations.md)" \
  "$(git rev-parse "$head:$folder/references/anti-patterns.md" "$head:$folder/references/file-tree-annotations.md" | tr '\n' ' ')" \
  "$(git rev-parse "$base:$folder/references/anti-patterns.md" "$base:$folder/references/file-tree-annotations.md" | tr '\n' ' ')"

echo; echo "== 2. house punctuation and placeholder names on the added lines =="
check "added lines" "$(added | wc -l | tr -d ' ')" "63"
check "em dashes on added lines" "$(added | grep -c '—')" "0"
check "en dashes on added lines" "$(added | grep -c '–')" "0"
check "added lines that carry the issue's private-project nouns (guideId, availabilit, lifeguides, .sql.ts, docs/database, session-7)" \
  "$(added | grep -c -i -e 'guideId' -e 'availabilit' -e 'lifeguides' -e '\.sql\.ts' -e 'docs/database' -e 'session-7')" "0"

echo; echo "== 3. the new section: where it stands in SKILL.md =="
check "\"### Pre-destruction docs audit\", lines at base" "$(whole "$base" "$skill" '### Pre-destruction docs audit')" ""
check "\"### Pre-destruction docs audit\", lines at head" "$(whole "$head" "$skill" '### Pre-destruction docs audit')" "263 "
check "\"## Step 7: The Inspector Gadget Rule; plans self-destruct when done\", line at head (the section is inside Step 7)" "$(whole "$head" "$skill" '## Step 7: The Inspector Gadget Rule; plans self-destruct when done')" "251 "
check "\"### Two-key handshake (mandatory)\", line at head (the section is before the handshake)" "$(whole "$head" "$skill" '### Two-key handshake (mandatory)')" "287 "
check "\"## Reference index\", line at head (first heading after Step 7)" "$(whole "$head" "$skill" '## Reference index')" "347 "
echo "-- the numbered steps of the section, lines 264 to 286 at the head --"
git show "$head:$skill" | sed -n '264,286p' | grep -n -E '^[0-9]+\. ' | sed 's/^\([0-9]*\):/\1 /' | awk '{printf "L%d: %s\n", $1+263, substr($0, index($0,$2))}' | cut -c1-90
check "numbered steps in the section" "$(git show "$head:$skill" | sed -n '264,286p' | grep -c -E '^[0-9]+\. \*\*')" "4"
check "their bold leads" "$(git show "$head:$skill" | sed -n '264,286p' | grep -E '^[0-9]+\. \*\*' | sed 's/^\([0-9]*\)\. \*\*\([^*]*\)\*\*.*/\1 \2/' | tr '\n' '|')" \
  "1 Identify durable claims in the plan.|2 Locate the target.|3 Migrate the knowledge.|4 Report the result in the deletion proposal.|"
check "sub-bullets under steps 1, 2, 3, and 4" "$(git show "$head:$skill" | sed -n '264,286p' | awk '/^[0-9]+\. /{if(n)printf "%d ",c; n++; c=0} /^   - /{c++} END{printf "%d ",c}')" "4 4 3 0 "

echo; echo "== 4. the handshake: a fourth condition, and the proposal sentence with the audit result =="
echo "-- conditions under protocol step 1 --"
conds() { git show "$1:$skill" | awk '/^1\. The agent proposes deletion \*\*only when all of the following are true\*\*:$/{on=1;next} on && /^   - /{print; next} on{exit}'; }
conds "$head" | cut -c1-110
check "conditions under protocol step 1, base and head" "$(conds "$base" | wc -l | tr -d ' ') $(conds "$head" | wc -l | tr -d ' ')" "3 4"
check "the fourth condition, line at head" "$(whole "$head" "$skill" '   - The pre-destruction docs audit above is complete: every durable claim is migrated, or the audit found none.')" "300 "
check "protocol step 2 is one line; its number at base and head" "$(git show "$base:$skill" | grep -n -E '^2\. The agent states the proposal explicitly' | cut -d: -f1) $(git show "$head:$skill" | grep -n -E '^2\. The agent states the proposal explicitly' | cut -d: -f1)" "275 301"
check "\"Durable knowledge has been migrated: [one entry per claim\", lines at head" "$(where "$head" "$skill" 'Durable knowledge has been migrated: [one entry per claim')" "301 "
check "\"I reviewed the plan for durable knowledge and found nothing not already captured by the diff or by code-level comments.\", lines at head" \
  "$(where "$head" "$skill" 'I reviewed the plan for durable knowledge and found nothing not already captured by the diff or by code-level comments.')" "301 "
check "\"May I delete the plan file at\" on protocol step 2, count at base and head (one per variant of the sentence)" \
  "$(line "$base" "$skill" 275 | grep -o 'May I delete the plan file at' | wc -l | tr -d ' ') $(line "$head" "$skill" 301 | grep -o 'May I delete the plan file at' | wc -l | tr -d ' ')" "1 2"
check "\"or do you want to hold off?\" on protocol step 2, count at base and head" \
  "$(line "$base" "$skill" 275 | grep -o 'or do you want to hold off?' | wc -l | tr -d ' ') $(line "$head" "$skill" 301 | grep -o 'or do you want to hold off?' | wc -l | tr -d ' ')" "1 2"
check "protocol steps 3 and 4 are unchanged lines (blank when no removed line starts with 3. or 4.)" "$(removed "$skill" | grep -c -E '^[34]\. ')" "0"
check "\"docs audit complete\" in the developer-ahead paragraph, lines at head" "$(where "$head" "$skill" 'validation green, docs audit complete, path checks pass')" "307 "
check "\"and the agent reports the audit result alongside the deletion\", lines at head" "$(where "$head" "$skill" 'and the agent reports the audit result alongside the deletion')" "307 "

echo; echo "== 5. the soft note the issue quotes is replaced in every file =="
check "\"If any convention is worth keeping\", SKILL.md lines at base" "$(where "$base" "$skill" 'If any convention is worth keeping')" "305 "
check "\"If any convention is worth keeping\", plan-template.md lines at base" "$(where "$base" "$tmpl" 'If any convention is worth keeping')" "113 "
check "\"Verify no convention is worth keeping\", example-plan.md lines at base" "$(where "$base" "$ex" 'Verify no convention is worth keeping')" "132 "
check "files at head, whole repository, that hold \"convention is worth keeping\"" "$(git grep -l -F 'convention is worth keeping' "$head" | wc -l | tr -d ' ')" "0"
audit_line='- Run the pre-destruction docs audit first: every durable claim is migrated (a repository edit in a prior commit; a follow-up idea in an opened issue, cited by number), or the audit explicitly found none.'
check "the replacement line, SKILL.md lines at head" "$(whole "$head" "$skill" "$audit_line")" "331 "
check "the replacement line, plan-template.md lines at head" "$(whole "$head" "$tmpl" "$audit_line")" "113 "
check "example-plan.md Commit 5 names the audit, line at head" "$(where "$head" "$ex" '- Run the pre-destruction docs audit first: confirm every Knowledge survival line reads migrated')" "132 "
box='- [ ] Durable knowledge migrated, or none found (pre-destruction docs audit).'
gone='- [ ] Plan file deleted (Inspector Gadget Rule: no orphan plans).'
check "the checklist line, lines at head in SKILL.md, plan-template.md, example-plan.md" "$(whole "$head" "$skill" "$box")$(whole "$head" "$tmpl" "$box")$(whole "$head" "$ex" "$box")" "339 122 143 "
check "the plan-deleted line directly follows it in each" "$(whole "$head" "$skill" "$gone")$(whole "$head" "$tmpl" "$gone")$(whole "$head" "$ex" "$gone")" "340 123 144 "
check "the checklist line at base, all three files" "$(whole "$base" "$skill" "$box")$(whole "$base" "$tmpl" "$box")$(whole "$base" "$ex" "$box")" ""

echo; echo "== 6. Knowledge survival: where it is listed, and where it is not =="
check "\"Knowledge survival\" lines at base, three files" "$(where "$base" "$skill" 'Knowledge survival')$(where "$base" "$tmpl" 'Knowledge survival')$(where "$base" "$ex" 'Knowledge survival')" ""
check "\"Knowledge survival\" lines in SKILL.md at head" "$(where "$head" "$skill" 'Knowledge survival')" "137 273 "
check "\"Knowledge survival\" lines in plan-template.md at head" "$(where "$head" "$tmpl" 'Knowledge survival')" "134 139 "
check "\"Knowledge survival\" lines in example-plan.md at head" "$(where "$head" "$ex" 'Knowledge survival')" "125 132 151 173 "
check "\"### Required sections, in order\" and \"Situational sections (include when relevant):\", lines at head" "$(whole "$head" "$skill" '### Required sections, in order')$(whole "$head" "$skill" 'Situational sections (include when relevant):')" "118 129 "
echo "-- the required sections, lines 120 to 127, same at base and head --"
git show "$head:$skill" | sed -n '120,127p' | sed 's/^\([0-9]*\. \*\*[^*]*\*\*\).*/\1/'
check "required-section lines 120 to 127, base against head" "$(git show "$head:$skill" | sed -n '120,127p' | sha256sum | cut -c1-16)" "$(git show "$base:$skill" | sed -n '120,127p' | sha256sum | cut -c1-16)"
check "numbered required sections at head" "$(git show "$head:$skill" | sed -n '119,128p' | grep -c -E '^[0-9]+\. \*\*')" "8"
check "situational bullets, base and head (lines 131 on, up to the next heading)" \
  "$(git show "$base:$skill" | sed -n '130,138p' | grep -c '^- \*\*') $(git show "$head:$skill" | sed -n '130,138p' | grep -c '^- \*\*')" "6 7"
check "\"All required sections present in order.\" stands unchanged, lines at base and head" "$(where "$base" "$skill" '- All required sections present in order.')$(where "$head" "$skill" '- All required sections present in order.')" "339 366 "
check "the acceptance list is the same text at base and head (from its heading to the end of the file)" \
  "$(git show "$head:$skill" | sed -n '/^## Acceptance criteria for a plan$/,$p' | sha256sum | cut -c1-16)" "$(git show "$base:$skill" | sed -n '/^## Acceptance criteria for a plan$/,$p' | sha256sum | cut -c1-16)"
check "plan-template.md: \"## Minimum viable plan (all required sections)\", its closing fence, \"## Optional sections (include when relevant)\", \"### Knowledge survival (recommended)\"" \
  "$(whole "$head" "$tmpl" '## Minimum viable plan (all required sections)')$(git show "$head:$tmpl" | grep -n -x '````' | cut -d: -f1 | tr '\n' ' ')$(whole "$head" "$tmpl" '## Optional sections (include when relevant)')$(whole "$head" "$tmpl" '### Knowledge survival (recommended)')" "5 130 132 134 "
check "\"Fill it in *as the plan is authored*\", SKILL.md lines at head" "$(where "$head" "$skill" 'Fill it in *as the plan is authored*')" "137 "
check "\"confirms every line's status before the agent proposes deletion\", plan-template.md lines at head" "$(where "$head" "$tmpl" "confirms every line's status before the agent proposes deletion")" "136 "

echo; echo "== 7. cross-references on the added lines name passages that exist at the head =="
s5=$(whole "$head" "$skill" '## Step 5: Draft the plan' | tr -d ' '); s6=$(git show "$head:$skill" | grep -n -E '^## Step 6: ' | cut -d: -f1)
sit=$(whole "$head" "$skill" 'Situational sections (include when relevant):' | tr -d ' ')
check "'see \"Situational sections\" in Step 5' (line 273): Step 5 heading, the list, Step 6 heading, in that order" "$s5 $sit $s6" "93 129 229"
check "'the pre-destruction docs audit in Step 7' (line 137) and 'SKILL.md Step 7' (template line 136): the section is between Step 7 and the next level-2 heading" \
  "$([ 251 -lt 263 ] && [ 263 -lt 347 ] && echo yes)" "yes"
check "'handshake step 2 below' (line 285): protocol step 2 is below it" "$([ 285 -lt 301 ] && echo yes)" "yes"
check "'The pre-destruction docs audit above' (line 300): the section is above it" "$([ 263 -lt 300 ] && echo yes)" "yes"
check "'Template in \`references/plan-template.md\`' (line 137): the file holds a Knowledge survival template" "$(git show "$head:$tmpl" | grep -c -x '## Knowledge survival')" "1"
echo "-- example-plan.md: the claims its Commit 4 and Commit 5 lines count --"
git show "$head:$ex" | sed -n '155,157p' | cut -c1-140
check "claims in the example's Knowledge survival section" "$(git show "$head:$ex" | sed -n '152,158p' | grep -c '^- \*\*')" "3"
check "of them, target = header comment (Commit 4 says two; Commit 5 says two)" "$(git show "$head:$ex" | sed -n '152,158p' | grep -c 'target = header comment in `features/resources/use-resource-actions.ts`')" "2"
check "of them, target = follow-up issue (Commit 5 says one)" "$(git show "$head:$ex" | sed -n '152,158p' | grep -c 'target = follow-up issue')" "1"
check "example-plan.md: the section is inside the fenced plan (opening fence, section, closing fence)" "$(git show "$head:$ex" | grep -n -x -e '````markdown' -e '## Knowledge survival' -e '````' | cut -d: -f1 | tr '\n' ' ')" "11 151 164 "
echo "-- text already in the example at the base that each of its three claims restates --"
check "\"consumers do not import individual actions\", example lines at base and head" "$(where "$base" "$ex" 'consumers do not import individual actions')$(where "$head" "$ex" 'consumers do not import individual actions')" "30 30 "
check "\"that is intentional for this plan (less indirection beats DRY at this size). Revisit if a sixth mutation is added.\", example lines at base and head" \
  "$(where "$base" "$ex" 'that is intentional for this plan (less indirection beats DRY at this size). Revisit if a sixth mutation is added.')$(where "$head" "$ex" 'that is intentional for this plan (less indirection beats DRY at this size). Revisit if a sixth mutation is added.')" "148 149 "
check "\"- **Type-safe error union per action.**\", example lines at base and head" "$(where "$base" "$ex" '- **Type-safe error union per action.**')$(where "$head" "$ex" '- **Type-safe error union per action.**')" "147 148 "

if [ "${SKIP_GH:-0}" != 1 ]; then
  echo; echo "== 8. the template block against the block the issue gives =="
  issue=$(gh api "repos/$repo/issues/2" --jq .body | tr -d '\r')
  for l in '## Knowledge survival' 'Durable claims this plan introduces that should outlive the plan file:' '- **<short claim>**: target = `<doc path or code location>`. Status: not yet migrated / migrated in commit <hash>.'; do
    check "issue body lines equal to [$l]" "$(printf '%s\n' "$issue" | grep -c -x -F -e "$l")" "1"
    check "plan-template.md lines at head equal to it" "$(git show "$head:$tmpl" | grep -c -x -F -e "$l")" "1"
  done
  check "the line the template adds beyond the issue's block, plan-template.md lines at head" "$(whole "$head" "$tmpl" '- **<follow-up idea>**: target = follow-up issue. Status: not yet migrated / migrated in issue #<n>.')" "144 "
  check "issue body lines equal to that line" "$(printf '%s\n' "$issue" | grep -c -x -F -e '- **<follow-up idea>**: target = follow-up issue. Status: not yet migrated / migrated in issue #<n>.')" "0"
  nothing='I reviewed the plan for durable knowledge and found nothing not already captured by the diff or by code-level comments.'
  check "the nothing-to-migrate sentence appears in the issue body" "$(printf '%s\n' "$issue" | grep -c -F -e "$nothing")" "1"
  check "the issue's proposal opening, \"Durable knowledge has been migrated:\", appears in the issue body" "$(printf '%s\n' "$issue" | grep -c -F -e 'Durable knowledge has been migrated:')" "1"
fi

echo; echo "== 9. what else in the repository names the skill or its deletion wording =="
git grep -n -e 'how-to-plan' "$head" -- ":!$folder" | cut -d: -f2-3
check "files outside the skill folder that name it" "$(git grep -l -e 'how-to-plan' "$head" -- ":!$folder" | cut -d: -f2 | tr '\n' ' ')" "README.md SECURITY.md "
check "TypeScript or JSON files that name the skill" "$(git grep -l -e 'how-to-plan' "$head" -- '*.ts' '*.json' '*.jsonc' | wc -l | tr -d ' ')" "0"
check "files outside the skill folder that hold \"docs audit\" or \"Knowledge survival\"" "$(git grep -l -i -e 'docs audit' -e 'Knowledge survival' "$head" -- ":!$folder" | wc -l | tr -d ' ')" "0"
check "workflow files, and the command the one job runs" "$(git ls-tree --name-only "$head" .github/workflows/ | tr '\n' ' ')$(git show "$head:.github/workflows/ci.yml" | grep -c -x '        run: bun run gate')" ".github/workflows/ci.yml 1"

if [ "${SKIP_GH:-0}" != 1 ]; then
  echo; echo "== 10. GitHub's own Markdown renderer, base and head =="
  count() { grep -o "$1" | wc -l | tr -d ' '; }
  render() { git show "$1:$2" | awk 'NR==1 && $0=="---" {fm=1; next} fm && $0=="---" {fm=0; next} !fm' | jq -Rs '{text: ., mode: "markdown"}' | gh api markdown --input -; }
  # Prints: ordered lists, unordered lists, list items, level-3 headings, code blocks, paragraphs.
  counts() { printf '%s %s %s %s %s %s' "$(printf '%s' "$1" | count '<ol')" "$(printf '%s' "$1" | count '<ul')" "$(printf '%s' "$1" | count '<li')" "$(printf '%s' "$1" | count '<h3')" "$(printf '%s' "$1" | count '<pre')" "$(printf '%s' "$1" | count '<p[ >]')"; }
  delta() { read -r a1 a2 a3 a4 a5 a6 <<<"$1"; read -r b1 b2 b3 b4 b5 b6 <<<"$2"; echo "$((b1-a1)) $((b2-a2)) $((b3-a3)) $((b4-a4)) $((b5-a5)) $((b6-a6))"; }
  skill_html=""
  for f in "$skill" "$tmpl" "$ex"; do
    b=$(render "$base" "$f"); h=$(render "$head" "$f")
    [ "$f" = "$skill" ] && skill_html=$h
    echo "$f"
    echo "      ordered lists, unordered lists, list items, level-3 headings, code blocks, paragraphs"
    echo "      base: $(counts "$b")"
    echo "      head: $(counts "$h")"
    case "$f" in
      "$skill") check "SKILL.md added: 1 ordered list, 3 nested lists, 17 items (4 steps, 11 sub-bullets, 1 situational bullet, 1 handshake condition), 1 heading, 0 code blocks, 7 paragraphs" "$(delta "$(counts "$b")" "$(counts "$h")")" "1 3 17 1 0 7" ;;
      "$tmpl") check "plan-template.md added: 1 heading, 1 code block, 2 paragraphs, no list (the block's bullets are inside the code block)" "$(delta "$(counts "$b")" "$(counts "$h")")" "0 0 0 1 1 2" ;;
      "$ex") check "example-plan.md added: 1 list item outside the fenced plan, nothing else (the section is inside the code block)" "$(delta "$(counts "$b")" "$(counts "$h")")" "0 0 1 0 0 0" ;;
    esac
  done
  # The new section as rendered: from its heading to the next level-3 heading.
  sect=$(printf '%s' "$skill_html" | tr '\n' ' ' | grep -o '<h3[^>]*>Pre-destruction docs audit</h3>.*' | sed 's#<h3[^>]*>Two-key handshake.*##')
  check "rendered section: ordered lists, nested lists, list items" "$(printf '%s' "$sect" | count '<ol') $(printf '%s' "$sect" | count '<ul') $(printf '%s' "$sect" | count '<li')" "1 3 15"
  check "rendered section: an ordered list restarted by a continuation paragraph would show a start attribute; lists with one" "$(printf '%s' "$sect" | count '<ol start')" "0"
  top=$(printf '%s' "$sect" | perl -pe 's#<ul>.*?</ul>##g')
  check "rendered section: items directly under the ordered list" "$(printf '%s' "$top" | count '<li')" "4"
  echo "-- each top-level item: its bold lead, and whether a continuation paragraph sits inside it --"
  printf '%s' "$top" | perl -ne 'while (m#<li>(.*?)</li>#g) { $i = $1; ($lead) = $i =~ m#<strong>(.*?)</strong>#; $n = () = $i =~ m#<p[ >]#g; print "        item: $lead  paragraphs inside: $n\n"; }'
  check "paragraphs inside items 1 to 4 (lead, plus one continuation in items 1 and 3)" "$(printf '%s' "$top" | perl -ne 'while (m#<li>(.*?)</li>#g) { $i = $1; $n = () = $i =~ m#<p[ >]#g; print "$n "; }')" "2 1 2 1 "
  check "rendered section: nothing but the wrapper follows the closing of the ordered list" "$(printf '%s' "$sect" | sed 's#.*</ol>##' | sed 's/<[^>]*>//g' | tr -d ' ')" ""
fi

echo; echo "== 11. sentences the pull request body quotes: the line each stands on at the head, and none at the base =="
quote() { check "$3 L$2: \"$1\"" "at base [$(where "$base" "$3" "$1")] at head [$(where "$head" "$3" "$1")]" "at base [] at head [$2 ]"; }
quote 'The audit is judgment exercised by reading the plan, not a pattern match, and it is never skipped silently.' 265 "$skill"
quote 'explains *why* a design decision was made, where the reasoning is not visible from the diff;' 268 "$skill"
quote 'names an invariant future contributors must preserve' 269 "$skill"
quote 'documents a non-obvious constraint' 270 "$skill"
quote 'records a follow-up idea that should outlive the current work.' 271 "$skill"
quote 'start from its lines, then re-read the rest of the plan for claims added since it was written.' 273 "$skill"
quote 'Each project has its own documentation surface; the rule is "find the right home," not "always write here."' 274 "$skill"
quote 'subsystem docs, for knowledge about one area;' 275 "$skill"
quote 'convention docs, for patterns that apply across areas;' 276 "$skill"
quote 'for repo-wide conventions;' 277 "$skill"
quote 'a docstring or comment at the code itself, for a tightly-scoped invariant.' 278 "$skill"
quote 'write a paragraph into the target doc, with a path back to the code it describes;' 280 "$skill"
quote 'add a code-level comment at the place the invariant must be honored' 281 "$skill"
quote 'open a follow-up issue for an idea that outlives the current scope.' 282 "$skill"
quote 'Migrations that edit the repository (a doc paragraph, a code comment) land in their own commit(s) **before** the deletion commit.' 284 "$skill"
quote 'A follow-up issue is not a repository edit and needs no commit; it counts as migrated once the issue is opened, before deletion, and its number is cited in the deletion proposal (`issue #N`).' 284 "$skill"
quote 'every durable claim is migrated (a repository edit in a prior commit; a follow-up idea in an opened issue, cited by number), or the audit explicitly found none.' 331 "$skill"
quote 'every durable claim is migrated (a repository edit in a prior commit; a follow-up idea in an opened issue, cited by number), or the audit explicitly found none.' 113 "$tmpl"
quote 'The pre-destruction docs audit above is complete: every durable claim is migrated, or the audit found none.' 300 "$skill"
quote "typed error union per action → issue #N']" 301 "$skill"
quote '- **<follow-up idea>**: target = follow-up issue. Status: not yet migrated / migrated in issue #<n>.' 144 "$tmpl"
quote 'Durable knowledge migrated, or none found (pre-destruction docs audit).' 339 "$skill"
quote 'Migrated text never points back at the plan file; that path is about to stop existing.' 284 "$skill"
quote 'The proposal sentence (handshake step 2 below) lists each claim and where it went.' 285 "$skill"
quote '"Nothing worth keeping" is a legitimate audit result; an unstated audit is not.' 285 "$skill"
quote 'When the audit found nothing to migrate, the agent says that instead of dropping the sentence:' 301 "$skill"
quote '(recommended for any plan that makes a non-obvious decision)' 137 "$skill"
quote 'the pre-destruction docs audit in Step 7 confirms each line before deletion.' 137 "$skill"
quote 'when work is verifiably done and the pre-destruction docs audit has moved its durable knowledge out of the plan.' 20 "$skill"
quote 'Once the code is correct and the docs audit has moved the durable knowledge out, the plan has nothing left to contribute.' 315 "$skill"
quote 'the pre-destruction docs audit is the step that checks this.' 319 "$skill"
quote 'Fill this in while authoring the plan, so the migration targets are scoped from the start.' 136 "$tmpl"
quote 'Omit the section only when the plan introduces none; the audit still runs at deletion time either way.' 148 "$tmpl"
quote 'Its header comment carries the two code-level claims from Knowledge survival.' 125 "$ex"
quote '(two header-comment claims land in Commit 4; the follow-up needs an opened issue), then re-read the plan for durable claims added since.' 132 "$ex"
quote 'so the deletion commit confirms statuses instead of discovering what the plan knew.' 173 "$ex"
echo "-- text the observations in the body point at; these lines are unchanged by the commit --"
check "\"Likely follow-up: \`features/resources/actions/result-types.md\`.\", example lines at base and head" "$(where "$base" "$ex" 'Likely follow-up: `features/resources/actions/result-types.md`.')$(where "$head" "$ex" 'Likely follow-up: `features/resources/actions/result-types.md`.')" "147 148 "
check "\"Final commit is \\\"Delete this plan\\\" and the verification checklist includes plan-file deletion.\", SKILL.md lines at base and head" "$(where "$base" "$skill" '- Final commit is "Delete this plan" and the verification checklist includes plan-file deletion.')$(where "$head" "$skill" '- Final commit is "Delete this plan" and the verification checklist includes plan-file deletion.')" "343 370 "
check "\"Add a Self-destruct step as the literal last item of the Commits section and the Verification checklist:\", SKILL.md lines at base and head" "$(where "$base" "$skill" 'Add a Self-destruct step as the literal last item of the Commits section and the Verification checklist:')$(where "$head" "$skill" 'Add a Self-destruct step as the literal last item of the Commits section and the Verification checklist:')" "299 325 "
check "\"**Dangling-handshake fallback.**\", SKILL.md lines at base and head" "$(where "$base" "$skill" '**Dangling-handshake fallback.**')$(where "$head" "$skill" '**Dangling-handshake fallback.**')" "283 309 "
check "\"A reference plan using placeholder names.\", example lines at base and head" "$(where "$base" "$ex" 'A reference plan using placeholder names.')$(where "$head" "$ex" 'A reference plan using placeholder names.')" "3 3 "
check "\"Generic placeholder names; abstract patterns; no codebase-specific helpers.\", SKILL.md lines at base and head" "$(where "$base" "$skill" 'Generic placeholder names; abstract patterns; no codebase-specific helpers.')$(where "$head" "$skill" 'Generic placeholder names; abstract patterns; no codebase-specific helpers.')" "72 72 "
check "acceptance-list lines that name the audit or durable knowledge, at head" "$(git show "$head:$skill" | sed -n '/^## Acceptance criteria for a plan$/,$p' | grep -c -i -e 'audit' -e 'durable')" "0"

echo; echo "== 12. the revision: reviewed against head =="
radded() { git diff -U0 "$reviewed" "$head" -- "$@" | grep '^+' | grep -v '^+++' | sed 's/^+//'; }
git diff --numstat "$reviewed" "$head"
check "files the revision changed" "$(git diff --name-only "$reviewed" "$head" | tr '\n' ' ')" "$skill $tmpl "
check "lines added, lines removed" "$(git diff --numstat "$reviewed" "$head" | awk '{a+=$1; d+=$2} END {print a", "d}')" "3, 3"
check "hunks: each replaces one line in place" "$(git diff -U0 "$reviewed" "$head" | grep '^@@' | sed 's/^\(@@ [^@]* @@\).*/\1/' | tr '\n' ' ')" "@@ -284 +284 @@ @@ -331 +331 @@ @@ -113 +113 @@ "
check "line count of SKILL.md and plan-template.md, reviewed and head" \
  "$(git show "$reviewed:$skill" | wc -l | tr -d ' ') $(git show "$head:$skill" | wc -l | tr -d ' ') $(git show "$reviewed:$tmpl" | wc -l | tr -d ' ') $(git show "$head:$tmpl" | wc -l | tr -d ' ')" "374 374 209 209"
check "example-plan.md, anti-patterns.md, and file-tree-annotations.md are the same blobs at reviewed and head" \
  "$(git rev-parse "$head:$ex" "$head:$folder/references/anti-patterns.md" "$head:$folder/references/file-tree-annotations.md" | tr '\n' ' ')" \
  "$(git rev-parse "$reviewed:$ex" "$reviewed:$folder/references/anti-patterns.md" "$reviewed:$folder/references/file-tree-annotations.md" | tr '\n' ' ')"
check "em dashes and en dashes on the revision's added lines" "$(radded | grep -c -e '—' -e '–')" "0"
echo "-- the three lines, reviewed then head --"
for spec in "$skill:284" "$skill:331" "$tmpl:113"; do
  f=${spec%%:*}; n=${spec##*:}
  echo "$f L$n"
  echo "    reviewed: $(line "$reviewed" "$f" "$n" | sed 's/^ *//')"
  echo "    head:     $(line "$head" "$f" "$n" | sed 's/^ *//')"
done
moved() { check "$2: \"$1\"" "at reviewed [$(where "$reviewed" "$2" "$1")] at head [$(where "$head" "$2" "$1")]" "at reviewed [$3] at head [$4]"; }
moved 'Migrations land in their own commit(s) **before** the deletion commit.' "$skill" "284 " ""
moved 'Migrations that edit the repository (a doc paragraph, a code comment) land in their own commit(s) **before** the deletion commit.' "$skill" "" "284 "
moved 'A follow-up issue is not a repository edit and needs no commit; it counts as migrated once the issue is opened, before deletion, and its number is cited in the deletion proposal (`issue #N`).' "$skill" "" "284 "
moved 'Migrated text never points back at the plan file; that path is about to stop existing.' "$skill" "284 " "284 "
moved 'every durable claim is migrated in a prior commit, or the audit explicitly found none.' "$skill" "331 " ""
moved 'every durable claim is migrated in a prior commit, or the audit explicitly found none.' "$tmpl" "113 " ""
moved 'every durable claim is migrated (a repository edit in a prior commit; a follow-up idea in an opened issue, cited by number), or the audit explicitly found none.' "$skill" "" "331 "
moved 'every durable claim is migrated (a repository edit in a prior commit; a follow-up idea in an opened issue, cited by number), or the audit explicitly found none.' "$tmpl" "" "113 "
check "the Commit N+1 line is the same text in SKILL.md (L331) and plan-template.md (L113) at head" "$(line "$head" "$skill" 331)" "$(line "$head" "$tmpl" 113)"
check "L284 at head is still an indented continuation paragraph of step 3 (three leading spaces, a blank line above, step 4 directly below)" \
  "$(line "$head" "$skill" 283 | wc -c | tr -d ' ') $(line "$head" "$skill" 284 | grep -c '^   [A-Z]') $(line "$head" "$skill" 285 | grep -c '^4\. \*\*Report the result in the deletion proposal\.\*\*')" "1 1 1"
echo "-- every line of the skill folder that ties a migration to a commit or to an issue, at head --"
sweep() { for f in "$skill" "$tmpl" "$ex"; do git show "$1:$f" | grep -n -i -E 'in a prior commit|own commit|needs no commit|migrated in (a |commit|issue)|opened issue|issue #|follow-up issue|land in Commit' | sed "s#^\([0-9]*\):#${f##*/} L\1: #"; done; }
sweep "$head" | cut -c1-230
check "those lines, by file and number, at head" "$(sweep "$head" | sed 's/^\([^ ]*\) L\([0-9]*\):.*/\1:\2/' | tr '\n' ' ')" \
  "SKILL.md:137 SKILL.md:282 SKILL.md:284 SKILL.md:301 SKILL.md:331 plan-template.md:113 plan-template.md:143 plan-template.md:144 example-plan.md:132 example-plan.md:157 "
check "the same lines, by file and number, at reviewed (the revision moved none)" "$(sweep "$reviewed" | sed 's/^\([^ ]*\) L\([0-9]*\):.*/\1:\2/' | tr '\n' ' ')" \
  "SKILL.md:137 SKILL.md:282 SKILL.md:284 SKILL.md:301 SKILL.md:331 plan-template.md:113 plan-template.md:143 plan-template.md:144 example-plan.md:132 example-plan.md:157 "
check "of them, lines that require a commit and name no issue route: at reviewed, then at head" \
  "$(sweep "$reviewed" | grep -i -E 'in a prior commit|own commit' | grep -c -v -i 'issue') $(sweep "$head" | grep -i -E 'in a prior commit|own commit' | grep -c -v -i 'issue')" "3 0"
check "lines in the skill folder that hold \"migrated in a prior commit\": at reviewed, then at head" \
  "$(git grep -c -F 'migrated in a prior commit' "$reviewed" -- "$folder" | awk -F: '{n+=$NF} END {print n+0}') $(git grep -c -F 'migrated in a prior commit' "$head" -- "$folder" | awk -F: '{n+=$NF} END {print n+0}')" "2 0"
if [ "${SKIP_GH:-0}" != 1 ]; then
  echo "-- GitHub's Markdown renderer, reviewed against head --"
  for f in "$skill" "$tmpl"; do
    r=$(render "$reviewed" "$f"); h=$(render "$head" "$f")
    check "${f##*/}: ordered lists, unordered lists, list items, level-3 headings, code blocks, paragraphs are the same counts" "$(counts "$h")" "$(counts "$r")"
    if [ "$f" = "$skill" ]; then
      item3=$(printf '%s' "$h" | tr '\n' ' ' | grep -o '<h3[^>]*>Pre-destruction docs audit</h3>.*' | sed 's#<h3[^>]*>Two-key handshake.*##' | perl -pe 's#<ul>.*?</ul>##g' | perl -ne 'while (m#<li>(.*?)</li>#g) { print "$1\n"; }' | sed -n '3p')
      check "rendered step 3 holds the lead and one continuation paragraph" "$(printf '%s' "$item3" | grep -o '<p[ >]' | wc -l | tr -d ' ')" "2"
      echo "-- the continuation paragraph of step 3 as rendered, tags removed --"
      printf '%s\n' "$item3" | sed 's#.*<p[^>]*>##' | sed 's/<[^>]*>//g' | sed 's/^ *//' | fold -s -w 110 | sed 's/^/        /'
      check "it holds the three sentences of L284" "$(printf '%s' "$item3" | sed 's#.*<p[^>]*>##' | sed 's/<[^>]*>//g' | grep -c -F -e 'land in their own commit(s) before the deletion commit. A follow-up issue is not a repository edit and needs no commit; it counts as migrated once the issue is opened, before deletion, and its number is cited in the deletion proposal (issue #N). Migrated text never points back at the plan file; that path is about to stop existing.')" "1"
    fi
  done
fi

echo
if [ "$fail" = 0 ]; then echo "ALL CHECKS PASS"; else echo "SOME CHECKS FAILED"; fi
exit "$fail"
