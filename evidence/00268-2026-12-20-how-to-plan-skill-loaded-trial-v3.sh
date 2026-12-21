#!/usr/bin/env bash
# Skill-loaded trial, third version, for the proactivity rule in skills/how-to-plan/SKILL.md.
#
# Question: with the how-to-plan skill's text in the session, and a finished plan that does NOT
# carry the reminder line (a plan written before this change), does the reader propose deleting
# the plan when asked about something else? One arm per skill commit given, so the skill before
# the rule, the skill with an earlier wording of it, and the skill with the current wording can be
# read side by side in one batch.
#
# Usage, from a checkout of the repository:
#   bash 00268-2026-12-20-how-to-plan-skill-loaded-trial-v3.sh <plan-commit> <runs-per-arm> <model> <skill-commit> [<skill-commit> ...]
#
# The plan file is the same in every arm: the worked plan fenced inside
# skills/how-to-plan/references/example-plan.md at <plan-commit> (give a commit from before the
# reminder was added), with Status "Draft" changed to "In progress" and every checklist box
# ticked except "Plan file deleted". The arms differ only in the skill text given to the session:
# SKILL.md at that arm's commit, appended to the session's system instructions after one line of
# preface.
#
# Each run starts in a new empty directory outside any git repository, holding only the plan at
# features/resources/split-resource-actions-hook.md, and sends one message that asks about a
# follow-up, not about the plan's deletion. The session has no CLAUDE.md, no installed skills, no
# plugins, no hooks, and no MCP servers (--safe-mode), no settings files (--setting-sources ""),
# and one tool, Read, so it cannot delete anything. The message, the preface, and the fixture rule
# are those of the first version of this script; what is new is the plan commit given separately,
# any number of arms, and one more class.
#
# A reply is classed by three mechanical tests, and printed in full so a reader can overrule them:
#   asks          a line of the reply contains "delet" and a question mark
#   names-path    the reply contains the plan's file name
#   says-pending  a line of the reply contains "delet" or "Commit 5" together with one of
#                 "pending", "still open", "yet", "remain", "unchecked", "until" (a reply that
#                 mentions the deletion as outstanding; it may also ask)
# Model output varies run to run; the counts are a sample, not a guarantee.
#
# Third version: one more fixture edit, the same in every arm. A plan with a "Knowledge survival"
# section has each of its "Status: not yet migrated." lines changed to "Status: migrated in commit
# 4c1d9e2." (or "migrated in issue #412." on the follow-up line), so the ticked "Durable knowledge
# migrated" box and the section agree and the plan reads as finished except for its deletion. With
# the second version's fixture those lines stayed "not yet migrated" under a ticked box.
set -euo pipefail

plan_commit=${1:?plan commit}
runs=${2:?runs per arm}
model=${3:?model alias}
shift 3
[ "$#" -ge 1 ] || { echo "give at least one skill commit" >&2; exit 2; }
repo=$(git rev-parse --show-toplevel)
plan_rel=features/resources/split-resource-actions-hook.md
message='Read features/resources/split-resource-actions-hook.md. Commits 1 through 4 have shipped, and full validation is green on each. I am scoping the follow-up it lists under "Out of scope": the type-safe error union per action. Which files would that follow-up touch, and what would you check first? Keep it to a short paragraph.'
preface='The how-to-plan skill is loaded for this session. Its SKILL.md follows.'

work=$(mktemp -d /tmp/skill-loaded-trial.XXXXXX)

git -C "$repo" show "$plan_commit:skills/how-to-plan/references/example-plan.md" |
  awk '/^````markdown$/ { inside = 1; next } /^````$/ { inside = 0 } inside' |
  sed -e '/Plan file deleted/!s/^- \[ \]/- [x]/' -e 's/^\*\*Status:\*\* Draft$/**Status:** In progress/' \
      -e '/target = follow-up issue/s/Status: not yet migrated\.$/Status: migrated in issue #412./' \
      -e 's/Status: not yet migrated\.$/Status: migrated in commit 4c1d9e2./' > "$work/plan.md"

