#!/bin/bash
# run.sh <checkout> <scratch> <out-file> <offset> <case>...
# Runs the engine trial and appends its output, with a header, to <out-file>. Paths are redacted by the script.
set -u
checkout=$1; scratch=$2; out=$3; offset=$4; shift 4
here=$(cd "$(dirname "$0")" && pwd)
{
  echo "# engine trial of pull request 314; paths are redacted as <checkout>, <scratch>, and <home>"
  echo "# checkout commit: $(git -C "$checkout" rev-parse HEAD)"
  echo "# date: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "# claude --version: $(claude --version 2>&1 | head -1)"
  echo "# codex --version: $(codex --version 2>&1 | head -1)"
  echo "# agy: $(command -v agy >/dev/null 2>&1 && echo present || echo 'not installed on this PATH; not run')"
  echo "# command: TRIAL_OFFSET=$offset bun 00314-2026-12-25-engine-trial.ts <checkout> <scratch> $*"
  cd "$here" && TRIAL_OFFSET=$offset bun "$here/00314-2026-12-25-engine-trial.ts" "$checkout" "$scratch" "$@" 2>&1
  echo "# exit of the trial script: $?"
  echo
} >> "$out"
