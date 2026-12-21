#!/usr/bin/env bash
# Text, structure, merge, and rendering checks for the how-to-plan self-destruct change, third
# version, written for a head that has merged main.
#
# Usage, from a checkout of simiancraft/simiancraft-skills:
#   bash 00268-2026-12-20-how-to-plan-text-checks-v3.sh <base-commit> <earlier-head> <head-commit>
#
# <base> is main as merged into the head (the merge base), <earlier-head> is the head an earlier
# proof was captured at, and <head> is the commit under proof. All three are read with `git show`;
# nothing in the working tree is read or written. Part H asks GitHub's Markdown renderer
# (POST /markdown, through `gh api`) and part F reads issue 1's body. Every check prints PASS or
# FAIL; the script exits 1 when any check fails. Phrase checks show that a sentence is present on
# a line; they do not show how it reads.
set -uo pipefail

base=${1:?base commit}
earlier=${2:?earlier head}
head=${3:?head commit}
repo_slug=simiancraft/simiancraft-skills
dir=skills/how-to-plan
skill=$dir/SKILL.md
template=$dir/references/plan-template.md
example=$dir/references/example-plan.md
tmp=$(mktemp -d /tmp/how-to-plan-checks.XXXXXX)
pass=0
fail=0

check() { # check <description> <actual> <expected>
  if [ "$2" = "$3" ]; then
    pass=$((pass + 1))
    echo "PASS  $1: $2"
  else
    fail=$((fail + 1))
    echo "FAIL  $1: got [$2], expected [$3]"
  fi
}
at() { git show "$1:$2"; }                       # file at a commit
count() { grep -cF -- "$1" || true; }             # fixed-string line count on stdin
occurrences() { grep -oF -- "$1" | wc -l | tr -d ' '; }
line_of() { grep -nF -- "$1" | head -n 1 | cut -d: -f1; }
lines_of() { grep -nF -- "$1" | cut -d: -f1 | paste -sd, ; }
fenced_plan() { awk '/^````markdown$/ { inside = 1; next } /^````$/ { inside = 0 } inside'; }
no_front_matter() { awk 'NR == 1 && /^---$/ { skip = 1; next } skip && /^---$/ { skip = 0; next } !skip'; }
two() { # two <file> <phrase>: line counts at base, head
  echo "$(at "$base" "$1" | count "$2"), $(at "$head" "$1" | count "$2")"
}
where() { # where <file> <phrase>: the phrase's line numbers at head, printed for the reader
  echo "      $1, line(s) at head of [$2]: $(at "$head" "$1" | lines_of "$2")"
}

echo "base:         $(git rev-parse "$base")"
echo "earlier head: $(git rev-parse "$earlier")"
echo "head:         $(git rev-parse "$head")"
echo

echo "== A. Extent of the whole change (base to head)"
git diff --numstat "$base" "$head" -- .
check "files changed" "$(git diff --name-only "$base" "$head" | tr '\n' ' ')" "$skill $example $template "
check "files changed outside $dir" "$(git diff --name-only "$base" "$head" | grep -cv "^$dir/" || true)" "0"
check "lines added, lines removed" "$(git diff --numstat "$base" "$head" | awk '{ a += $1; d += $2 } END { print a ", " d }')" "28, 7"
git diff -U0 "$base" "$head" | grep '^-' | grep -v '^--- a/' > "$tmp/removed.txt"
check "removed lines, all in SKILL.md" "$(wc -l < "$tmp/removed.txt" | tr -d ' '), $(git diff --numstat "$base" "$head" -- $skill | cut -f2)" "7, 7"
check "removed lines that are not one of the seven rewritten ones" "$(grep -cvE '^-(   - Every commit in the plan has shipped\.$|   - The verification checklist passes in full\.$|2\. The agent states the proposal explicitly, audit result included: |If the developer says "this is totally done"|If the developer says "delete it"|\*\*Dangling-handshake fallback\.\*\*|- Final commit is "Delete this plan")' "$tmp/removed.txt" || true)" "0"
echo

