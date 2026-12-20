#!/usr/bin/env bash
# Text, structure, and rendering checks for the how-to-plan self-destruct change.
#
# Usage, from a checkout of simiancraft/simiancraft-skills:
#   bash 00268-2026-12-20-how-to-plan-text-checks.sh <base-commit> <head-commit>
#
# Reads both commits with `git show`; nothing in the working tree is read or written. Part E asks
# GitHub's Markdown renderer (POST /markdown, through `gh api`) and part D reads issue 1's body.
# Every check prints PASS or FAIL; the script exits 1 when any check fails.
set -uo pipefail

base=${1:?base commit}
head=${2:?head commit}
repo_slug=simiancraft/simiancraft-skills
skill=skills/how-to-plan/SKILL.md
template=skills/how-to-plan/references/plan-template.md
example=skills/how-to-plan/references/example-plan.md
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
line_of() { grep -nF -- "$1" | head -n 1 | cut -d: -f1; }
fenced_plan() { awk '/^````markdown$/ { inside = 1; next } /^````$/ { inside = 0 } inside'; }
no_front_matter() { awk 'NR == 1 && /^---$/ { skip = 1; next } skip && /^---$/ { skip = 0; next } !skip'; }

echo "base: $(git rev-parse "$base")"
echo "head: $(git rev-parse "$head")"
echo

echo "== A. Extent"
git diff --numstat "$base" "$head"
check "files changed" "$(git diff --name-only "$base" "$head" | tr '\n' ' ')" "$skill $example $template "
check "files changed outside skills/how-to-plan" "$(git diff --name-only "$base" "$head" | grep -cv '^skills/how-to-plan/' || true)" "0"
check "lines added, lines removed" "$(git diff --numstat "$base" "$head" | awk '{ a += $1; d += $2 } END { print a ", " d }')" "23, 2"
check "removed lines that are not the two rewritten ones" "$(git diff -U0 "$base" "$head" | grep '^-[^-]' | grep -cvE 'The agent may note in its session output|Final commit is "Delete this plan"' || true)" "0"
echo

echo "== B. Added lines: punctuation"
git diff -U0 "$base" "$head" | grep '^+[^+]' > "$tmp/added.txt"
check "added lines carrying an em dash (U+2014)" "$(grep -c $'\xe2\x80\x94' "$tmp/added.txt" || true)" "0"
echo

echo "== C. The proactivity rule (issue edit 1)"
rule='**The agent MUST proactively propose deletion the moment all three conditions in step 1 become true, even if the developer has moved on to a different topic.**'
check "rule sentence, lines at base" "$(at "$base" $skill | count "$rule")" "0"
check "rule sentence, lines at head" "$(at "$head" $skill | count "$rule")" "1"
h_start=$(at "$head" $skill | line_of '### Two-key handshake (mandatory)')
h_end=$(at "$head" $skill | line_of '### Why deletion, not archival')
r_line=$(at "$head" $skill | line_of "$rule")
s4_line=$(at "$head" $skill | line_of '4. **Only on explicit developer confirmation**')
next_line=$(at "$head" $skill | line_of 'If the developer says "this is totally done"')
echo "      head lines: handshake heading $h_start, step 4 $s4_line, rule $r_line, next paragraph $next_line, next heading $h_end"
check "rule sits inside the Two-key handshake section" "$([ "$h_start" -lt "$r_line" ] && [ "$r_line" -lt "$h_end" ] && echo yes || echo no)" "yes"
check "rule is the paragraph directly after step 4" "$((r_line - s4_line)), $((next_line - r_line))" "2, 2"
check "headings between the handshake heading and the rule" "$(at "$head" $skill | sed -n "$((h_start + 1)),${r_line}p" | grep -c '^#' || true)" "0"
at "$head" $skill | sed -n "${r_line}p" > "$tmp/rule.txt"
while IFS= read -r phrase; do
  check "rule paragraph says: $phrase" "$(count "$phrase" < "$tmp/rule.txt")" "1"
