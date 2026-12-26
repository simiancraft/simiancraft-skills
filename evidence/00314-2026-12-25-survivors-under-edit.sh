#!/usr/bin/env bash
# Two edits that the four test files do not catch (16 and 46 of 00314-2026-12-25-mutants.ts), each
# applied alone to a clean checkout of the head and put under the receipt that does catch it.
#
#   00314-2026-12-25-survivors-under-edit.sh <checkout>
#
# Needs, beside it: 00314-2026-12-25-ci-environment-e2e.sh, 00307-2026-12-25-lift-e2e-stand-in-gh-v2.sh,
# and 00314-2026-12-25-rendered-prompts-probe.patch. The checkout is restored after each edit.
set -u
HERE=$(cd "$(dirname "$0")" && pwd); CHECKOUT=$(cd "$1" && pwd)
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
{
  clean
  echo "# 00314-2026-12-25-survivors-under-edit.sh at $(git -C "$CHECKOUT" rev-parse HEAD); $(date -u +%Y-%m-%dT%H:%M:%SZ); bun $(bun --version)"
  echo "# the checkout prints as <checkout>, the home directory as <home>"
  echo
  echo "===== edit 16: loadProjectConfig never reports a ciEnvironment fault ====="
  echo "skills/fix-github-issue/lib/config.ts:"
  echo "  - if (ciEnvironment) faults.push(ciEnvironment);"
  echo "  + if (ciEnvironment && faults.length < 0) faults.push(ciEnvironment);"
  edit skills/fix-github-issue/lib/config.ts 'if (ciEnvironment) faults.push(ciEnvironment);' 'if (ciEnvironment && faults.length < 0) faults.push(ciEnvironment);'
  echo "scene F of 00314-2026-12-25-ci-environment-e2e.sh at the edited checkout:"
  bash "$HERE/00314-2026-12-25-ci-environment-e2e.sh" "$CHECKOUT" F 2>&1 | grep -E 'variant|exited with status|invalid|ciEnvironment must|printed no line|tracker calls' | sed 's/^/    /'
  git -C "$CHECKOUT" checkout -q -- skills/fix-github-issue/lib/config.ts; clean
  echo
  echo "===== edit 46: runProve renders the gate text as if no CI environment were configured ====="
  echo "skills/prove-github-issue/lib/prove.ts:"
  echo "  -         GATE: gateText(ctx.project, head, coded.gated),"
  echo "  +         GATE: gateText({ ...ctx.project, ciEnvironment: undefined }, head, coded.gated),"
  edit skills/prove-github-issue/lib/prove.ts '        GATE: gateText(ctx.project, head, coded.gated),' '        GATE: gateText({ ...ctx.project, ciEnvironment: undefined }, head, coded.gated),'
  git -C "$CHECKOUT" apply "$HERE/00314-2026-12-25-rendered-prompts-probe.patch"
  echo "the printing test of 00314-2026-12-25-rendered-prompts-probe.patch at the edited checkout, first case only (project.ciEnvironment configured), the prover's gate section:"
  (cd "$CHECKOUT" && env -u CLAUDECODE bun test skills/fix-github-issue/lib/work-lanes.test.ts -t "probe 164" 2>&1) \
    | awk '/^===== no project.ciEnvironment/ {exit} /^## The gate/ {on = 1} /^--- prove.md, the verdict/ {on = 0} on' | fold -s -w 150 | sed 's/^/    /'
  git -C "$CHECKOUT" checkout -q -- skills/prove-github-issue/lib/prove.ts skills/fix-github-issue/lib/work-lanes.test.ts; clean
  echo
  echo "the checkout after both: $(git -C "$CHECKOUT" status --porcelain | wc -l) changed or untracked paths"
} 2>&1 | sed -e "s#$CHECKOUT#<checkout>#g" -e "s#$HOME#<home>#g"