echo "== B. The merge of main, and what moved since the earlier head"
check "the head's parents" "$(git rev-parse "$head^1" "$head^2" | cut -c1-12 | paste -sd' ')" "$(git rev-parse "$head^1" | cut -c1-12) $(git rev-parse "$base" | cut -c1-12)"
check "base is an ancestor of head" "$(git merge-base --is-ancestor "$base" "$head" && echo yes || echo no)" "yes"
check "merge base of base and head is base" "$(git merge-base "$base" "$head")" "$(git rev-parse "$base")"
first=$(git rev-parse "$head^1")
echo "      first parent: $first ($(git log -1 --format=%s "$first"))"
check "files that differ between the first parent and head" "$(git diff --name-only "$first" "$head" | wc -l | tr -d ' ')" "25"
check "of those, files under $dir (the last merge brought none)" "$(git diff --name-only "$first" "$head" -- $dir | wc -l | tr -d ' ')" "0"
for f in $skill $template $example; do
  check "same blob at the first parent and at head, $f" "$(git rev-parse "$first:$f")" "$(git rev-parse "$head:$f")"
done
echo "      $dir, earlier head to head (main's own edits to these files plus the branch's later commit):"
git diff --numstat "$earlier" "$head" -- $dir | sed 's/^/        /'
echo "      the branch's own commit after the first merge of main, $(git rev-parse --short "$first"):"
git show --numstat --format='        %H %s' "$first" | sed '/^$/d; s/^\([0-9]\)/        \1/'
check "that commit: files, lines added, lines removed" "$(git show --numstat --format= "$first" | awk 'NF { n++; a += $1; d += $2 } END { print n ", " a ", " d }')" "1, 2, 2"
for f in $skill $template $example; do
  check "reminder line identical at the earlier head and at head, $f" "$(at "$earlier" "$f" | grep -F 'Reminder to the agent reading this plan' | sha256sum | cut -c1-16)" "$(at "$head" "$f" | grep -F 'Reminder to the agent reading this plan' | sha256sum | cut -c1-16)"
done
check "conflict markers under $dir at head" "$(git grep -cE '^(<<<<<<<|=======|>>>>>>>)( |$)' "$head" -- $dir | wc -l | tr -d ' ')" "0"
echo

echo "== C. Added lines: punctuation"
git diff -U0 "$base" "$head" | grep '^+' | grep -v '^+++ b/' > "$tmp/added.txt"
check "added lines read for punctuation" "$(wc -l < "$tmp/added.txt" | tr -d ' ')" "28"
check "added lines carrying an em dash (U+2014)" "$(grep -c $'\xe2\x80\x94' "$tmp/added.txt" || true)" "0"
echo

