#!/bin/bash
# For the two edits the focused tests let through (m06 and m07 of 00123-2026-12-25-mutants.ts), put
# each edit in place in a scratch checkout of the head, run 00123-2026-12-25-helper-probe.ts, and
# print how its output differs from the unedited run. Commit ids of the probe's temporary
# repository change from run to run, so every 40-character id prints as <commit>.
#
#   bash 00123-2026-12-25-passed-edits.sh <directory holding the scripts>   (from the scratch checkout's root)
set -u
scripts=$1; f=skills/fix-github-issue/lib/skill-commit.ts
norm() { sed -E 's/[0-9a-f]{40}/<commit>/g'; }
probe() { bun "$scripts/00123-2026-12-25-helper-probe.ts" 2>&1 | norm; }
unedited=$(mktemp); probe > "$unedited"
edit() { # id, python expression pair
  python3 - "$f" "$2" "$3" <<'PY'
import sys
p, a, b = sys.argv[1:4]
s = open(p).read(); assert s.count(a) == 1, s.count(a); open(p, 'w').write(s.replace(a, b))
PY
  echo "== $1"; out=$(mktemp); probe > "$out"; /usr/bin/git checkout -- "$f"
  echo "lines that differ from the unedited run: $(diff "$unedited" "$out" | grep -c '^[<>]')"
  echo "of those, lines that carry an answer: $(diff "$unedited" "$out" | grep '^[<>]' | grep -c 'answered:')"
  diff "$unedited" "$out" | grep '^[<>@0-9]' | head -60
}
edit "m06, a failing git command is run four times" \
  "    const run = Bun.spawnSync(['git', ...args], { cwd, stdout: 'pipe', stderr: 'pipe' });" \
  "    let run = Bun.spawnSync(['git', ...args], { cwd, stdout: 'pipe', stderr: 'pipe' });
    for (let i = 0; i < 3 && run.exitCode !== 0; i++)
      run = Bun.spawnSync(['git', ...args], { cwd, stdout: 'pipe', stderr: 'pipe' });"
edit "m07, tracked files are listed without --error-unmatch" \
  "['ls-files', '--error-unmatch', '--', '.']" "['ls-files', '--', '.']"
echo "tracked files afterwards: $(/usr/bin/git status --porcelain -- skills | wc -l) changed"
