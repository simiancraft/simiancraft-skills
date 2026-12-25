#!/usr/bin/env bash
# Reads each sheet RUNS times with each reader. One reply file per reading.
# usage: trial-run.sh <sheets dir> <replies dir> <runs> <reader>...
set -u
sheets=$1; replies=$2; runs=$3; shift 3
work=$(mktemp -d /tmp/trial-165-XXXXXX)
mkdir -p "$replies"
for reader in "$@"; do
  for sheet in "$sheets"/*.md; do
    cell=$(basename "$sheet" .md)
    for i in $(seq 1 "$runs"); do
      echo "$reader $cell $i $sheet"
    done
  done
done | xargs -P 12 -L 1 bash -c '
  reader=$0; cell=$1; i=$2; sheet=$3
  dir=$(mktemp -d '"$work"'/r-XXXXXX)
  cd "$dir" && claude -p --safe-mode --setting-sources "" --tools "" --model "$reader" \
    --no-session-persistence --output-format json < "$sheet" \
    > '"$replies"'/"$cell.$reader.$i.json" 2> '"$replies"'/"$cell.$reader.$i.err"
  echo "$cell $reader $i exit $?"
'