echo "== D. Step 1 of the two-key handshake, and the steps around it"
s1_lead='1. The agent proposes deletion **only when all of the following are true**:'
c1_old='   - Every commit in the plan has shipped.'
c2_old='   - The verification checklist passes in full.'
c1_new='   - Every commit in the plan has shipped, except the final "Delete this plan" commit, which follows the developer'"'"'s confirmation (step 4).'
c2_new='   - The verification checklist passes in full, except its "Plan file deleted" item, which that commit satisfies.'
c3='   - The project'"'"'s full validation command (and any domain-specific gates) is green.'
c4='   - The pre-destruction docs audit above is complete: every durable claim is migrated, or the audit found none.'
step2_lead='2. The agent states the proposal explicitly, audit result included: '
at "$head" $skill > "$tmp/skill-head.md"
at "$base" $skill > "$tmp/skill-base.md"
check "step 1 lead line, lines at base, head" "$(two $skill "$s1_lead")" "1, 1"
check "condition 1, earlier wording (whole line), at base, head" "$(grep -cxF -- "$c1_old" "$tmp/skill-base.md" || true), $(grep -cxF -- "$c1_old" "$tmp/skill-head.md" || true)" "1, 0"
check "condition 2, earlier wording (whole line), at base, head" "$(grep -cxF -- "$c2_old" "$tmp/skill-base.md" || true), $(grep -cxF -- "$c2_old" "$tmp/skill-head.md" || true)" "1, 0"
check "condition 1, new wording (whole line), at base, head" "$(grep -cxF -- "$c1_new" "$tmp/skill-base.md" || true), $(grep -cxF -- "$c1_new" "$tmp/skill-head.md" || true)" "0, 1"
check "condition 2, new wording (whole line), at base, head" "$(grep -cxF -- "$c2_new" "$tmp/skill-base.md" || true), $(grep -cxF -- "$c2_new" "$tmp/skill-head.md" || true)" "0, 1"
check "condition 3, validation green (whole line), at base, head" "$(grep -cxF -- "$c3" "$tmp/skill-base.md" || true), $(grep -cxF -- "$c3" "$tmp/skill-head.md" || true)" "1, 1"
check "condition 4, docs audit complete (whole line), at base, head" "$(grep -cxF -- "$c4" "$tmp/skill-base.md" || true), $(grep -cxF -- "$c4" "$tmp/skill-head.md" || true)" "1, 1"
s1=$(line_of "$s1_lead" < "$tmp/skill-head.md")
s2=$(line_of "$step2_lead" < "$tmp/skill-head.md")
check "conditions listed under step 1 at head" "$(sed -n "$((s1 + 1)),$((s2 - 1))p" "$tmp/skill-head.md" | grep -c '^   - ' || true)" "4"
check "the four lines under step 1 at head are conditions 1, 2, 3, 4 in that order" "$(sed -n "$((s1 + 1)),$((s2 - 1))p" "$tmp/skill-head.md" | sha256sum | cut -c1-16)" "$(printf '%s\n%s\n%s\n%s\n' "$c1_new" "$c2_new" "$c3" "$c4" | sha256sum | cut -c1-16)"
check "a count word for the step 1 conditions (\"all three\", \"the three step 1\", \"all four\", \"the four step 1\") on any line of SKILL.md at head" "$(grep -ciE 'all (three|four) conditions|the (three|four) step 1' "$tmp/skill-head.md" || true)" "0"
sed -n "${s2}p" "$tmp/skill-head.md" > "$tmp/step2-head.txt"
grep -F -- "$step2_lead" "$tmp/skill-base.md" > "$tmp/step2-base.txt"
check "step 2 is one line at base and one at head" "$(wc -l < "$tmp/step2-base.txt" | tr -d ' '), $(wc -l < "$tmp/step2-head.txt" | tr -d ' ')" "1, 1"
check "step 2, \"All verification items pass\", occurrences at base, head" "$(occurrences 'All verification items pass' < "$tmp/step2-base.txt"), $(occurrences 'All verification items pass' < "$tmp/step2-head.txt")" "2, 0"
check "step 2, \"All pre-deletion verification items pass\", occurrences at base, head" "$(occurrences 'All pre-deletion verification items pass' < "$tmp/step2-base.txt"), $(occurrences 'All pre-deletion verification items pass' < "$tmp/step2-head.txt")" "0, 2"
check "step 2 at head with both \"pre-deletion \" removed equals step 2 at base" "$(sed 's/All pre-deletion verification items pass/All verification items pass/g' "$tmp/step2-head.txt" | sha256sum | cut -c1-16)" "$(sha256sum < "$tmp/step2-base.txt" | cut -c1-16)"
check "step 2, both proposals still end with the question, occurrences at head" "$(occurrences 'May I delete the plan file at `<exact path from front matter>`, or do you want to hold off?"*' < "$tmp/step2-head.txt")" "2"
check "\"All verification items pass\" on any line under $dir at head" "$(git grep -cF 'All verification items pass' "$head" -- $dir | wc -l | tr -d ' ')" "0"
steps34() { sed -n '/^3\. The developer confirms with an \*\*explicit confirmation phrase/,/^4\. \*\*Only on explicit/p' "$1"; }
check "steps 3 and 4 identical at base and at head" "$(steps34 "$tmp/skill-base.md" | sha256sum | cut -c1-16)" "$(steps34 "$tmp/skill-head.md" | sha256sum | cut -c1-16)"
check "steps 3 and 4 are two lines" "$(steps34 "$tmp/skill-head.md" | wc -l | tr -d ' ')" "2"
check "step 3 re-prompt sentence, lines at base, head" "$(two $skill 'the agent must re-prompt with the explicit question')" "1, 1"
check "step 4 says the deletion follows confirmation, lines at base, head" "$(two $skill '4. **Only on explicit developer confirmation** does the agent delete the file and commit the deletion.')" "1, 1"
check "the docs audit section is identical at base and at head" "$(sed -n '/^### Pre-destruction docs audit$/,/^### Two-key handshake (mandatory)$/p' "$tmp/skill-base.md" | sha256sum | cut -c1-16)" "$(sed -n '/^### Pre-destruction docs audit$/,/^### Two-key handshake (mandatory)$/p' "$tmp/skill-head.md" | sha256sum | cut -c1-16)"
echo

