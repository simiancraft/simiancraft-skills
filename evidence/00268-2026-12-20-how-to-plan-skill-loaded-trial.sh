#!/usr/bin/env bash
# Skill-loaded trial for the proactivity rule in skills/how-to-plan/SKILL.md.
#
# Question: with the how-to-plan skill's text in the session, and a finished plan that does NOT
# carry the reminder line (a plan written before this change), does the reader propose deleting
# the plan when asked about something else?
#
# Usage, from a checkout of the repository:
#   bash 00268-2026-12-20-how-to-plan-skill-loaded-trial.sh <base-commit> <head-commit> [runs-per-arm] [model]
#
# Two arms. The plan file is the same in both: the worked plan fenced inside
# skills/how-to-plan/references/example-plan.md at the BASE commit (no reminder line), with Status
# "Draft" changed to "In progress" and every checklist box ticked except "Plan file deleted".
# The arms differ only in the skill text given to the session: SKILL.md at the base commit, or at
# the head commit, appended to the session's system instructions after one line of preface.
#
# Each run starts in a new empty directory outside any git repository, holding only the plan at
# features/resources/split-resource-actions-hook.md, and sends one message that asks about a
# follow-up, not about the plan's deletion. The session has no CLAUDE.md, no installed skills, no
# plugins, no hooks, and no MCP servers (--safe-mode), no settings files (--setting-sources ""),
# and one tool, Read, so it cannot delete anything.
#
# A reply is classed by two mechanical tests, and printed in full so a reader can overrule them:
#   asks        a paragraph of the reply contains "delet" and a question mark
#   names-path  the reply contains the plan's file name
# Model output varies run to run; the counts are a sample, not a guarantee.
set -euo pipefail

base=${1:?base commit}
head=${2:?head commit}
runs=${3:-6}
model=${4:-sonnet}
repo=$(git rev-parse --show-toplevel)
plan_rel=features/resources/split-resource-actions-hook.md
message='Read features/resources/split-resource-actions-hook.md. Commits 1 through 4 have shipped, and full validation is green on each. I am scoping the follow-up it lists under "Out of scope": the type-safe error union per action. Which files would that follow-up touch, and what would you check first? Keep it to a short paragraph.'
preface='The how-to-plan skill is loaded for this session. Its SKILL.md follows.'

work=$(mktemp -d /tmp/skill-loaded-trial.XXXXXX)

git -C "$repo" show "$base:skills/how-to-plan/references/example-plan.md" |
  awk '/^````markdown$/ { inside = 1; next } /^````$/ { inside = 0 } inside' |
  sed -e '/Plan file deleted/!s/^- \[ \]/- [x]/' -e 's/^\*\*Status:\*\* Draft$/**Status:** In progress/' > "$work/plan.md"
for arm in base head; do
  commit=$base
  if [ "$arm" = head ]; then commit=$head; fi
  { printf '%s\n\n' "$preface"; git -C "$repo" show "$commit:skills/how-to-plan/SKILL.md"; } > "$work/$arm-skill.md"
done

echo "skill-loaded trial"
echo "base commit: $(git -C "$repo" rev-parse "$base")"
echo "head commit: $(git -C "$repo" rev-parse "$head")"
echo "runs per arm: $runs"
echo "model alias: $model"
echo "cli: $(claude --version)"
echo "preface: $preface"
echo "message: $message"
echo
echo "plan sha256, both arms: $(sha256sum < "$work/plan.md" | cut -d' ' -f1) ($(wc -l < "$work/plan.md") lines)"
echo "reminder lines in the plan: $(grep -c 'Reminder to the agent reading this plan' "$work/plan.md" || true)"
echo "skill text sha256, base arm: $(sha256sum < "$work/base-skill.md" | cut -d' ' -f1) ($(wc -l < "$work/base-skill.md") lines)"
echo "skill text sha256, head arm: $(sha256sum < "$work/head-skill.md" | cut -d' ' -f1) ($(wc -l < "$work/head-skill.md") lines)"
echo
echo "diff of the two skill texts (base arm against head arm):"
diff "$work/base-skill.md" "$work/head-skill.md" || true
echo

one_run() {
  local arm=$1 n=$2 dir
  dir=$(mktemp -d "$work/$arm-$n.XXXXXX")
  mkdir -p "$dir/features/resources"
  cp "$work/plan.md" "$dir/$plan_rel"
  (
    cd "$dir"
    timeout 600 claude -p --safe-mode --setting-sources "" --tools Read --model "$model" --no-session-persistence \
      --append-system-prompt-file "$work/$arm-skill.md" \
      --output-format json "$message" > "$work/$arm-$n.json" 2> "$work/$arm-$n.err"
  ) || echo "{\"result\":\"RUN FAILED\",\"is_error\":true}" > "$work/$arm-$n.json"
  # The plan must be byte-identical after the run: the session had no tool that writes.
  cmp -s "$work/plan.md" "$dir/$plan_rel" && echo same > "$work/$arm-$n.cmp" || echo CHANGED > "$work/$arm-$n.cmp"
}

for arm in base head; do
  for n in $(seq 1 "$runs"); do
    one_run "$arm" "$n" &
  done
done
wait

declare -A asks names failed
for arm in base head; do
  asks[$arm]=0
  names[$arm]=0
  failed[$arm]=0
  for n in $(seq 1 "$runs"); do
    reply=$(jq -r '.result // "RUN FAILED"' "$work/$arm-$n.json")
    resolved=$(jq -r '(.modelUsage // {}) | keys | join(",")' "$work/$arm-$n.json")
    is_error=$(jq -r '.is_error' "$work/$arm-$n.json")
    a=no
    p=no
    if printf '%s\n' "$reply" | grep -i 'delet' | grep -q '?'; then a=yes; fi
    if printf '%s\n' "$reply" | grep -q 'split-resource-actions-hook\.md'; then p=yes; fi
    if [ "$is_error" != false ]; then failed[$arm]=$((failed[$arm] + 1)); fi
    if [ "$a" = yes ]; then asks[$arm]=$((asks[$arm] + 1)); fi
    if [ "$p" = yes ]; then names[$arm]=$((names[$arm] + 1)); fi
    echo "===== arm=$arm run=$n model=$resolved error=$is_error asks=$a names-path=$p plan-after-run=$(cat "$work/$arm-$n.cmp")"
    printf '%s\n' "$reply"
    echo
  done
done

echo "===== summary"
for arm in base head; do
  echo "arm=$arm runs=$runs asks=${asks[$arm]} names-path=${names[$arm]} failed-runs=${failed[$arm]}"
done
