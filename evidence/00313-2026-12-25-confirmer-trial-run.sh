#!/usr/bin/env bash
# Reads each confirmer sheet RUNS times with each reader. One reply file per reading.
# usage: 00313-2026-12-25-confirmer-trial-run.sh <sheets dir> <replies dir> <runs> <reader>...
# A reader is `claude:<model>` or `codex:<model>`. Every reading is a new session in a new empty
# directory: claude with no tools and no settings, codex in a read-only sandbox with no saved session.
set -u
sheets=$1; replies=$2; runs=$3; shift 3
work=$(mktemp -d /tmp/ctrial-165-XXXXXX)
mkdir -p "$replies"
for reader in "$@"; do
  for sheet in "$sheets"/*.md; do
    cell=$(basename "$sheet" .md)
    for i in $(seq 1 "$runs"); do
      echo "$reader $cell $i $sheet"
    done
  done
done | xargs -P 8 -L 1 bash -c '
  reader=$0; cell=$1; i=$2; sheet=$3
  engine=${reader%%:*}; model=${reader#*:}
  dir=$(mktemp -d '"$work"'/r-XXXXXX)
  out='"$replies"'/"$cell.$engine.$i"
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
'
