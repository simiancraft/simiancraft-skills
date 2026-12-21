#!/usr/bin/env bash
# rerun-in-the-wild.sh <checkout at the head> <checkout at the reviewed commit> <data.jsonl> [how many, default 100] [sort, default updated]
#
# Read-only. Looks on public GitHub for a pull request head that carries, under one check name, a
# completed passing run and an unfinished run, and asks whether the unfinished run sits in another
# check suite that is still open.
#   1. gh search prs --checks pending --state open: the pull requests to read
#   2. one gh pr view <n> --json headRefOid,statusCheckRollup,url per pull request, kept whole in
#      the data file (one JSON line each, with full links). When a head shows a passing and an
#      unfinished check run under one name, the check runs under that name (with their suite) and
#      the check suites on the head are read at once, for at most eight heads, because such a run
#      often ends within seconds.
#   3. a tally over the data file with jq. "Nothing else in the way" is a prefilter computed here,
#      not the gate's answer: every check run that is unfinished or failed, timed out, or cancelled
#      has a passing run under its name, and no commit status is pending or failed.
#   4. for up to three of those heads (first the ones whose unfinished run was in another, open
#      suite, then the ones with nothing else in the way): the head read through each checkout's
#      awaitGreenChecks with a zero checks timeout, three ways (best-run-live-read-v2.ts, found
#      beside this script), first with no idle apps and then with every app whose open suite holds
#      no run named idle; then the check runs under the name once more.
# Needs bash, gh, jq, and bun. Checkouts print as <checkout at ...>.
set -u
[ $# -ge 3 ] || { echo "usage: rerun-in-the-wild.sh <head checkout> <reviewed checkout> <data.jsonl> [how many] [sort]" >&2; exit 2; }
HEADCO=$(cd "$1" && pwd -P); REVCO=$(cd "$2" && pwd -P); DATA=$3; MANY=${4:-100}; SORT=${5:-updated}
HERE=$(cd "$(dirname "$0")" && pwd -P)
TS=$HERE/00287-2026-12-20-best-run-live-read-v2.ts
W=$(mktemp -d); mkdir -p "$W/rows" "$W/slots" "$W/hits"
export W
export TALLY='
  def nm: .name // .context // "unnamed";
  def groups: [(.statusCheckRollup // [])[] | select(.__typename == "CheckRun")] | group_by(nm);
  def hitnames: [groups[] | select(any(.[]; .status == "COMPLETED" and .conclusion == "SUCCESS") and any(.[]; .status != "COMPLETED")) | .[0] | nm];
  def clear: all(groups[]; (any(.[]; .status != "COMPLETED" or (.conclusion | IN("FAILURE", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"))) | not) or any(.[]; .status == "COMPLETED" and .conclusion == "SUCCESS"))
    and all((.statusCheckRollup // [])[] | select(.__typename == "StatusContext"); .state == "SUCCESS");
'
cat > "$W/worker.sh" <<'WORKER'
#!/usr/bin/env bash
repo=$1; n=$2; key=$(echo "$repo-$n" | tr '/' '_')
row=$(gh pr view "$n" -R "$repo" --json headRefOid,statusCheckRollup,url 2>/dev/null | jq -c --arg repo "$repo" --argjson n "$n" '. + {repo: $repo, number: $n}') || exit 0
[ -n "$row" ] || exit 0
printf '%s\n' "$row" > "$W/rows/$key.json"
name=$(jq -r "$TALLY"'hitnames[0] // empty' <<<"$row")
[ -n "$name" ] || exit 0
slot=''; for k in 1 2 3 4 5 6 7 8; do mkdir "$W/slots/$k" 2>/dev/null && { slot=$k; break; }; done
[ -n "$slot" ] || exit 0
sha=$(jq -r .headRefOid <<<"$row")
at=$(date -u +%H:%M:%SZ)
runs=$(gh api -X GET "repos/$repo/commits/$sha/check-runs" -f "check_name=$name" -f filter=all -f per_page=100 --jq '[.check_runs[] | {id, status, conclusion, suite: .check_suite.id, app: .app.slug, started_at, completed_at}]' 2>/dev/null) || runs='[]'
suites=$(gh api --paginate "repos/$repo/commits/$sha/check-suites?per_page=100" --jq '.check_suites[] | {id, status, conclusion, app: .app.slug, runs: .latest_check_runs_count}' 2>/dev/null | jq -cs .) || suites='[]'
jq -cn --arg repo "$repo" --argjson n "$n" --arg sha "$sha" --arg name "$name" --arg at "$at" --argjson clear "$(jq "$TALLY"'clear' <<<"$row")" --argjson runs "${runs:-[]}" --argjson suites "${suites:-[]}" '
  ($runs | map(select(.status == "completed" and .conclusion == "success") | .suite)) as $pass
  | ($runs | map(select(.status != "completed") | .suite)) as $open
  | {repo: $repo, number: $n, sha: $sha, name: $name, at: $at, clear: $clear, runs: $runs, suites: $suites, pass: ($pass | unique), open: ($open | unique),
     apart: any($open[]; . as $s | ($pass | index($s)) == null),
     apartOpen: any($open[]; . as $s | ($pass | index($s)) == null and any($suites[]; .id == $s and .status != "completed"))}' > "$W/hits/$slot.json"
WORKER
chmod +x "$W/worker.sh"
{
echo "rerun-in-the-wild: a passing run and an unfinished run under one check name, on public pull request heads"
echo "checkout at the head: $(git -C "$HEADCO" rev-parse HEAD)"
echo "checkout at the reviewed commit: $(git -C "$REVCO" rev-parse HEAD)"
gh --version | head -1
echo "bun $(bun --version)"
echo "captured: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
echo "Every call to GitHub below is a read (gh search, gh pr view, gh api GET)."
echo
echo "\$ gh search prs --checks pending --state open --sort $SORT --limit $MANY --json repository,number"
LIST=$(gh search prs --checks pending --state open --sort "$SORT" --limit "$MANY" --json repository,number --jq '.[] | "\(.repository.nameWithOwner) \(.number)"')
echo "pull requests listed: $(printf '%s\n' "$LIST" | grep -c .)"
echo "\$ gh pr view <n> -R <repository> --json headRefOid,statusCheckRollup,url   (once per pull request listed)"
printf '%s\n' "$LIST" | xargs -P 6 -L 1 "$W/worker.sh"
cat "$W"/rows/*.json > "$DATA" 2>/dev/null
jq -rs "$TALLY"'
  "heads read: \(length)",
  "check run nodes read: \([.[] | (.statusCheckRollup // [])[] | select(.__typename == "CheckRun")] | length)",
  "of them unfinished (status not COMPLETED): \([.[] | (.statusCheckRollup // [])[] | select(.__typename == "CheckRun" and .status != "COMPLETED")] | length)",
  "heads with a check name carried by more than one check run: \([.[] | select(any(groups[]; length > 1))] | length)",
  "heads with a passing run and an unfinished run under one check name: \([.[] | select((hitnames | length) > 0)] | length)",
  "of those, heads with nothing else in the way (the prefilter in the header): \([.[] | select((hitnames | length) > 0 and clear)] | length)"
' "$DATA"
echo
echo "the heads with a passing and an unfinished run under one name, and the names:"
jq -rs "$TALLY"'.[] | select((hitnames | length) > 0) | "  \(.repo) pull \(.number), head \(.headRefOid): \(hitnames | map(tojson) | join(", "))\(if clear then "   [nothing else in the way]" else "" end)"' "$DATA"
ls "$W"/hits/*.json >/dev/null 2>&1 || echo "  none"
echo
echo "the check runs under the first such name and the suites on the head, read at once (at most eight heads):"
for f in "$W"/hits/*.json; do
  [ -f "$f" ] || continue
  jq -r '"\n  \(.repo) pull \(.number), head \(.sha), check name \(.name | tojson), read at \(.at)",
    (.runs[] | "    check run \(.id)  status \(.status)  conclusion \(.conclusion)  suite \(.suite)  app \(.app)  started \(.started_at)  completed \(.completed_at)"),
    (.suites[] | "    suite \(.id)  app \(.app)  status \(.status)  conclusion \(.conclusion)  latest_check_runs_count \(.runs)"),
    "    suites of the passing run(s) under the name: \(.pass | join(", "))",
    "    suites of the unfinished run(s) under the name: \(.open | join(", "))",
    "    an unfinished run under the name is in a suite no passing run under the name is in: \(.apart)",
    "    and that suite is listed as not completed on the head: \(.apartOpen)"' "$f"
done
echo
echo "tally of those heads: read at once $(ls "$W"/hits/*.json 2>/dev/null | wc -l); unfinished run still unfinished at that read $(cat "$W"/hits/*.json 2>/dev/null | jq -s '[.[] | select((.open | length) > 0)] | length'); unfinished run in another suite $(cat "$W"/hits/*.json 2>/dev/null | jq -s '[.[] | select(.apart)] | length'); that suite not completed $(cat "$W"/hits/*.json 2>/dev/null | jq -s '[.[] | select(.apartOpen)] | length')"
cat "$W"/hits/*.json 2>/dev/null | jq -cs 'sort_by([(.apartOpen | not), (.clear | not)]) | .[:3][]' | while IFS= read -r hit; do
  [ -n "$hit" ] || continue
  repo=$(jq -r .repo <<<"$hit"); n=$(jq -r .number <<<"$hit"); sha=$(jq -r .sha <<<"$hit"); name=$(jq -r .name <<<"$hit")
  echo; echo "=================================================================="
  echo "THROUGH THE GATE: $repo pull $n, head $sha, check name $(jq -c .name <<<"$hit")   (at $(date -u +%H:%M:%SZ))"
  IDLE=$(jq -r '[.suites[] | select(.status != "completed" and .runs == 0) | .app] | unique | join(",")' <<<"$hit")
  for co in "$HEADCO" "$REVCO"; do
    echo; echo "--- through the checkout at $(git -C "$co" rev-parse --short=7 HEAD), no idle apps named"
    (cd "$co" && NO_COLOR=1 bun run "$TS" "$repo" "$n" "$sha" "$name" 2>&1) | grep -E '^#####|^required check|awaitGreenChecks,|^  expect|^  said|^  returned|^  THREW|^names with more|NOT equal'
    echo "--- through the checkout at $(git -C "$co" rev-parse --short=7 HEAD), idle apps: ${IDLE:-none}"
    (cd "$co" && NO_COLOR=1 bun run "$TS" "$repo" "$n" "$sha" "$name" "$IDLE" 2>&1) | grep -E '^required check|awaitGreenChecks,|^  said|^  returned|^  THREW|NOT equal'
  done
  echo "the check runs under the name once more, after the reads (at $(date -u +%H:%M:%SZ)):"
  gh api -X GET "repos/$repo/commits/$sha/check-runs" -f "check_name=$name" -f filter=all -f per_page=100 --jq '.check_runs[] | "  check run \(.id)  status \(.status)  conclusion \(.conclusion)  suite \(.check_suite.id)"'
done
} 2>&1 | sed -e "s#$HEADCO#<checkout at the head>#g" -e "s#$REVCO#<checkout at the reviewed commit>#g" -e "s#$W#<work>#g"
