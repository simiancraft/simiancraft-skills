#!/usr/bin/env bash
# capture-tests.sh <checkout of the head> <checkout of the commit before> <out directory>
# Three transcripts: the `reconcile at a loop start` tests at the head; the whole test file five
# times at the head; the head's test file over the earlier commit's lane.ts. Checkout paths are
# printed as <checkout>.
set -u
head=$1 prev=$2 out=$3
file=skills/fix-github-issue/lib/lane-work.test.ts
hdr() { echo "# checkout HEAD: $(git -C "$1" rev-parse HEAD); lane.ts blob $(git -C "$1" hash-object "$1/skills/fix-github-issue/lib/lane.ts"); test file blob $(git -C "$1" hash-object "$1/$file")"; echo "# git $(git --version | cut -d' ' -f3), bun $(bun --version), $(uname -sr)"; }
{
  hdr "$head"
  echo "\$ cd skills/fix-github-issue && bun test lib/lane-work.test.ts -t 'reconcile at a loop start'"
  (cd "$head/skills/fix-github-issue" && NO_COLOR=1 bun test lib/lane-work.test.ts -t 'reconcile at a loop start' 2>&1 | grep -v '^(skip)'; echo "[exit ${PIPESTATUS[0]}]")
} | sed "s#$head#<checkout>#g" > "$out/reconcile-tests-head.raw"
{
  hdr "$head"
  for i in 1 2 3 4 5; do
    echo "\$ cd skills/fix-github-issue && bun test lib/lane-work.test.ts   # run $i"
    (cd "$head/skills/fix-github-issue" && NO_COLOR=1 bun test lib/lane-work.test.ts 2>&1 | grep -E '^\(fail\)|^ *[0-9]+ (pass|fail|skip)|^Ran '; echo "[exit ${PIPESTATUS[0]}]")
  done
} | sed "s#$head#<checkout>#g" > "$out/repeat-runs-head.raw"
{
  git -C "$prev" show "$(git -C "$head" rev-parse HEAD):$file" > "$prev/$file"
  hdr "$prev"
  echo "# the test file is the head's ($(git -C "$head" rev-parse HEAD)); lane.ts and every other file are this checkout's"
  echo "\$ cd skills/fix-github-issue && bun test lib/lane-work.test.ts -t 'reconcile at a loop start'"
  (cd "$prev/skills/fix-github-issue" && NO_COLOR=1 bun test lib/lane-work.test.ts -t 'reconcile at a loop start' 2>&1 | grep -v '^(skip)'; echo "[exit ${PIPESTATUS[0]}]")
  git -C "$prev" checkout -q -- "$file"
  echo "# test file put back: $(git -C "$prev" status --porcelain | wc -l) path(s) differ from the commit"
} | sed "s#$prev#<checkout>#g" > "$out/reconcile-tests-over-prev.raw"
