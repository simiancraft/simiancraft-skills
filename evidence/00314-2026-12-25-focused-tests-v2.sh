#!/usr/bin/env bash
# Focused tests for the CI environment entry (pull request 314).
# Usage: 00314-2026-12-25-focused-tests-v2.sh <checkout>
# The second version: the same commands as 00314-2026-12-25-focused-tests.sh, then the four whole
# files five more times, to show the totals do not vary from run to run.
# Runs in <checkout>, which must have had `bun install --frozen-lockfile`.
# CLAUDECODE is unset for each run so bun prints one line per test.
# The checkout's absolute path is printed as <checkout> and the home directory as <home>.
set -u
checkout=$(cd "$1" && pwd -P)
cd "$checkout" || exit 2

run() {
  echo
  echo "\$ $1"
  bash -c "env -u CLAUDECODE $1" 2>&1
  rc=$?
  echo "rc=$rc"
}

{
  echo "commit: $(git rev-parse HEAD)"
  echo "tree state: $(git status --porcelain | wc -l) changed or untracked paths"
  echo "bun: $(bun --version)"
  echo "date: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "paths: the checkout is shown as <checkout>, the home directory as <home>"

  run "bun test skills/fix-github-issue/lib/work-lanes.test.ts -t \"CI job's environment\""
  run "bun test skills/fix-github-issue/lib/resume.test.ts -t \"names no CI environment\""
  run "bun test skills/fix-github-issue/lib/review-freshness.test.ts -t \"environment\""
  run "bun test skills/burn-down-github-issues/lib/pressure.test.ts -t \"configured CI environment\""
  run "bun test skills/fix-github-issue/lib/work-lanes.test.ts -t \"prove.md requires the deciding run record\""
  echo
  echo "# the four whole files; per-test lines are cut, the totals are kept"
  echo "\$ bun test skills/fix-github-issue/lib/work-lanes.test.ts skills/fix-github-issue/lib/resume.test.ts skills/fix-github-issue/lib/review-freshness.test.ts skills/burn-down-github-issues/lib/pressure.test.ts"
  env -u CLAUDECODE bun test skills/fix-github-issue/lib/work-lanes.test.ts skills/fix-github-issue/lib/resume.test.ts skills/fix-github-issue/lib/review-freshness.test.ts skills/burn-down-github-issues/lib/pressure.test.ts >"${TMPDIR:-/tmp}/focused-164-whole.$$" 2>&1
  rc=$?
  grep -E '^\(fail\)|^ *[0-9]+ (pass|fail|skip)|expect\(\) calls|^Ran ' "${TMPDIR:-/tmp}/focused-164-whole.$$"
  rm -f "${TMPDIR:-/tmp}/focused-164-whole.$$"
  echo "rc=$rc"
  echo
  echo "# the same four files, five more runs; one line a run"
  for n in 1 2 3 4 5; do
    env -u CLAUDECODE bun test skills/fix-github-issue/lib/work-lanes.test.ts skills/fix-github-issue/lib/resume.test.ts skills/fix-github-issue/lib/review-freshness.test.ts skills/burn-down-github-issues/lib/pressure.test.ts >"${TMPDIR:-/tmp}/focused-164-repeat.$$" 2>&1
    rc=$?
    echo "run $n: rc=$rc; $(grep -E '^ *[0-9]+ (pass|fail)' "${TMPDIR:-/tmp}/focused-164-repeat.$$" | tr -s ' ' | tr '\n' ';')"
    rm -f "${TMPDIR:-/tmp}/focused-164-repeat.$$"
  done
} | sed -e "s#$checkout#<checkout>#g" -e "s#$HOME#<home>#g"
