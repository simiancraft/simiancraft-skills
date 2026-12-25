#!/usr/bin/env bash
# ci-run-receipt.sh <repository> <pull request> <run id> <checkout holding the head>
#
# Read-only. Prints what a finished CI run of a pull request ran and on what: the run and its job
# as GitHub reports them, the lines of the run's log that name the commit checked out, the commands
# run, and the totals; and the tree of the merge commit CI checked out beside the tree of the head.
# Needs bash, gh, jq, and git.
set -u
[ $# -eq 4 ] || { echo "usage: ci-run-receipt.sh <repository> <pull request> <run id> <checkout>" >&2; exit 2; }
REPO=$1; PR=$2; RUN=$3; CHECKOUT=$4
echo "ci-run-receipt: $REPO pull request $PR, run $RUN"
gh --version | head -1
echo "read: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
echo
echo "\$ gh run view $RUN -R $REPO --json databaseId,workflowName,event,attempt,status,conclusion,headSha,headBranch,createdAt,updatedAt,url,jobs"
gh run view "$RUN" -R "$REPO" --json databaseId,workflowName,event,attempt,status,conclusion,headSha,headBranch,createdAt,updatedAt,url,jobs \
  --jq '{databaseId, workflowName, event, attempt, status, conclusion, headSha, headBranch, createdAt, updatedAt, url, jobs: [.jobs[] | {name, databaseId, status, conclusion, startedAt, completedAt, steps: [.steps[] | "\(.name): \(.conclusion)"]}]}' 2>/dev/null | jq .
echo
echo "\$ gh run view $RUN -R $REPO --log   (the lines that name the checkout, the commands, and the totals; $(gh run view "$RUN" -R "$REPO" --log 2>/dev/null | wc -l) lines in all)"
gh run view "$RUN" -R "$REPO" --log 2>/dev/null | sed -e 's/\x1b\[[0-9;]*m//g' -e 's/\xef\xbb\xbf//g' \
  | grep -E 'git checkout --progress|HEAD is now at|Run bun install --frozen-lockfile|Run bun run gate|\$ biome ci|\$ tsc|Checked [0-9]+ files|^.*\s[0-9]+ pass$|^.*\s[0-9]+ fail$|Ran [0-9]+ tests across|bun test v' | cut -f2- 
echo
merge=$(echo "$(gh run view "$RUN" -R "$REPO" --log 2>/dev/null | grep -o 'HEAD is now at [0-9a-f]*' | head -1 | awk '{print $5}')")
echo "the commit CI checked out, by the short name in its log: $merge"
echo "\$ gh api repos/$REPO/commits/$merge --jq '{sha, tree: .commit.tree.sha, parents: [.parents[].sha]}'"
gh api "repos/$REPO/commits/$merge" --jq '{sha, tree: .commit.tree.sha, parents: [.parents[].sha]}' | jq .
echo "\$ git rev-parse '$(git -C "$CHECKOUT" rev-parse HEAD)^{tree}'"
git -C "$CHECKOUT" rev-parse 'HEAD^{tree}'
echo
echo "\$ gh pr view $PR -R $REPO --json headRefOid,isDraft,mergeable,mergeStateStatus,statusCheckRollup"
gh pr view "$PR" -R "$REPO" --json headRefOid,isDraft,mergeable,mergeStateStatus,statusCheckRollup --jq '{headRefOid, isDraft, mergeable, mergeStateStatus, statusCheckRollup: [.statusCheckRollup[] | {name, status, conclusion, startedAt, completedAt, detailsUrl}]}' 2>/dev/null | jq .
