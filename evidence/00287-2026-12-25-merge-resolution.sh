#!/usr/bin/env bash
# merge-resolution.sh <checkout>
#
# What the two merges of main on this branch changed by hand. For each merge commit it prints
# `git show --remerge-diff`: the difference between the merge as committed and the merge git
# makes by itself from the same two parents, conflict markers included. An empty difference means
# the commit is exactly git's own merge. Then, for each test file the change touches, it counts
# the test and describe titles at the merge base, at each parent, and at the merge, and lists
# any title a parent holds that the merge does not. Read-only; needs bash, git 2.36 or later, and
# python3. The checkout must hold the commits named below.
set -u
[ $# -eq 1 ] || { echo "usage: merge-resolution.sh <checkout>" >&2; exit 2; }
CHECKOUT=$(cd "$1" && pwd -P)
g() { git -C "$CHECKOUT" "$@"; }
FILES='skills/fix-github-issue/lib/pipeline.checks.test.ts skills/fix-github-issue/lib/land.test.ts skills/burn-down-github-issues/lib/pressure.test.ts skills/burn-down-github-issues/lib/world-sweep.test.ts'
{
echo "merge-resolution: the hand-made part of each merge of main on this branch"
echo "checkout commit: $(g rev-parse HEAD)"
g --version
echo
echo "merges between the last commit of main the branch was cut from and the head, oldest first:"
g log --merges --reverse --format='  %H  parents %P%n    %s' 16a2cc66261e8b420820f2e296e1b5adbe6a5a97..HEAD --first-parent
for merge in $(g log --merges --reverse --format=%H 16a2cc66261e8b420820f2e296e1b5adbe6a5a97..HEAD --first-parent); do
  p1=$(g rev-parse "$merge^1"); p2=$(g rev-parse "$merge^2"); base=$(g merge-base "$p1" "$p2")
  echo
  echo "=================================================================================="
  echo "merge $merge"
  echo "  first parent (the branch) $p1"
  echo "  second parent (main)      $p2"
  echo "  merge base                $base"
  echo
  echo "\$ git show --remerge-diff --format= $merge"
  out=$(g show --remerge-diff --format= "$merge")
  if [ -z "$out" ]; then echo "(no output: the commit is git's own merge of its two parents)"; else echo "$out"; fi
  echo
  echo "\$ git show --remerge-diff --format= --shortstat $merge"
  g show --remerge-diff --format= --shortstat "$merge"
  echo
  echo "test and describe titles, by file (base / branch parent / main parent / merge):"
  for f in $FILES; do
    python3 - "$CHECKOUT" "$f" "$base" "$p1" "$p2" "$merge" <<'PY'
import re, subprocess, sys
from collections import Counter
root, path, base, p1, p2, merge = sys.argv[1:]
def titles(commit):
    r = subprocess.run(['git', '-C', root, 'show', f'{commit}:{path}'], capture_output=True, text=True)
    if r.returncode != 0:
        return Counter()
    found = re.findall(r"""^\s*(?:it|test|describe)(?:\.\w+)?\(\s*(['"`])(.*?)\1\s*,""", r.stdout, re.M)
    return Counter(t for _, t in found)
b, a, m, g = titles(base), titles(p1), titles(p2), titles(merge)
n = lambda c: sum(c.values())
print(f"  {path}: {n(b)} / {n(a)} / {n(m)} / {n(g)}")
lost = (a | m) - g
print(f"    titles a parent holds that the merge does not: {n(lost)}" + ''.join(f"\n      - {t}" for t in lost))
print(f"    titles in the merge that neither parent holds: {n(g - (a | m))}")
print(f"    merge count equals branch + main - base: {n(g) == n(a) + n(m) - n(b)}")
PY
  done
done
echo
echo "=================================================================================="
echo "the commit after the merges:"
echo "\$ git show --stat --format='%H%n%s' HEAD"
g show --stat --format='%H%n%s' HEAD
echo
echo "production files that differ between the second merge and the head (git diff --stat a9861ad HEAD -- . ':(exclude)*.test.ts'):"
g diff --stat a9861ad8 HEAD -- . ':(exclude)*.test.ts'
echo "(end; an empty list above means the last commit changed test files only)"
} 2>&1 | sed -e "s#$CHECKOUT#<checkout>#g"
