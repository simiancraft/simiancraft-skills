#!/bin/bash
# 00314-2026-12-25-engine-trial-v2-run.sh <checkout> <scratch> <out-file> <logs-file> <offset> <case>...
# Runs 00314-2026-12-25-engine-trial-v2.ts and appends its output, with a header, to <out-file>, and
# each turn's log and answer file, as the turn wrote them, to <logs-file>. Paths are redacted by the
# script as <checkout>, <scratch>, and <home>; Codex session ids print as <session>.
set -u
checkout=$1; scratch=$2; out=$3; logs=$4; offset=$5; shift 5
here=$(cd "$(dirname "$0")" && pwd)
{
  echo "# engine trial of pull request 314, second version; paths are redacted as <checkout>, <scratch>, and <home>"
  echo "# checkout commit: $(git -C "$checkout" rev-parse HEAD)"
  echo "# date: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "# claude --version: $(claude --version 2>&1 | head -1)"
  echo "# codex --version: $(codex --version 2>&1 | head -1)"
  echo "# agy: $(command -v agy >/dev/null 2>&1 && echo present || echo 'not installed on this PATH; not run')"
  echo "# command: TRIAL_OFFSET=$offset bun 00314-2026-12-25-engine-trial-v2.ts <checkout> <scratch> $*"
  cd "$here" && TRIAL_OFFSET=$offset bun "$here/00314-2026-12-25-engine-trial-v2.ts" "$checkout" "$scratch" "$@" 2>&1
  echo "# exit of the trial script: $?"
  echo
} >> "$out"
{
  [ -s "$logs" ] || echo "# logs of the engine trial of pull request 314, second version: for each turn, the log the driver's runAgentOnce wrote, then the answer file the turn wrote; paths redacted as <checkout>, <scratch>, and <home>; Codex session ids replaced with <session>"
  for id in "$@"; do
    echo; echo "========== $id: the turn's log =========="
    cat "$scratch/$id/agent-log.txt" 2>/dev/null || echo "(no log)"
    echo; echo "---------- $id: the answer file ----------"
    cat "$scratch/$id/answer.txt" 2>/dev/null || echo "(none)"
  done
} | sed -E 's/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/<session>/g' >> "$logs"