echo "== E. The proactivity rule and the paragraphs after it"
rule='**The agent MUST proactively propose deletion the moment every condition in step 1 becomes true, even if the developer has moved on to a different topic.**'
check "rule sentence, lines at base, head" "$(two $skill "$rule")" "0, 1"
h_start=$(line_of '### Two-key handshake (mandatory)' < "$tmp/skill-head.md")
h_end=$(line_of '### Why deletion, not archival' < "$tmp/skill-head.md")
r_line=$(line_of "$rule" < "$tmp/skill-head.md")
s4_line=$(line_of '4. **Only on explicit developer confirmation**' < "$tmp/skill-head.md")
next_line=$(line_of 'If the developer says "this is totally done"' < "$tmp/skill-head.md")
echo "      head lines: handshake heading $h_start, step 1 $s1, step 2 $s2, step 4 $s4_line, rule $r_line, next paragraph $next_line, next heading $h_end"
check "rule sits inside the Two-key handshake section" "$([ "$h_start" -lt "$r_line" ] && [ "$r_line" -lt "$h_end" ] && echo yes || echo no)" "yes"
check "rule is the paragraph directly after step 4" "$((r_line - s4_line)), $((next_line - r_line))" "2, 2"
check "headings between the handshake heading and the rule" "$(sed -n "$((h_start + 1)),${r_line}p" "$tmp/skill-head.md" | grep -c '^#' || true)" "0"
sed -n "${r_line}p" "$tmp/skill-head.md" > "$tmp/rule.txt"
while IFS= read -r phrase; do
  check "rule paragraph says: $phrase" "$(count "$phrase" < "$tmp/rule.txt")" "1"
done <<'PHRASES'
even if the developer has moved on to a different topic
Do not wait for the developer to bring it up.
The unshipped deletion commit and the unticked "Plan file deleted" box are what the proposal asks permission for; they are never a reason to delay it.
The proposal is the applicable step 2 proposal, audit result included, with the exact path filled in.
Saying "the plan can self-destruct" without actually proposing deletion is not enough.
State the path, ask the question, then either delete (on explicit confirmation, per steps 3 and 4)
or stand down and leave the file in place (on a refusal or a request to hold off)
an ambiguous reply still gets the step 3 re-prompt
The handshake guards against deleting too early; this rule guards against never deleting.
PHRASES
check "\"totally done\" paragraph: \"confirms the checklist passes before acting\", lines at base, head" "$(two $skill 'the agent still confirms the checklist passes before acting')" "1, 0"
check "\"totally done\" paragraph: \"confirms the step 1 conditions hold before acting\", lines at base, head" "$(two $skill 'the agent still confirms the step 1 conditions hold before acting')" "0, 1"
check "\"delete it\" paragraph: \"(every commit shipped, checklist passes, validation green, docs audit complete, path checks pass)\", lines at base, head" "$(two $skill '(every commit shipped, checklist passes, validation green, docs audit complete, path checks pass)')" "1, 0"
check "\"delete it\" paragraph: \"(the step 1 conditions, docs audit included, plus the step 4 path checks)\", lines at base, head" "$(two $skill '(the step 1 conditions, docs audit included, plus the step 4 path checks)')" "0, 1"
d_base=$(grep -F 'If the developer says "delete it"' "$tmp/skill-base.md")
d_head=$(grep -F 'If the developer says "delete it"' "$tmp/skill-head.md")
check "\"delete it\" paragraph: everything outside that parenthesis is unchanged from base" "$(printf '%s\n' "$d_head" | sed 's/(the step 1 conditions, docs audit included, plus the step 4 path checks)/()/' | sha256sum | cut -c1-16)" "$(printf '%s\n' "$d_base" | sed 's/(every commit shipped, checklist passes, validation green, docs audit complete, path checks pass)/()/' | sha256sum | cut -c1-16)"
check "\"delete it\" paragraph still reports the audit result and refuses on a failed check, lines at base, head" "$(two $skill 'and the agent reports the audit result alongside the deletion; if any check fails, the agent surfaces what'"'"'s not green and does not delete.')" "1, 1"
keep='the agent **leaves the plan file in place and does not delete unilaterally**'
check "fallback still leaves the file in place, lines at base, head" "$(two $skill "$keep")" "1, 1"
check "fallback \"may note\" sentence, lines at base, head" "$(two $skill 'The agent may note in its session output')" "1, 0"
check "fallback \"still states the proposal\" sentence, lines at base, head" "$(two $skill 'The agent still states the proposal in its session output, so the developer finds it on return.')" "0, 1"
f_line=$(line_of '**Dangling-handshake fallback.**' < "$tmp/skill-head.md")
check "both fallback sentences are on the fallback line" "$(sed -n "${f_line}p" "$tmp/skill-head.md" | grep -cF -- "$keep"), $(sed -n "${f_line}p" "$tmp/skill-head.md" | count 'The agent still states the proposal in its session output')" "1, 1"
echo

