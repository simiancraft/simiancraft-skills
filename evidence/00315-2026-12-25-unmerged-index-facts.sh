#!/usr/bin/env bash
# unmerged-index-facts.sh : what git itself does with an index that holds an unresolved merge, in a
# throwaway repository under the system temporary directory. Paths are printed as <tmp>.
set -u
tmp=$(mktemp -d /tmp/proof-149-unmerged-XXXXXX)
g() { git -c user.name=probe -c user.email=probe@example.invalid -c commit.gpgsign=false "$@"; }
show() { echo "\$ $1"; shift; "$@" 2>&1 | sed "s#$tmp#<tmp>#g"; echo "[exit ${PIPESTATUS[0]}]"; }
echo "# git $(git --version | cut -d' ' -f3)"
cd "$tmp" && g init -q -b main . && echo base > a.txt && g add a.txt && g commit -q -m base
g checkout -q -b other && echo other > a.txt && g commit -q -am other
g checkout -q main && echo ours > a.txt && g commit -q -am ours
g merge -q other >/dev/null 2>&1
show "git status --porcelain" g status --porcelain
show "git ls-files --unmerged | cut -f1 | cut -d' ' -f1,3   (mode and stage of each entry)" bash -c "git ls-files --unmerged | cut -f1 | cut -d' ' -f1,3"
show "git write-tree" g write-tree
show "git stash" g stash
show "git stash create" g stash create
echo "# after: git status --porcelain"
g status --porcelain
