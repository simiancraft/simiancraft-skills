#!/usr/bin/env bash
# Reads every sheet in <sheets dir> <runs> times per reader and stores each reply whole.
#   trial-run.sh <sheets dir> <replies dir> <runs> <reader> [<reader> ...]
# Each reading starts in a new empty directory, with no tools, no settings, and no stored session.
set -u
sheets=$1; replies=$2; runs=$3; shift 3
mkdir -p "$replies"
one() {
  sheet=$1; reader=$2; n=$3; replies=$4
  name=$(basename "$sheet" .txt)
  dir=$(mktemp -d /tmp/trial-88-read-XXXXXX)
  ( cd "$dir" && claude -p --safe-mode --setting-sources "" --tools "" --model "$reader" \
      --no-session-persistence --output-format json "$(cat "$sheet")" < /dev/null \
      > "$replies/$name--$reader--$n.json" 2> "$replies/$name--$reader--$n.err" )
  rmdir "$dir" 2>/dev/null
}
export -f one
for reader in "$@"; do
  for sheet in "$sheets"/*.txt; do
    for n in $(seq 1 "$runs"); do
      printf '%s\t%s\t%s\t%s\n' "$sheet" "$reader" "$n" "$replies"
    done
  done
done | xargs -P 9 -L 1 bash -c 'one "$0" "$1" "$2" "$3"'
echo "readings stored: $(ls "$replies"/*.json | wc -l)"
