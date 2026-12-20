#!/usr/bin/env bash
# Append files to the evidence branch with the calls given in references/evidence-locker.md,
# "Writing to the locker", "Every later artifact (append onto the tip)": blob, tree on base_tree,
# commit on the tip, then a non-forced ref move. The tree array carries every file of this append,
# so each artifact and its sidecar land in one commit.
# Arguments: <owner/repo> <directory of files to append> <label for the commit message>. Prints each call's returned SHA.
set -u
repo=repos/$1; dir=$2; label=$3
entries=''
for f in "$dir"/*; do
  artifact_path=evidence/$(basename "$f")
  blob=$(gh api "$repo/git/blobs" -f content="$(base64 -w0 < "$f")" -f encoding=base64 -q .sha)
  echo "blob    $blob  $artifact_path"
  entries="$entries${entries:+, }{ \"path\": \"$artifact_path\", \"mode\": \"100644\", \"type\": \"blob\", \"sha\": \"$blob\" }"
done
for attempt in 1 2 3 4 5; do
  tip=$(gh api "$repo/branches/__evidence_locker__" -q .commit.sha)
  base_tree=$(gh api "$repo/git/commits/$tip" -q .tree.sha)
  echo "tip     $tip (attempt $attempt)"
  echo "base    $base_tree"
  tree=$(gh api "$repo/git/trees" -q .sha --input - <<JSON
{ "base_tree": "$base_tree", "tree": [ $entries ] }
JSON
)
  echo "tree    $tree"
  commit=$(gh api "$repo/git/commits" -q .sha --input - <<JSON
{ "message": "evidence: $label ($(ls "$dir" | wc -l) files)", "tree": "$tree", "parents": ["$tip"] }
JSON
)
  echo "commit  $commit"
  if moved=$(gh api -X PATCH "$repo/git/refs/heads/__evidence_locker__" -f sha="$commit" -F force=false -q .object.sha 2>&1); then
    echo "ref     refs/heads/__evidence_locker__ -> $moved (force=false)"
    exit 0
  fi
  echo "ref     move refused: $(echo "$moved" | head -1); re-reading the tip"
done
exit 1
