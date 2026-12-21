#!/usr/bin/env bash
# two-runs-one-head.sh: read-only. For two commits of simiancraft/simiancraft-skills, prints the
# check suites GitHub lists on the commit, the workflow runs named with the check suite each one
# belongs to, and the commit's check runs with their suite. Every call is a GET through gh api.
# Needs gh and jq.
set -u
REPO=simiancraft/simiancraft-skills
echo "two-runs-one-head: check suites, workflow runs, and check runs of one commit"
gh --version | head -1
echo "captured: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
echo "Every call to GitHub below is a read (gh api GET)."
commit() { # commit <sha> <run id>...
  local sha=$1; shift
  echo; echo "##### commit $sha"
  echo "\$ gh api repos/$REPO/commits/$sha/check-suites"
  gh api "repos/$REPO/commits/$sha/check-suites" --jq '"total_count \(.total_count)", (.check_suites[] | "  suite \(.id)  app \(.app.slug)  status \(.status)  conclusion \(.conclusion)  latest_check_runs_count \(.latest_check_runs_count)  created \(.created_at)  updated \(.updated_at)")'
  for run in "$@"; do
    echo "\$ gh api repos/$REPO/actions/runs/$run"
    gh api "repos/$REPO/actions/runs/$run" --jq '"  run \(.id)  workflow \(.name)  event \(.event)  attempt \(.run_attempt)  check_suite_id \(.check_suite_id)  status \(.status)  conclusion \(.conclusion)  head \(.head_sha)  created \(.created_at)  updated \(.updated_at)"'
  done
  echo "\$ gh api repos/$REPO/commits/$sha/check-runs"
  gh api "repos/$REPO/commits/$sha/check-runs" --jq '"total_count \(.total_count)", (.check_runs[] | "  check run \(.name | tojson)  status \(.status)  conclusion \(.conclusion)  suite \(.check_suite.id)  started \(.started_at)  completed \(.completed_at)")'
  echo "\$ gh api repos/$REPO/commits/$sha/check-runs?filter=all"
  gh api "repos/$REPO/commits/$sha/check-runs?filter=all" --jq '"total_count \(.total_count)", (.check_runs[] | "  check run \(.name | tojson)  status \(.status)  conclusion \(.conclusion)  suite \(.check_suite.id)  started \(.started_at)  completed \(.completed_at)")'
}
commit db95248be95b269196c87d1a44a2a8b259587c6c 50728971399 50730342652
commit d721da88390b1044a714a9350e911e93a95329d9 50731458041
