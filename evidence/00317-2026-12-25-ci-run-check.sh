#!/usr/bin/env bash
# What one run of the pipeline's deciding command checked out and what it reported, read from the
# run's own log, and whether every case a focused transcript lists as passing is in that log as
# passing.
#
#   00317-2026-12-25-ci-run-check.sh <run id> <head commit> <focused transcript>
#
# Run from a clone that holds the head commit. Needs gh (signed in) and GH_REPO set to the
# repository, or a clone whose default remote is the repository.
set -u
run=$1; head=$(git rev-parse "$2"); focused=$3
repo=${GH_REPO:-$(gh repo view --json nameWithOwner -q .nameWithOwner)}
log=$(mktemp); gh run view "$run" -R "$repo" --log > "$log"
echo "# run $run of $repo, from its log"
echo "# captured $(date -u +%Y-%m-%dT%H:%M:%SZ)"
echo
echo "\$ gh run view $run --json event,status,conclusion,headSha,createdAt,workflowName"
gh run view "$run" -R "$repo" --json event,status,conclusion,headSha,createdAt,workflowName
echo
echo "\$ gh run view $run --json jobs    # each step and how it ended"
gh run view "$run" -R "$repo" --json jobs --jq '.jobs[] | .name as $j | .steps[] | "\($j) / \(.name): \(.conclusion)"'
echo
echo "# lines of the log: the checkout, the bun version, the command, and its totals"
grep -E 'HEAD is now at|bun-version:|\[group\]Run bun run gate|Checked [0-9]+ files|[0-9]+ pass$|[0-9]+ fail$|Ran [0-9]+ tests' "$log" | sed -E 's/^[^\t]*\t[^\t]*\t\S+ //' | sed 's/^/    | /'
merge=$(grep -oE 'HEAD is now at [0-9a-f]+' "$log" | head -n 1 | awk '{print $5}')
echo
echo "\$ gh api repos/$repo/git/commits/<the commit the run checked out>    # resolved from $merge"
full=$(gh api "repos/$repo/commits/$merge" --jq .sha)
gh api "repos/$repo/git/commits/$full" --jq '"commit \(.sha)\n  tree \(.tree.sha)\n  parents \([.parents[].sha] | join(" "))"'
echo "\$ git rev-parse $head^{tree}"
git rev-parse "$head^{tree}"
[ "$(gh api "repos/$repo/git/commits/$full" --jq .tree.sha)" = "$(git rev-parse "$head^{tree}")" ] && echo "the run's tree is the head's own tree" || echo "the run's tree DIFFERS from the head's tree"
echo
echo "# (pass), (fail), and (skip) lines in the log: $(grep -c '(pass)' "$log"), $(grep -c '(fail)' "$log"), $(grep -c '(skip)' "$log")"
total=0; found=0
while IFS= read -r line; do
  name=$(printf '%s' "$line" | sed -E 's/^\(pass\) //; s/ \[[0-9.]+m?s\]$//')
  total=$((total + 1))
  if grep -F -- "(pass) $name" "$log" > /dev/null; then found=$((found + 1)); else echo "    not in the log as passing: $name"; fi
done < <(grep '^(pass) ' "$focused")
echo "# cases the focused transcript lists as passing: $total; in the run's log as passing: $found"
rm -f "$log"
