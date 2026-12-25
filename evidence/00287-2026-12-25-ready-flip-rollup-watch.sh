#!/usr/bin/env bash
# ready-flip-rollup-watch.sh <repository> <pull request> [seconds, default 60]
#
# Marks a draft pull request ready and prints the head's statusCheckRollup, as GitHub lists it,
# before the flip and each time it changes in the seconds after it. One write (gh pr ready); every
# other call is a read (gh pr view). Needs bash, gh, and jq.
set -u
[ $# -ge 2 ] || { echo "usage: ready-flip-rollup-watch.sh <repository> <pull request> [seconds]" >&2; exit 2; }
REPO=$1; PR=$2; FOR=${3:-60}
look() {
  gh pr view "$PR" -R "$REPO" --json headRefOid,isDraft,statusCheckRollup --jq '"head \(.headRefOid)  draft \(.isDraft)  nodes \(.statusCheckRollup | length)\n" + ([.statusCheckRollup[] | "    \(.name // .context)  \(.status)/\(.conclusion)  started \(.startedAt)  completed \(.completedAt)  \(.detailsUrl)"] | join("\n"))'
}
echo "ready-flip-rollup-watch: $REPO pull request $PR"
gh --version | head -1
echo
echo "$(date -u +%H:%M:%SZ) before the flip:"
last=$(look); echo "  $last"
echo
echo "$(date -u +%H:%M:%SZ) \$ gh pr ready $PR -R $REPO"
gh pr ready "$PR" -R "$REPO" 2>&1 | sed 's/^/  /'
end=$(( $(date +%s) + FOR )); reads=0
while [ "$(date +%s)" -lt "$end" ]; do
  now=$(look); reads=$((reads + 1))
  if [ "$now" != "$last" ]; then echo; echo "$(date -u +%H:%M:%SZ) the rollup changed (read $reads after the flip):"; echo "  $now"; last=$now; fi
  sleep 1
done
echo
echo "reads after the flip: $reads, over $FOR seconds"