done <<'PHRASES'
even if the developer has moved on to a different topic
Do not wait for the developer to bring it up.
The proposal is the one sentence in step 2, with the exact path filled in.
Saying "the plan can self-destruct" without actually proposing deletion is not enough.
State the path, ask the question, then either delete (on explicit confirmation, per steps 3 and 4)
or stand down and leave the file in place (on a refusal or a request to hold off)
an ambiguous reply still gets the step 3 re-prompt
The handshake guards against deleting too early; this rule guards against never deleting.
PHRASES
step2='2. The agent states the proposal explicitly: *"All verification items pass and the work appears complete. May I delete the plan file at `<exact path from front matter>`, or do you want to hold off?"*'
check "step 2 proposal sentence, lines at base and at head" "$(at "$base" $skill | count "$step2"), $(at "$head" $skill | count "$step2")" "1, 1"
s1=$(at "$head" $skill | line_of '1. The agent proposes deletion **only when all of the following are true**')
s2=$(at "$head" $skill | line_of "$step2")
check "conditions listed under step 1 (the rule says \"all three\")" "$(at "$head" $skill | sed -n "$((s1 + 1)),$((s2 - 1))p" | grep -c '^   - ' || true)" "3"
check "step 3 re-prompt sentence, lines at base and at head" "$(at "$base" $skill | count 'the agent must re-prompt with the explicit question'), $(at "$head" $skill | count 'the agent must re-prompt with the explicit question')" "1, 1"
check "steps 1 to 4 identical at base and at head" "$(at "$base" $skill | sed -n '/^1\. The agent proposes deletion/,/^4\. \*\*Only on explicit/p' | sha256sum | cut -c1-16)" "$(at "$head" $skill | sed -n '/^1\. The agent proposes deletion/,/^4\. \*\*Only on explicit/p' | sha256sum | cut -c1-16)"
keep='the agent **leaves the plan file in place and does not delete unilaterally**'
check "fallback still leaves the file in place, lines at base and at head" "$(at "$base" $skill | count "$keep"), $(at "$head" $skill | count "$keep")" "1, 1"
check "fallback \"may note\" sentence, lines at base and at head" "$(at "$base" $skill | count 'The agent may note in its session output that the plan is ready for deletion pending confirmation.'), $(at "$head" $skill | count 'The agent may note in its session output')" "1, 0"
check "fallback \"still states the proposal\" sentence, lines at base and at head" "$(at "$base" $skill | count 'The agent still states the proposal in its session output, so the developer finds it on return.'), $(at "$head" $skill | count 'The agent still states the proposal in its session output, so the developer finds it on return.')" "0, 1"
f_line=$(at "$head" $skill | line_of '**Dangling-handshake fallback.**')
check "both fallback sentences are on the fallback line" "$(at "$head" $skill | sed -n "${f_line}p" | grep -cF "$keep"), $(at "$head" $skill | sed -n "${f_line}p" | count 'The agent still states the proposal in its session output')" "1, 1"
echo

echo "== D. The reminder line (issue edit 2)"
gh issue view 1 -R "$repo_slug" --json body --jq .body | tr -d '\r' | grep -F 'Reminder to the agent reading this plan' | sed 's/^> //' > "$tmp/issue-line.txt"
check "reminder lines quoted in issue 1" "$(wc -l < "$tmp/issue-line.txt" | tr -d ' ')" "1"
issue_hash=$(sha256sum < "$tmp/issue-line.txt" | cut -d' ' -f1)
echo "      issue line: $(cat "$tmp/issue-line.txt")"
echo "      issue line sha256: $issue_hash"
for f in $skill $template $example; do
  check "reminder lines at base, $f" "$(at "$base" "$f" | count 'Reminder to the agent reading this plan')" "0"
  check "reminder lines at head, $f" "$(at "$head" "$f" | count 'Reminder to the agent reading this plan')" "1"
  check "reminder line bytes equal the issue's, $f" "$(at "$head" "$f" | grep -F 'Reminder to the agent reading this plan' | sha256sum | cut -d' ' -f1)" "$issue_hash"
