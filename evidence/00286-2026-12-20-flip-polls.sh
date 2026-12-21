#!/usr/bin/env bash
# flip-polls.sh <owner/repo> <pull request> <output.jsonl>
#
# Reads `gh pr view <n> --json statusCheckRollup,headRefOid` about once a second and appends each
# answer, whole, as one JSON line {"at": <seconds since the first read>, "answer": <gh's output>}.
# Read-only. Stops three reads after the first answer that shows a check run IN_PROGRESS, or after
# 90 reads. Started just before a draft pull request is marked ready, it records the checks of the
# run that the flip starts, from their first appearance.
set -u
[ $# -eq 3 ] || { echo "usage: flip-polls.sh <owner/repo> <pull request> <output.jsonl>" >&2; exit 2; }
start=$(date +%s.%N); after=-1
for i in $(seq 1 90); do
  answer=$(gh pr view "$2" -R "$1" --json statusCheckRollup,headRefOid 2>/dev/null) || { sleep 1; continue; }
  at=$(echo "$(date +%s.%N) - $start" | bc)
  printf '%s\n' "$answer" | jq -c --argjson at "$at" '{at: $at, answer: .}' >> "$3"
  if [ "$after" -lt 0 ] && printf '%s\n' "$answer" | jq -e '[.statusCheckRollup[]? | select(.status == "IN_PROGRESS")] | length > 0' > /dev/null; then after=0; fi
  if [ "$after" -ge 0 ]; then after=$((after + 1)); [ "$after" -gt 3 ] && break; fi
  sleep 1
done
