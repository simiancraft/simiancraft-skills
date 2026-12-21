#!/usr/bin/env bash
# queued-in-the-wild.sh <data.jsonl>
#
# Read-only. Finds check runs that are QUEUED right now on open public pull requests and records
# what `gh pr view --json statusCheckRollup` prints for each, then reads the same pull requests
# twice more, 30 seconds apart, to see whether a queued run's start time holds still from read to
# read. Pull requests come from `gh search prs --checks pending`; those with a queued run that no
# GitHub Actions workflow made (an empty workflowName) are read again first. Nothing is written to
# GitHub. LIMIT (40) is how many pull requests the search is asked for, and AGAIN (12) how many are
# read again. Every queued node is appended to <data.jsonl> as {read, at, pr, node}; the summary goes
# to stdout.
set -u
[ $# -eq 1 ] || { echo "usage: queued-in-the-wild.sh <data.jsonl>" >&2; exit 2; }
DATA=$1; LIMIT=${LIMIT:-40}; AGAIN=${AGAIN:-12}
: > "$DATA"
record() { # record <read> <owner/repo> <number>
  gh pr view "$3" -R "$2" --json statusCheckRollup 2>/dev/null \
    | jq -c --argjson read "$1" --arg at "$(date -u +%H:%M:%SZ)" --arg pr "$2#$3" \
        '.statusCheckRollup[]? | select(.__typename == "CheckRun" and .status == "QUEUED") | {read: $read, at: $at, pr: $pr, node: .}' >> "$DATA"
}
echo "gh $(gh --version | head -1 | awk '{print $3}')"
echo "\$ gh search prs --checks pending --state open --sort updated --limit $LIMIT --json repository,number"
prs=$(gh search prs --checks pending --state open --sort updated --limit "$LIMIT" --json repository,number --jq '.[] | .repository.nameWithOwner + " " + (.number|tostring)')
echo "pull requests returned: $(printf '%s\n' "$prs" | grep -c .)"
# EXTRA names further pull requests to read, as "owner/repo number" pairs separated by commas.
if [ -n "${EXTRA:-}" ]; then
  prs=$(printf '%s\n%s\n' "$(printf '%s' "$EXTRA" | tr ',' '\n')" "$prs" | awk '!s[$0]++')
  echo "pull requests named by EXTRA and read as well: $EXTRA"
fi
while read -r repo n; do [ -n "$repo" ] && record 1 "$repo" "$n"; done <<< "$prs"
again=$( { jq -r 'select((.node.workflowName // "") == "") | .pr' "$DATA"; jq -r .pr "$DATA"; } | awk '!s[$0]++' | head -"$AGAIN")
echo "pull requests read again: $(printf '%s\n' "$again" | grep -c .)"
for read in 2 3; do
  sleep 30
  while read -r pr; do [ -n "$pr" ] && record "$read" "${pr%#*}" "${pr#*#}"; done <<< "$again"
done
echo
echo "== read 1: every queued check run on the pull requests the search returned"
jq -s -r '
  map(select(.read == 1)) as $r
  | "queued check runs: \($r | length), on \($r | map(.pr) | unique | length) pull requests",
    "  made by a GitHub Actions workflow (workflowName set): \($r | map(select((.node.workflowName // "") != "")) | length)",
    "  made by another app (workflowName empty): \($r | map(select((.node.workflowName // "") == "")) | length)",
    "  with a details link: \($r | map(select((.node.detailsUrl // "") != "")) | length)",
    "  with a start time that parses to a date after 1970: \($r | map(select((.node.startedAt // "") | test("^(19[7-9]|2)[0-9]"))) | length)",
    "  with the start time gh prints for none (year 1): \($r | map(select((.node.startedAt // "") | startswith("0001-"))) | length)",
    "  with no startedAt field: \($r | map(select(.node.startedAt == null)) | length)",
    "  with completedAt printed as year 1: \($r | map(select((.node.completedAt // "") | startswith("0001-"))) | length)",
    "  with an empty conclusion: \($r | map(select(.node.conclusion == "")) | length)",
    "  sharing their name and pull request with another queued run: \($r | group_by([.pr, .node.name]) | map(select(length > 1) | length) | add // 0)",
    "  sharing their details link with another queued run: \($r | group_by(.node.detailsUrl) | map(select(length > 1) | length) | add // 0)"
' "$DATA"
echo
echo "== the queued check runs no GitHub Actions workflow made, in every read, as gh printed them"
jq -c 'select((.node.workflowName // "") == "") | {read, at, pr, name: .node.name, status: .node.status, conclusion: .node.conclusion, startedAt: .node.startedAt, completedAt: .node.completedAt, detailsUrl: .node.detailsUrl}' "$DATA"
echo
echo "== from read to read: one run is one pull request, name, and details link"
jq -s -r '
  group_by([.pr, .node.name, .node.detailsUrl])
  | map({reads: (map(.read) | unique | length), starts: (map(.node.startedAt) | unique | length), app: (if (.[0].node.workflowName // "") == "" then "another app" else "GitHub Actions" end)}) as $runs
  | ("GitHub Actions", "another app") as $app
  | ($runs | map(select(.app == $app))) as $mine
  | "\($app): queued in 1 read only: \($mine | map(select(.reads == 1)) | length); queued in 2 or 3 reads: \($mine | map(select(.reads > 1)) | length), of which the start time was the same in each read: \($mine | map(select(.reads > 1 and .starts == 1)) | length), and differed: \($mine | map(select(.reads > 1 and .starts > 1)) | length)"
' "$DATA"
