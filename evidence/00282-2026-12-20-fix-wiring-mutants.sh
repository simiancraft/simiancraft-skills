#!/usr/bin/env bash
# fix-wiring-mutants.sh <scratch-checkout> <land-e2e.sh>
#
# Two rewrites of the `--land` block in skills/fix-github-issue/fix.ts, each of which undoes one
# thing the change wires up. For each: the repository's gate (`bun run gate`) and the offline
# end-to-end run (land-e2e.sh) are run on the rewritten checkout, then fix.ts is put back with
# `git checkout`. Needs `bun install --frozen-lockfile` in the scratch checkout first. Use a
# checkout you can throw away. The checkout path prints as <checkout>.
set -u
[ $# -eq 2 ] || { echo "usage: fix-wiring-mutants.sh <scratch-checkout> <land-e2e.sh>" >&2; exit 2; }
CHECKOUT=$(cd "$1" && pwd -P); E2E=$(cd "$(dirname "$2")" && pwd -P)/$(basename "$2")
FILE=skills/fix-github-issue/fix.ts
cd "$CHECKOUT" || exit 2
[ -z "$(git status --porcelain)" ] || { echo "the scratch checkout is not clean" >&2; exit 2; }

mutate() { # mutate <id>: rewrite fix.ts in place
  python3 - "$1" "$FILE" <<'PY'
import sys
mutant, path = sys.argv[1], sys.argv[2]
source = open(path).read()
if mutant == 'F1':
    # The config's ceiling is passed to landBlocker, so --max-points is not heard by it.
    find = "    parkedAt,\n    MAX_POINTS,\n  );"
    replace = "    parkedAt,\n    CONFIG.maxPoints,\n  );"
    assert source.count(find) == 1
    source = source.replace(find, replace)
else:
    # The refusal is acted on only after both labels are lifted (the order before this change).
    block = "  if (blocker) {\n    console.error(`--land refuses #${ISSUE_NUMBER}: ${blocker}`);\n    process.exit(1);\n  }\n"
    anchor = "  issue.labels = issue.labels.filter((l) => l.name !== 'loop/parked');\n}\n"
    assert source.count(block) == 1 and source.count(anchor) == 1
    source = source.replace(block, "")
    source = source.replace(anchor, anchor[:-2] + block + "}\n")
open(path, 'w').write(source)
PY
}

{
echo "fix-wiring-mutants at $(git rev-parse HEAD)"
for id in F1 F2; do
  case $id in
    F1) what='landBlocker is given the config ceiling, not the --max-points one' ;;
    F2) what='the refusal is acted on after the two labels are lifted' ;;
  esac
  echo; echo "=== $id: $what"
  mutate "$id"
  git diff --stat -- "$FILE" | tail -1
  echo "\$ bun run gate"
  bun run gate > gate.$id.out 2>&1; rc=$?
  grep -E '^Checked |^ *[0-9]+ (pass|fail)$|^Ran [0-9]+ tests|error' gate.$id.out | sed -E 's/ in [0-9.]+m?s\./ in <time>./; s/\[[0-9.]+m?s\]/[<time>]/'
  echo "exit code: $rc"
  rm -f gate.$id.out
  echo "\$ bash land-e2e.sh <checkout>   (scenario lines that carry the outcome)"
  bash "$E2E" "$CHECKOUT" | grep -E '^=== |^--land refuses|lift loop/parked|left alone|^exit code|^writes:|labels:'
  git checkout -q -- "$FILE"
done
echo; echo "fix.ts restored: $(git status --porcelain | wc -l) modified files"
} 2>&1 | sed "s#$CHECKOUT#<checkout>#g"
