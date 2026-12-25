#!/bin/bash
# For the edits the focused tests let through. First the two that are not about the environment (m06 and m07 of 00123-2026-12-25-mutants-v2.ts; m06 follows the helper's text at 0fbdbac), put
# each edit in place in a scratch checkout of the head, run 00123-2026-12-25-helper-probe.ts, and
# print how its output differs from the unedited run. Commit ids of the probe's temporary
# repository change from run to run, so every 40-character id prints as <commit>.
#
#   bash 00123-2026-12-25-passed-edits-v2.sh <directory holding the scripts>   (from the scratch checkout's root)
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
  "    const run = Bun.spawnSync(['git', ...args], {
      cwd,
      env: discoveryEnv(),
      stdout: 'pipe',
      stderr: 'pipe',
    });" \
  "    const options = { cwd, env: discoveryEnv(), stdout: 'pipe', stderr: 'pipe' } as const;
    let run = Bun.spawnSync(['git', ...args], options);
    for (let i = 0; i < 3 && run.exitCode !== 0; i++) run = Bun.spawnSync(['git', ...args], options);"
edit "m07, tracked files are listed without --error-unmatch" \
  "['ls-files', '--error-unmatch', '--', '.']" "['ls-files', '--', '.']"
# The twelve edits to the environment handed to git that the focused tests let through (m22 to m26,
# m29, m30, and m32 to m36): each is put in place, 00123-2026-12-25-environment-probe.ts is run, and
# the rows whose answers differ from the unedited run are printed.
envprobe() { bun "$scripts/00123-2026-12-25-environment-probe.ts" 2>&1; }
envbase=$(mktemp); envprobe > "$envbase"
echo "== the environment probe, unedited: $(tail -n 2 "$envbase" | head -n 1)"
envedit() { # label, text to find, replacement
  python3 - "$f" "$2" "$3" <<'PY'
import sys
p, a, b = sys.argv[1:4]
s = open(p).read(); assert s.count(a) == 1, s.count(a); open(p, 'w').write(s.replace(a, b))
PY
  out=$(mktemp); envprobe > "$out"; /usr/bin/git checkout -- "$f"
  n=$(diff "$envbase" "$out" | grep -c '^>.*\(outside git\|tracked\):')
  echo "== $1: $n answers differ from the unedited run"
  awk 'NR==FNR { base[FNR] = $0; next } /^row / { row = $0 } base[FNR] != $0 && /outside git:|tracked:/ { print "   " row; print "   " $0 }' "$envbase" "$out"
}
envedit "m22, GIT_CEILING_DIRECTORIES is removed as well" "  'GIT_COMMON_DIR',
" "  'GIT_COMMON_DIR',
  'GIT_CEILING_DIRECTORIES',
"
envedit "m23, the two names that carry -c configuration are removed as well" "  'GIT_COMMON_DIR',
" "  'GIT_COMMON_DIR',
  'GIT_CONFIG_PARAMETERS',
  'GIT_CONFIG_COUNT',
"
for name in GIT_ALTERNATE_OBJECT_DIRECTORIES:m24 GIT_CONFIG:m25 GIT_OBJECT_DIRECTORY:m26 GIT_IMPLICIT_WORK_TREE:m29 GIT_GRAFT_FILE:m30 GIT_NO_REPLACE_OBJECTS:m32 GIT_REPLACE_REF_BASE:m33 GIT_PREFIX:m34 GIT_SHALLOW_FILE:m35 GIT_COMMON_DIR:m36; do
  envedit "${name##*:}, ${name%%:*} is left in the environment" "  '${name%%:*}',
" ""
done
echo "tracked files afterwards: $(/usr/bin/git status --porcelain -- skills | wc -l) changed"