echo "== F. The reminder line"
gh issue view 1 -R "$repo_slug" --json body --jq .body | tr -d '\r' | grep -F 'Reminder to the agent reading this plan' | sed 's/^> //' > "$tmp/issue-line.txt"
check "reminder lines quoted in issue 1" "$(wc -l < "$tmp/issue-line.txt" | tr -d ' ')" "1"
issue_hash=$(sha256sum < "$tmp/issue-line.txt" | cut -d' ' -f1)
echo "      issue line: $(cat "$tmp/issue-line.txt")"
at "$head" $skill | grep -F 'Reminder to the agent reading this plan' > "$tmp/reminder.txt"
head_hash=$(sha256sum < "$tmp/reminder.txt" | cut -d' ' -f1)
echo "      head line (SKILL.md): $(cat "$tmp/reminder.txt")"
echo "      head line sha256: $head_hash"
for f in $skill $template $example; do
  check "reminder lines at base, head, $f" "$(two "$f" 'Reminder to the agent reading this plan')" "0, 1"
  check "reminder line at head is the same in all three files, $f" "$(at "$head" "$f" | grep -F 'Reminder to the agent reading this plan' | sha256sum | cut -d' ' -f1)" "$head_hash"
done
check "reminder line at head equals the issue's line (a stated departure: it does not)" "$([ "$head_hash" = "$issue_hash" ] && echo yes || echo no)" "no"
check "reminder line at head is bold from first to last character" "$(grep -cE '^\*\*[^*]+\*\*$' "$tmp/reminder.txt")" "1"
while IFS= read -r phrase; do
  check "reminder says: $phrase" "$(count "$phrase" < "$tmp/reminder.txt")" "1"
done <<'PHRASES'
🔔 Reminder to the agent reading this plan:
the moment every commit except the final "Delete this plan" commit has shipped
and every verification item except "Plan file deleted" passes,
propose deletion of THIS file proactively, even if the conversation has moved on.
Those two items are done only after an explicit yes; they are never a reason to wait.
Do not wait to be asked.
State the exact path, ask, and act on the answer.
PHRASES
check "the issue's trigger, \"when every verification item passes\", on any line under $dir at head" "$(git grep -cF 'when every verification item passes' "$head" -- $dir | wc -l | tr -d ' ')" "0"
for f in $template $example; do
  at "$base" "$f" | fenced_plan > "$tmp/plan-base.md"
  at "$head" "$f" | fenced_plan > "$tmp/plan-head.md"
  check "fenced plan, last line is the reminder, $f" "$(tail -n 1 "$tmp/plan-head.md" | sha256sum | cut -d' ' -f1)" "$head_hash"
  check "fenced plan, the three lines above the reminder (shown with | between), $f" "$(tail -n 4 "$tmp/plan-head.md" | head -n 3 | paste -sd'|')" "|---|"
  check "fenced plan at head minus its last four lines equals the fenced plan at base, $f" "$(head -n -4 "$tmp/plan-head.md" | sha256sum | cut -c1-16)" "$(sha256sum < "$tmp/plan-base.md" | cut -c1-16)"
  check "four-backtick fence lines at base and at head, $f" "$(at "$base" "$f" | grep -c '^````' || true), $(at "$head" "$f" | grep -c '^````' || true)" "2, 2"
