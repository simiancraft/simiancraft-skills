#!/usr/bin/env bash
# Focused tests for the change that starts Ready lanes beside the startup sweep and sizing.
# Run from the root of a checkout: bash focused-tests.sh
# The checkout's absolute path is printed as <checkout>.
here=$(pwd -P)
{
  echo "# focused tests"
  echo "# commit checked out: $(git rev-parse HEAD)"
  echo "# bun $(bun --version); captured $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "# the checkout's absolute path is printed as <checkout>"
  echo
  for file in \
    skills/burn-down-github-issues/loop.opening.test.ts \
    skills/fix-github-issue/lib/pool.test.ts \
    skills/burn-down-github-issues/lib/admission.test.ts \
    skills/burn-down-github-issues/loop.source.test.ts; do
    echo "\$ bun test $file"
    bun test "$file" 2>&1
    rc=$?
    echo "[exit $rc]"
    echo
  done
} | sed "s#$here#<checkout>#g"
