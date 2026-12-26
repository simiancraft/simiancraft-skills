#!/usr/bin/env bash
# Is the sentence "Leave the variables as they are" pinned by a test, in the prover's text or the
# reviewer's? Edit 56 of 00314-2026-12-25-mutants-v2.ts removes it from the prover's text and fails
# a test, but that edit also changes the capital of the clause after it. This probe reverses the
# sentence in each text and leaves everything after it as it is, then runs the focused tests.
#
#   00314-2026-12-25-leave-sentence-probe.sh <checkout>
#
# <checkout> is a clean checkout of the commit under test with its dependencies installed; each
# edit is restored after its run.
set -u
CHECKOUT=$(cd "$1" && pwd)
clean() { [ -z "$(git -C "$CHECKOUT" status --porcelain)" ] || { echo "the checkout is not clean" >&2; exit 1; }; }
edit() { # edit <file> <old> <new>: one exact replacement; the old text must occur once
  python3 - "$CHECKOUT/$1" "$2" "$3" <<'PY'
import sys
path, old, new = sys.argv[1:]
text = open(path).read()
assert text.count(old) == 1, f"{old!r} occurs {text.count(old)} times"
open(path, "w").write(text.replace(old, new))
PY
}
tests() { # the focused tests of the two texts; one line a command
  for run in \
    "bun test skills/fix-github-issue/lib/work-lanes.test.ts -t \"CI job's environment\"" \
    "bun test skills/fix-github-issue/lib/review-freshness.test.ts -t \"environment\"" \
    "bun test skills/burn-down-github-issues/lib/pressure.test.ts -t \"configured CI environment\""; do
    out=$(cd "$CHECKOUT" && bash -c "env -u CLAUDECODE $run" 2>&1); rc=$?
    echo "    \$ $run"
    echo "      rc=$rc; $(printf '%s\n' "$out" | grep -E '^ *[0-9]+ (pass|fail)' | tr -s ' ' | tr '\n' ';')"
    printf '%s\n' "$out" | grep -E '^\(fail\)' | sort -u | sed 's/^/      /'
  done
}
{
  clean
  echo "# 00314-2026-12-25-leave-sentence-probe.sh at $(git -C "$CHECKOUT" rev-parse HEAD); $(date -u +%Y-%m-%dT%H:%M:%SZ); bun $(bun --version)"
  echo
  echo "\$ grep -rn 'Leave the variables' skills --include='*.test.ts' | wc -l"
  echo "$(cd "$CHECKOUT" && grep -rn 'Leave the variables' skills --include='*.test.ts' | wc -l)"
  echo
  echo "===== the unedited checkout ====="
  tests
  echo
  echo "===== the prover's text: the sentence reversed ====="
  echo "skills/prove-github-issue/lib/prove.ts:"
  echo "  - Leave the variables as they are; if a check fails, return"
  echo "  + Change the variables as you like; if a check fails, return"
  edit skills/prove-github-issue/lib/prove.ts 'Leave the variables as they are; if a check fails, return' 'Change the variables as you like; if a check fails, return'
  tests
  git -C "$CHECKOUT" checkout -q -- skills/prove-github-issue/lib/prove.ts; clean
  echo
  echo "===== the reviewer's text: the sentence reversed ====="
  echo "skills/fix-github-issue/lib/pipeline.ts:"
  echo "  -  Leave the variables as they are. Only if every one arrived"
  echo "  +  Change the variables as you like. Only if every one arrived"
  edit skills/fix-github-issue/lib/pipeline.ts ' Leave the variables as they are. Only if every one arrived' ' Change the variables as you like. Only if every one arrived'
  tests
  git -C "$CHECKOUT" checkout -q -- skills/fix-github-issue/lib/pipeline.ts; clean
  echo
  echo "the checkout after both: $(git -C "$CHECKOUT" status --porcelain | wc -l) changed or untracked paths"
} 2>&1 | sed -e "s#$CHECKOUT#<checkout>#g" -e "s#$HOME#<home>#g"
