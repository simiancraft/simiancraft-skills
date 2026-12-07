#!/bin/sh
# Snapshot the whole working tree (tracked, staged, and untracked; nothing ignored) as a commit at
# refs/unslop/<name>, and print its SHA. Writes neither the index nor the working tree, and does
# not use the stash. Needs one existing commit. Refuses to replace a `before`, which belongs to a
# pass that has not finished: give this pass a prefix (snap.sh p2/before).
#
# Usage: snap.sh <name> [message]
set -eu

name=${1:?usage: snap.sh <name> [message]}
ref=refs/unslop/$name
git check-ref-format "$ref"
case $name in
  before | */before)
    if git rev-parse -q --verify "$ref" >/dev/null; then
      echo "snap.sh: $ref exists; an earlier pass left it. Use a prefix: snap.sh <pass>/before" >&2
      exit 1
    fi
    ;;
esac
index=$(git rev-parse --git-dir)/unslop-index.$$

rm -f "$index"
cp "$(git rev-parse --git-path index)" "$index" 2>/dev/null || true
GIT_INDEX_FILE=$index git add -A
tree=$(GIT_INDEX_FILE=$index git write-tree)
rm -f "$index"

# A snapshot of the same name chains onto the last one, so `git log refs/unslop/kept` lists every
# kept step; an unchanged tree keeps its commit, so the receipt is stable.
parent=HEAD
if last=$(git rev-parse -q --verify "$ref"); then
  if [ "$(git rev-parse "$last^{tree}")" = "$tree" ]; then
    echo "$last"
    exit 0
  fi
  parent=$last
fi

commit=$(git commit-tree "$tree" -p "$parent" -m "${2:-unslop: $name}")
git update-ref "$ref" "$commit"
echo "$commit"
