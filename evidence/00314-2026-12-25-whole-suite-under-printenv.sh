#!/usr/bin/env bash
# The repository's whole test suite (`bun test`, the last of the three commands of `bun run gate`)
# with one `printenv` implementation compiled from source first on PATH. It answers whether any
# other test of the suite depends on a `printenv` that reads several names.
#
#   00314-2026-12-25-whole-suite-under-printenv.sh <checkout> <printenv.c> <label>
#
# <checkout> is a clean checkout of the commit under test with its dependencies installed; nothing
# in it is written. <printenv.c> is Apple's or FreeBSD's source at the commits named in
# 00314-2026-12-25-printenv-implementations.sh, compiled here with that script's shims (a
# `capsicum_helpers.h` whose two calls do nothing and an empty `__FBSDID`). It is the source built
# on this host (Linux), not a run on macOS or FreeBSD. This is not the gate: Biome and tsc are not
# run, since neither starts `printenv`.
#
# CLAUDECODE is unset so bun prints one line per test; the per-test lines are cut and the totals
# and every failing test's name are kept. The checkout prints as <checkout>, the scratch directory
# as <work>, the home directory as <home>.
set -u
CHECKOUT=$(cd "$1" && pwd -P); SOURCE=$2; LABEL=$3
WORK=$(mktemp -d "${TMPDIR:-/tmp}/suite-printenv-XXXXXX")
mkdir -p "$WORK/shim" "$WORK/bin"
cat > "$WORK/shim/capsicum_helpers.h" <<'H'
static inline int caph_limit_stdio(void) { return 0; }
static inline int caph_enter(void) { return 0; }
H
cc -w -I"$WORK/shim" '-D__FBSDID(x)=' -o "$WORK/bin/printenv" "$SOURCE" || { echo "the source did not compile" >&2; exit 2; }
{
  echo "# 00314-2026-12-25-whole-suite-under-printenv.sh, $LABEL, at $(git -C "$CHECKOUT" rev-parse HEAD); $(date -u +%Y-%m-%dT%H:%M:%SZ); bun $(bun --version); $(uname -s) $(uname -m)"
  echo "# tree state: $(git -C "$CHECKOUT" status --porcelain | wc -l) changed or untracked paths"
  echo "# printenv source sha256: $(sha256sum "$SOURCE" | cut -d' ' -f1)"
  echo "# load average at the start: $(cut -d' ' -f1-3 /proc/loadavg) on $(nproc) processors"
  echo
  echo "\$ PATH=<work>/bin:\$PATH sh -c 'command -v printenv; A=1 B=2 printenv A B; echo \"exit \$?\"'"
  PATH="$WORK/bin:$PATH" sh -c 'command -v printenv; A=1 B=2 printenv A B 2>&1; echo "exit $?"' | sed 's/^/    /'
  echo
  echo "\$ PATH=<work>/bin:\$PATH bun test"
  start=$(date +%s)
  (cd "$CHECKOUT" && env -u CLAUDECODE PATH="$WORK/bin:$PATH" bun test) >"$WORK/suite.out" 2>&1
  rc=$?
  grep -E '^\(fail\)' "$WORK/suite.out" | sort | uniq -c | sed 's/^/    /'
  grep -E '^ *[0-9]+ (pass|fail|skip|todo)|expect\(\) calls|^Ran ' "$WORK/suite.out" | sed 's/^/    /'
  echo "    rc=$rc; $(( $(date +%s) - start )) seconds"
  echo
  echo "# tree state after: $(git -C "$CHECKOUT" status --porcelain | wc -l) changed or untracked paths"
} 2>&1 | sed -e "s#$CHECKOUT#<checkout>#g" -e "s#$WORK#<work>#g" -e "s#$HOME#<home>#g"