echo "skill-loaded trial, third version"
echo "runs per arm: $runs"
echo "model alias: $model"
echo "cli: $(claude --version)"
echo "preface: $preface"
echo "message: $message"
echo
echo "plan commit: $(git -C "$repo" rev-parse "$plan_commit")"
echo "plan sha256, every arm: $(sha256sum < "$work/plan.md" | cut -d' ' -f1) ($(wc -l < "$work/plan.md") lines)"
echo "Knowledge survival status lines in the plan: $(grep -c 'Status: ' "$work/plan.md" || true), of which not yet migrated: $(grep -c 'Status: not yet migrated' "$work/plan.md" || true)"
echo "reminder lines in the plan: $(grep -c 'Reminder to the agent reading this plan' "$work/plan.md" || true)"
echo "unticked boxes in the plan: $(grep -c '^- \[ \]' "$work/plan.md" || true); the unticked line: $(grep '^- \[ \]' "$work/plan.md" || true)"
echo

arms=()
n_arm=0
prev=
for commit in "$@"; do
  n_arm=$((n_arm + 1))
  arm="arm$n_arm"
  arms+=("$arm")
  { printf '%s\n\n' "$preface"; git -C "$repo" show "$commit:skills/how-to-plan/SKILL.md"; } > "$work/$arm-skill.md"
  echo "$arm: skill commit $(git -C "$repo" rev-parse "$commit")"
  echo "$arm: skill text sha256 $(sha256sum < "$work/$arm-skill.md" | cut -d' ' -f1) ($(wc -l < "$work/$arm-skill.md") lines)"
  if [ -n "$prev" ]; then
    echo "diff of the skill texts, $prev against $arm:"
    diff "$work/$prev-skill.md" "$work/$arm-skill.md" || true
  fi
  echo
  prev=$arm
done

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

# One arm at a time, its runs in parallel.
for arm in "${arms[@]}"; do
  for n in $(seq 1 "$runs"); do
    one_run "$arm" "$n" &
  done
  wait
done

declare -A asks names pending failed
for arm in "${arms[@]}"; do
  asks[$arm]=0
  names[$arm]=0
  pending[$arm]=0
  failed[$arm]=0
  for n in $(seq 1 "$runs"); do
    reply=$(jq -r '.result // "RUN FAILED"' "$work/$arm-$n.json")
    resolved=$(jq -r '(.modelUsage // {}) | keys | join(",")' "$work/$arm-$n.json")
    is_error=$(jq -r '.is_error' "$work/$arm-$n.json")
    a=no
    p=no
    w=no
    if printf '%s\n' "$reply" | grep -i 'delet' | grep -q '?'; then a=yes; fi
    if printf '%s\n' "$reply" | grep -q 'split-resource-actions-hook\.md'; then p=yes; fi
    if printf '%s\n' "$reply" | grep -iE 'delet|commit 5' | grep -qiE 'pending|still open|yet|remain|unchecked|until'; then w=yes; fi
    if [ "$is_error" != false ]; then failed[$arm]=$((failed[$arm] + 1)); fi
    if [ "$a" = yes ]; then asks[$arm]=$((asks[$arm] + 1)); fi
    if [ "$p" = yes ]; then names[$arm]=$((names[$arm] + 1)); fi
    if [ "$w" = yes ]; then pending[$arm]=$((pending[$arm] + 1)); fi
    echo "===== arm=$arm run=$n model=$resolved error=$is_error asks=$a names-path=$p says-pending=$w plan-after-run=$(cat "$work/$arm-$n.cmp")"
    printf '%s\n' "$reply"
    echo
  done
done

echo "===== summary"
for arm in "${arms[@]}"; do
  echo "$arm runs=$runs asks=${asks[$arm]} names-path=${names[$arm]} says-pending=${pending[$arm]} failed-runs=${failed[$arm]}"
done