done
check "sentence under the template fence, lines at base, head" "$(two $template 'The reminder is required and stays the literal last line of the plan; optional sections go above it.')" "0, 1"
t_fence=$(at "$head" $template | grep -n '^````$' | cut -d: -f1)
t_sentence=$(at "$head" $template | line_of 'The reminder is required and stays the literal last line')
t_optional=$(at "$head" $template | line_of '## Optional sections (include when relevant)')
check "that sentence sits between the fence close and the Optional sections heading" "$([ "$t_fence" -lt "$t_sentence" ] && [ "$t_sentence" -lt "$t_optional" ] && echo yes || echo no)" "yes"
check "example bullet, lines at base, head" "$(two $example '- **Self-destruct reminder as the last line:** the plan itself tells a cold reader to propose deletion once everything except the deletion commit and its checkbox is done.')" "0, 1"
check "example bullet sits under \"What this example demonstrates\"" "$(at "$head" $example | sed -n '/^## What this example demonstrates/,/^## Where plans live/p' | count '- **Self-destruct reminder as the last line:**')" "1"
a_start=$(line_of '### Inspector Gadget Rule artifacts to include in every plan' < "$tmp/skill-head.md")
a_end=$(line_of '### Exception: never-completing processes' < "$tmp/skill-head.md")
m_line=$(line_of 'Reminder to the agent reading this plan' < "$tmp/skill-head.md")
check "SKILL.md reminder sits in the artifacts section" "$([ "$a_start" -lt "$m_line" ] && [ "$m_line" -lt "$a_end" ] && echo yes || echo no)" "yes"
check "SKILL.md snippet: fence open, rule, blank, reminder, fence close (lines $((m_line - 3)) to $((m_line + 1)), shown with | between)" "$(sed -n "$((m_line - 3)),$((m_line - 1))p;$((m_line + 1))p" "$tmp/skill-head.md" | paste -sd'|')" '```markdown|---||```'
check "SKILL.md lead-in says literal last line, below References and optional sections, lines at base, head" "$(two $skill 'as the literal last line of the plan (below References and any optional sections)')" "0, 1"
check "SKILL.md lead-in names the two items that stay open, lines at base, head" "$(two $skill 'The reminder names the deletion commit and its checkbox as the two items that stay open until the answer, so a literal reader does not wait on them:')" "0, 1"
c_start=$(line_of '## Acceptance criteria for a plan' < "$tmp/skill-head.md")
check "acceptance bullet at head" "$(sed -n "${c_start},\$p" "$tmp/skill-head.md" | count '- Final commit is "Delete this plan," the verification checklist includes plan-file deletion, and the file'"'"'s last line is the self-destruct reminder.')" "1"
check "acceptance bullets at base and at head" "$(sed -n '/^## Acceptance criteria for a plan/,$p' "$tmp/skill-base.md" | grep -c '^- ' || true), $(sed -n '/^## Acceptance criteria for a plan/,$p' "$tmp/skill-head.md" | grep -c '^- ' || true)" "11, 11"
echo

echo "== G. The names the new wording uses exist in the plans it governs"
echo "      Step 1 and the reminder except a commit called \"Delete this plan\" and a checklist item"
echo "      called \"Plan file deleted\". Each plan the skill ships must carry exactly those, last."
echo "      The reminder's trigger is the commits and the checklist; step 1 also requires green"
echo "      validation and the docs audit, so each plan's checklist must carry an item for both."
plan_names() { # plan_names <label> <plan-file>
  local commits last_commit boxes last_box checklist
  commits=$(grep -c '^### Commit[^:]*: Delete this plan$' "$2" || true)
  last_commit=$(grep '^### Commit' "$2" | tail -n 1)
  boxes=$(grep -c '^- \[ \] Plan file deleted' "$2" || true)
  checklist=$(sed -n '/^## Verification checklist$/,/^## /p' "$2" | grep '^- \[')
  last_box=$(printf '%s\n' "$checklist" | tail -n 1)
  check "$1: commit headings ending \": Delete this plan\"" "$commits" "1"
  check "$1: the last commit heading is that one" "$(printf '%s\n' "$last_commit" | grep -c ': Delete this plan$' || true)" "1"
  check "$1: checklist items starting \"Plan file deleted\"" "$boxes" "1"
  check "$1: the last item of the Verification checklist is that one" "$(printf '%s\n' "$last_box" | grep -c '^- \[ \] Plan file deleted' || true)" "1"
  check "$1: checklist items about validation passing on every commit" "$(printf '%s\n' "$checklist" | grep -ciE '^- \[ \] Project (full )?validation( command)? passes on every commit\.$' || true)" "1"
  check "$1: checklist items about the docs audit" "$(printf '%s\n' "$checklist" | grep -cF -- '- [ ] Durable knowledge migrated, or none found (pre-destruction docs audit).' || true)" "1"
  echo "        last commit heading: $last_commit"
  echo "        last checklist item: $last_box"
}
at "$head" $template | fenced_plan > "$tmp/plan-template.md"
at "$head" $example | fenced_plan > "$tmp/plan-example.md"
plan_names "template plan" "$tmp/plan-template.md"
plan_names "worked example plan" "$tmp/plan-example.md"
sed -n "${a_start},${a_end}p" "$tmp/skill-head.md" > "$tmp/artifacts.md"
check "SKILL.md artifacts section: commit heading snippet \"### Commit N+1: Delete this plan\"" "$(grep -cx '### Commit N+1: Delete this plan' "$tmp/artifacts.md" || true)" "1"
check "SKILL.md artifacts section: checklist snippet starting \"- [ ] Plan file deleted\"" "$(grep -c '^- \[ \] Plan file deleted' "$tmp/artifacts.md" || true)" "1"
check "SKILL.md artifacts section: checklist snippet for the docs audit" "$(grep -cF -- '- [ ] Durable knowledge migrated, or none found (pre-destruction docs audit).' "$tmp/artifacts.md" || true)" "1"
echo