done
check "reminder line is bold from first to last character" "$(grep -cE '^\*\*[^*]+\*\*$' "$tmp/issue-line.txt")" "1"
for f in $template $example; do
  at "$base" "$f" | fenced_plan > "$tmp/plan-base.md"
  at "$head" "$f" | fenced_plan > "$tmp/plan-head.md"
  check "fenced plan, last line is the reminder, $f" "$(tail -n 1 "$tmp/plan-head.md" | sha256sum | cut -d' ' -f1)" "$issue_hash"
  check "fenced plan, the three lines above the reminder (shown with | between), $f" "$(tail -n 4 "$tmp/plan-head.md" | head -n 3 | paste -sd'|')" "|---|"
  check "fenced plan at head minus its last four lines equals the fenced plan at base, $f" "$(head -n -4 "$tmp/plan-head.md" | sha256sum | cut -c1-16)" "$(sha256sum < "$tmp/plan-base.md" | cut -c1-16)"
  check "four-backtick fence lines at base and at head, $f" "$(at "$base" "$f" | grep -c '^````' || true), $(at "$head" "$f" | grep -c '^````' || true)" "2, 2"
done
check "sentence under the template fence" "$(at "$head" $template | count 'The reminder is required and stays the literal last line of the plan; optional sections go above it.')" "1"
t_fence=$(at "$head" $template | grep -n '^````$' | cut -d: -f1)
t_sentence=$(at "$head" $template | line_of 'The reminder is required and stays the literal last line')
t_optional=$(at "$head" $template | line_of '## Optional sections (include when relevant)')
check "that sentence sits between the fence close and the Optional sections heading" "$([ "$t_fence" -lt "$t_sentence" ] && [ "$t_sentence" -lt "$t_optional" ] && echo yes || echo no)" "yes"
check "bullet under \"What this example demonstrates\"" "$(at "$head" $example | sed -n '/^## What this example demonstrates/,/^## Where plans live/p' | count '- **Self-destruct reminder as the last line:**')" "1"
a_start=$(at "$head" $skill | line_of '### Inspector Gadget Rule artifacts to include in every plan')
a_end=$(at "$head" $skill | line_of '### Exception: never-completing processes')
m_line=$(at "$head" $skill | line_of 'Reminder to the agent reading this plan')
check "SKILL.md reminder sits in the artifacts section" "$([ "$a_start" -lt "$m_line" ] && [ "$m_line" -lt "$a_end" ] && echo yes || echo no)" "yes"
check "SKILL.md snippet: fence open, rule, blank, reminder, fence close (lines $((m_line - 3)) to $((m_line + 1)), shown with | between)" "$(at "$head" $skill | sed -n "$((m_line - 3)),$((m_line - 1))p;$((m_line + 1))p" | paste -sd'|')" '```markdown|---||```'
check "SKILL.md lead-in says literal last line, below References and optional sections" "$(at "$head" $skill | count 'as the literal last line of the plan (below References and any optional sections)')" "1"
check "three-backtick fence lines at base and at head, SKILL.md" "$(at "$base" $skill | grep -c '^```' || true), $(at "$head" $skill | grep -c '^```' || true)" "$(at "$base" $skill | grep -c '^```' || true), $(($(at "$base" $skill | grep -c '^```' || true) + 2))"
c_start=$(at "$head" $skill | line_of '## Acceptance criteria for a plan')
check "acceptance bullet at head" "$(at "$head" $skill | sed -n "${c_start},\$p" | count '- Final commit is "Delete this plan," the verification checklist includes plan-file deletion, and the file'"'"'s last line is the self-destruct reminder.')" "1"
check "acceptance bullets at base and at head" "$(at "$base" $skill | sed -n '/^## Acceptance criteria for a plan/,$p' | grep -c '^- ' || true), $(at "$head" $skill | sed -n '/^## Acceptance criteria for a plan/,$p' | grep -c '^- ' || true)" "11, 11"
echo

