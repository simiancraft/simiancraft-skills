#!/usr/bin/env bash
# Focused tests for the change that starts Ready lanes beside the startup sweep and sizing: the four
# files of 00317-2026-12-25-focused-tests.sh, and lib/preflight.test.ts, whose stand-in placement the
# commit keeping claim-labelled cards out of the first batch changed.
# Run from the root of a checkout: env -u CLAUDECODE bash focused-tests-v2.sh
# (under an agent environment bun prints no line for a passing case).
# The checkout's absolute path is printed as <checkout>.
here=$(pwd -P)
{
  echo "# focused tests"
  echo "# commit checked out: $(git rev-parse HEAD); git status --porcelain prints $(git status --porcelain | wc -l) line(s)"
  echo "# bun $(bun --version); captured $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "# the checkout's absolute path is printed as <checkout>"
  echo
  for file in \
    skills/burn-down-github-issues/loop.opening.test.ts \
    skills/fix-github-issue/lib/pool.test.ts \
    skills/burn-down-github-issues/lib/admission.test.ts \
    skills/burn-down-github-issues/loop.source.test.ts \
    skills/burn-down-github-issues/lib/preflight.test.ts; do
    echo "\$ bun test $file"
    bun test "$file" 2>&1
    rc=$?
    echo "[exit $rc]"
    echo
  done
} | sed "s#$here#<checkout>#g"