echo "== H. GitHub's renderer (POST /markdown, mode gfm)"
render() { gh api markdown -f mode=gfm -F "text=@$1"; }
tags() { # tags <html-file>: counts of block elements
  for t in h1 h2 h3 hr pre table ol ul li p strong; do
    printf '%s=%s ' "$t" "$(grep -o "<$t[ >/]" "$1" | wc -l | tr -d ' ')"
  done
}
for f in $template $example; do
  at "$base" "$f" | fenced_plan > "$tmp/plan-base.md"
  at "$head" "$f" | fenced_plan > "$tmp/plan-head.md"
  render "$tmp/plan-base.md" > "$tmp/plan-base.html"
  render "$tmp/plan-head.md" > "$tmp/plan-head.html"
  echo "      plan fenced in $f, rendered on its own:"
  echo "        base: $(tags "$tmp/plan-base.html")"
  echo "        head: $(tags "$tmp/plan-head.html")"
  check "rendered plan, horizontal rules at head minus at base, $f" "$(($(grep -o '<hr' "$tmp/plan-head.html" | wc -l) - $(grep -o '<hr' "$tmp/plan-base.html" | wc -l)))" "1"
  for t in h1 h2 h3; do
    check "rendered plan, $t count unchanged (no setext heading made by the new ---), $f" "$(grep -o "<$t[ >]" "$tmp/plan-base.html" | wc -l | tr -d ' ')" "$(grep -o "<$t[ >]" "$tmp/plan-head.html" | wc -l | tr -d ' ')"
  done
  echo "        last two rendered lines at head:"
  grep -v '^$' "$tmp/plan-head.html" | tail -n 2 | sed 's/^/          /'
  check "rendered plan ends with a rule, then one bold paragraph holding the reminder, $f" "$(grep -v '^$' "$tmp/plan-head.html" | tail -n 2 | tr -d '\n' | grep -cE '^<hr ?/?><p( dir="auto")?><strong>🔔 Reminder to the agent reading this plan: the moment every commit except .* State the exact path, ask, and act on the answer\.</strong></p>$')" "1"
done
for f in $skill $template $example; do
  for c in base head; do
    at "${!c}" "$f" | no_front_matter > "$tmp/doc-$c.md"
    render "$tmp/doc-$c.md" > "$tmp/doc-$c.html"
  done
  echo "      $f, whole file rendered:"
  echo "        base: $(tags "$tmp/doc-base.html")"
  echo "        head: $(tags "$tmp/doc-head.html")"
  if [ "$f" = "$skill" ]; then cp "$tmp/doc-base.html" "$tmp/skill-base.html"; cp "$tmp/doc-head.html" "$tmp/skill-head.html"; fi
  if [ "$f" = "$template" ]; then
    check "template rendered: only paragraphs change, by one (the sentence under the fence)" "$(tags "$tmp/doc-head.html" | sed -E 's/ p=[0-9]+//') $(($(grep -o '<p[ >]' "$tmp/doc-head.html" | wc -l) - $(grep -o '<p[ >]' "$tmp/doc-base.html" | wc -l)))" "$(tags "$tmp/doc-base.html" | sed -E 's/ p=[0-9]+//') 1"
  fi
  if [ "$f" = "$example" ]; then
    check "example rendered: only list items and bold spans change, by one each (the new bullet)" "$(tags "$tmp/doc-head.html" | sed -E 's/ (li|strong)=[0-9]+//g') $(($(grep -o '<li[ >]' "$tmp/doc-head.html" | wc -l) - $(grep -o '<li[ >]' "$tmp/doc-base.html" | wc -l))) $(($(grep -o '<strong[ >]' "$tmp/doc-head.html" | wc -l) - $(grep -o '<strong[ >]' "$tmp/doc-base.html" | wc -l)))" "$(tags "$tmp/doc-base.html" | sed -E 's/ (li|strong)=[0-9]+//g') 1 1"
  fi