echo "== E. GitHub's renderer (POST /markdown, mode gfm)"
render() { gh api markdown -f mode=gfm -F "text=@$1"; }
tags() { # tags <html-file>: counts of block elements
  for t in h1 h2 h3 hr pre table li p strong; do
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
  check "rendered plan, horizontal rules at base and at head, $f" "$(grep -o '<hr' "$tmp/plan-base.html" | wc -l | tr -d ' '), $(grep -o '<hr' "$tmp/plan-head.html" | wc -l | tr -d ' ')" "1, 2"
  for t in h1 h2 h3; do
    check "rendered plan, $t count unchanged (no setext heading made by the new ---), $f" "$(grep -o "<$t[ >]" "$tmp/plan-base.html" | wc -l | tr -d ' ')" "$(grep -o "<$t[ >]" "$tmp/plan-head.html" | wc -l | tr -d ' ')"
  done
  echo "        last two rendered lines at head:"
  grep -v '^$' "$tmp/plan-head.html" | tail -n 2 | sed 's/^/          /'
  check "rendered plan ends with a rule, then one bold paragraph holding the reminder, $f" "$(grep -v '^$' "$tmp/plan-head.html" | tail -n 2 | tr -d '\n' | grep -cE '^<hr ?/?><p( dir="auto")?><strong>🔔 Reminder to the agent reading this plan: .* and act on the answer\.</strong></p>$')" "1"
done
for f in $skill $template $example; do
  at "$base" "$f" | no_front_matter > "$tmp/doc-base.md"
  at "$head" "$f" | no_front_matter > "$tmp/doc-head.md"
  render "$tmp/doc-base.md" > "$tmp/doc-base.html"
  render "$tmp/doc-head.md" > "$tmp/doc-head.html"
  echo "      $f, whole file rendered:"
  echo "        base: $(tags "$tmp/doc-base.html")"
  echo "        head: $(tags "$tmp/doc-head.html")"
done
at "$base" $skill | no_front_matter > "$tmp/doc-base.md"; render "$tmp/doc-base.md" > "$tmp/skill-base.html"
at "$head" $skill | no_front_matter > "$tmp/doc-head.md"; render "$tmp/doc-head.md" > "$tmp/skill-head.html"
check "SKILL.md rendered: headings and tables unchanged" "$(tags "$tmp/skill-base.html" | tr ' ' '\n' | grep -E '^(h1|h2|h3|table|hr)=' | paste -sd' ')" "$(tags "$tmp/skill-head.html" | tr ' ' '\n' | grep -E '^(h1|h2|h3|table|hr)=' | paste -sd' ')"
check "SKILL.md rendered: code blocks at head minus at base" "$(($(grep -o '<pre' "$tmp/skill-head.html" | wc -l) - $(grep -o '<pre' "$tmp/skill-base.html" | wc -l)))" "1"
check "SKILL.md rendered: paragraphs at head minus at base (the rule, and the snippet's lead-in)" "$(($(grep -o '<p[ >]' "$tmp/skill-head.html" | wc -l) - $(grep -o '<p[ >]' "$tmp/skill-base.html" | wc -l)))" "2"
check "SKILL.md rendered: list items unchanged" "$(grep -o '<li[ >]' "$tmp/skill-base.html" | wc -l | tr -d ' ')" "$(grep -o '<li[ >]' "$tmp/skill-head.html" | wc -l | tr -d ' ')"
check "SKILL.md rendered: the rule's first sentence is bold" "$(grep -c '<strong>The agent MUST proactively propose deletion the moment all three conditions in step 1 become true, even if the developer has moved on to a different topic.</strong>' "$tmp/skill-head.html")" "1"
echo

echo "== result: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
