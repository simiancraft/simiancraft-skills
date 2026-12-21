#!/usr/bin/env bash
# Usage: compare-captures.sh <evidence commit>   (run inside any clone that has the commit)
# For each probe transcript captured before the merge of main and again after it, prints how many
# of the lines that do not vary between runs (RESULT lines, and the line naming the probe and its
# commit) differ, with commit ids replaced by a placeholder. Reads the transcripts with git show.
set -u
E=$1; P=evidence/00283-2026-12-20
lines() { git show "$E:$P-$1.txt" | grep -E '^(RESULT|probe-)' | sed -E 's/[0-9a-f]{40}/<commit>/g'; }
total=0
while read -r old new; do
  n=$(diff <(lines "$old") <(lines "$new") | grep -c '^[<>]')
  total=$((total + n))
  echo "$(lines "$new" | wc -l) lines compared, $n differ: $old.txt against $new.txt"
done <<'PAIRS'
probe-detached-before-at-269e2ca probe-detached-before-at-33c6730
probe-detached-after-at-81d5e03 probe-detached-after-at-50acd90
probe-detached-no-user-manager-at-81d5e03 probe-detached-no-user-manager-at-50acd90
probe-stop-before-and-after probe-stop-before-and-after-at-50acd90
probe-driver-ended-before-and-after probe-driver-ended-before-and-after-at-50acd90
probe-driver-plain-before-and-after probe-driver-plain-before-and-after-at-50acd90
probe-engine-claude-before-and-after probe-engine-claude-before-and-after-at-50acd90
probe-engine-codex-at-81d5e03 probe-engine-codex-at-50acd90
PAIRS
echo "lines that differ in all: $total"
echo
echo "== the mutation check, every line, commit ids replaced"
whole() { git show "$E:$P-$1.txt" | sed -E 's/[0-9a-f]{40}/<commit>/g' | grep -vE '^\$ git status --short$'; }
diff <(whole mutation-check-at-81d5e03) <(whole mutation-check-at-50acd90); echo "diff exit code: $?"
