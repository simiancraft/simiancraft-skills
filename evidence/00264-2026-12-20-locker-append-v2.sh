#!/usr/bin/env bash
# Append files to the evidence branch with the calls given in references/evidence-locker.md,
# "Writing to the locker", "Every later artifact (append onto the tip)": blob, two reads (the
# branch tip, then that commit's tree), tree on base_tree, commit on the tip, then a non-forced ref
# move. The tree array carries every file of this append, so one append makes one blob call per
# file and five further calls. Each call's request line and status are taken from gh's own request
# log (GH_DEBUG=api), of which nothing else is kept.
# Arguments: <owner/repo> <directory of files to append> <label for the commit message>.
set -u
repo=repos/$1; dir=$2; label=$3
calls=$(mktemp)
api() {
  local dbg rc; dbg=$(mktemp)
  GH_DEBUG=api gh api "$@" 2>"$dbg"; rc=$?
  echo "$(grep -m1 -E '^> (GET|POST|PATCH|PUT|DELETE) ' "$dbg" | awk '{print $2, $3}') -> $(grep -m1 -E '^< HTTP' "$dbg" | awk '{print $3}')" >> "$calls"
  rm -f "$dbg"; return $rc
}
finish() {
  echo
  echo "calls made, in order (method, path, status):"
  sed 's/^/  /' "$calls"
  echo "calls: $(wc -l < "$calls"); reads (GET): $(grep -c '^GET ' "$calls"); writes (POST or PATCH): $(grep -c -E '^(POST|PATCH) ' "$calls"); files: $(ls "$dir" | wc -l)"
  rm -f "$calls"
}
entries=''
for f in "$dir"/*; do
  artifact_path=evidence/$(basename "$f")
  blob=$(api "$repo/git/blobs" -f content="$(base64 -w0 < "$f")" -f encoding=base64 -q .sha)
  echo "blob    $blob  $artifact_path"
  entries="$entries${entries:+, }{ \"path\": \"$artifact_path\", \"mode\": \"100644\", \"type\": \"blob\", \"sha\": \"$blob\" }"
done
for attempt in 1 2 3 4 5; do
  tip=$(api "$repo/branches/__evidence_locker__" -q .commit.sha)
  base_tree=$(api "$repo/git/commits/$tip" -q .tree.sha)
  echo "tip     $tip (attempt $attempt)"
  echo "base    $base_tree"
  tree=$(api "$repo/git/trees" -q .sha --input - <<JSON
{ "base_tree": "$base_tree", "tree": [ $entries ] }
JSON
)
  echo "tree    $tree"
  commit=$(api "$repo/git/commits" -q .sha --input - <<JSON
{ "message": "evidence: $label ($(ls "$dir" | wc -l) files)", "tree": "$tree", "parents": ["$tip"] }
JSON
)
  echo "commit  $commit"
  if moved=$(api -X PATCH "$repo/git/refs/heads/__evidence_locker__" -f sha="$commit" -F force=false -q .object.sha); then
    echo "ref     refs/heads/__evidence_locker__ -> $moved (force=false)"
    finish; exit 0
  fi
  echo "ref     move refused; re-reading the tip"
done
finish; exit 1
