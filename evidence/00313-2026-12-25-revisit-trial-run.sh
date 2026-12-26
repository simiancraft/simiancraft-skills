#!/usr/bin/env bash
# Reads sheets. One reply file per reading.
# usage: 00313-2026-12-25-revisit-trial-run.sh <jobs file> <replies dir> [<parallel>]
# A line of the jobs file is `<reader> <cell> <run> <sheet path>`; a reader is `claude:<model>` or
# `codex:<model>`. Every reading is a new session in a new empty directory: claude with no tools
# and no settings, codex in a read-only sandbox with no saved session. A reading whose reply file
# already exists and is not empty is skipped, so an interrupted run can be resumed.
set -u
jobs=$1; replies=$2; parallel=${3:-10}
work=$(mktemp -d /tmp/trial3-165-XXXXXX)
mkdir -p "$replies"
xargs -P "$parallel" -L 1 bash -c '
  reader=$0; cell=$1; i=$2; sheet=$3
  engine=${reader%%:*}; model=${reader#*:}
  out='"$replies"'/"$cell.$engine.$i"
  if [ -s "$out.json" ] || [ -s "$out.txt" ]; then echo "$cell $reader $i kept"; exit 0; fi
  dir=$(mktemp -d '"$work"'/r-XXXXXX)
  cd "$dir" || exit 1
  if [ "$engine" = claude ]; then
    claude -p --safe-mode --setting-sources "" --tools "" --model "$model" \
      --no-session-persistence --output-format json < "$sheet" > "$out.json" 2> "$out.err"
    rc=$?
  else
    codex exec --skip-git-repo-check --ephemeral --sandbox read-only -C "$dir" --model "$model" \
      -o "$out.txt" - < "$sheet" > /dev/null 2> "$out.err"
    rc=$?
  fi
  echo "$cell $reader $i exit $rc"
' < "$jobs"