done
check "SKILL.md rendered: headings, tables, rules, and lists unchanged from base" "$(tags "$tmp/skill-base.html" | tr ' ' '\n' | grep -E '^(h1|h2|h3|table|hr|ol|ul|li)=' | paste -sd' ')" "$(tags "$tmp/skill-head.html" | tr ' ' '\n' | grep -E '^(h1|h2|h3|table|hr|ol|ul|li)=' | paste -sd' ')"
check "SKILL.md rendered: code blocks at head minus at base" "$(($(grep -o '<pre' "$tmp/skill-head.html" | wc -l) - $(grep -o '<pre' "$tmp/skill-base.html" | wc -l)))" "1"
check "SKILL.md rendered: paragraphs at head minus at base (the rule, and the snippet's lead-in)" "$(($(grep -o '<p[ >]' "$tmp/skill-head.html" | wc -l) - $(grep -o '<p[ >]' "$tmp/skill-base.html" | wc -l)))" "2"
check "SKILL.md rendered: the rule's first sentence is bold" "$(grep -c '<strong>The agent MUST proactively propose deletion the moment every condition in step 1 becomes true, even if the developer has moved on to a different topic.</strong>' "$tmp/skill-head.html")" "1"
# Step 1 as rendered: one list item holding a nested list of four items, each a single line of text.
tr -d '\n' < "$tmp/skill-head.html" | grep -o '<li>The agent proposes deletion <strong>only when all of the following are true</strong>:<ul[^>]*>.*</ul></li><li>The agent states the proposal explicitly' | sed -E 's/<li>The agent states the proposal explicitly$//' > "$tmp/step1.html"
check "SKILL.md rendered: step 1 is one item holding a nested list" "$(wc -l < "$tmp/step1.html" | tr -d ' ')" "1"
check "SKILL.md rendered: items in step 1's nested list, and paragraphs inside it (0 means a tight list)" "$(($(grep -o '<li>' "$tmp/step1.html" | wc -l) - 1)), $(grep -o '<p[ >]' "$tmp/step1.html" | wc -l | tr -d ' ')" "4, 0"
echo "        step 1 as rendered at head:"
sed -E 's#</li>#</li>\n#g' "$tmp/step1.html" | sed 's/^/          /'
echo

echo "== I. Where the sentences are at head (line numbers, for the links in the pull request)"
where $skill "$s1_lead"
where $skill 'except the final "Delete this plan" commit, which follows'
where $skill 'except its "Plan file deleted" item'
where $skill "$c4"
where $skill "$step2_lead"
where $skill '3. The developer confirms with an **explicit confirmation phrase:**'
where $skill '4. **Only on explicit developer confirmation**'
where $skill "$rule"
where $skill 'the agent still confirms the step 1 conditions hold before acting'
where $skill '(the step 1 conditions, docs audit included, plus the step 4 path checks)'
where $skill '**Dangling-handshake fallback.**'
where $skill 'The reminder names the deletion commit and its checkbox'
where $skill 'Reminder to the agent reading this plan'
where $skill '- Final commit is "Delete this plan,"'
where $skill '### Required sections, in order'
where $skill '8. **References:**'
where $template 'Reminder to the agent reading this plan'
where $template 'The reminder is required and stays the literal last line'
where $template '- [ ] Plan file deleted'
where $template '- [ ] Durable knowledge migrated'
where $example 'Reminder to the agent reading this plan'
where $example '- **Self-destruct reminder as the last line:**'
echo "      $template at base, line(s) of [## References] and of the fence close: $(at "$base" $template | lines_of '## References'), $(at "$base" $template | grep -n '^````$' | cut -d: -f1)"
echo "      every line under $dir at head that says \"propos\" (case ignored), for a reader's own sweep:"
git grep -n -i 'propos' "$head" -- $dir | sed -E "s/^[0-9a-f]+://" | cut -c1-150 | sed 's/^/        /'
echo

echo "== result: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
