#!/usr/bin/env bash
# The turn fixture of work-lanes.test.ts ('sets the variables over the inherited ones for a prover
# turn on a change, and for no coder or proof-only turn') under each `printenv` implementation, at
# the reviewed commit and at the head. The fixture seat's script reads the two configured variables
# with whatever `printenv` is first on PATH, so each run puts a directory holding only one
# implementation's `printenv` at the front of PATH.
#
#   00314-2026-12-25-fixture-under-printenv.sh <reviewed checkout> <head checkout> <apple-printenv.c> <freebsd-printenv.c>
#
# Both checkouts must have had `bun install --frozen-lockfile`; nothing in them is written. The two
# C files are the `printenv` sources of Apple's shell_cmds and of FreeBSD at the commits named in
# 00314-2026-12-25-printenv-implementations.sh (the transcript prints their SHA-256). Apple's is
# built twice: with that script's shims (a `capsicum_helpers.h` whose two calls do nothing and an
# empty `__FBSDID`), and with the command the review of 5cd5f6871bc0 gives,
# `cc -D__APPLE__ '-D__FBSDID(x)=' apple.c -o bin/printenv`. These are the sources compiled on this
# host (Linux); they are not runs on macOS or FreeBSD.
#
# CLAUDECODE is unset for each run so bun prints one line per test. Checkout paths print as
# <reviewed> and <head>, the scratch directory as <work>, the home directory as <home>.
set -u
REVIEWED=$(cd "$1" && pwd -P); HEAD_=$(cd "$2" && pwd -P); APPLE=$3; FREEBSD=$4
WORK=$(mktemp -d "${TMPDIR:-/tmp}/fixture-printenv-XXXXXX")
TEST=skills/fix-github-issue/lib/work-lanes.test.ts
NAME='sets the variables over the inherited ones'

mkdir -p "$WORK/shim" "$WORK/bin/gnu" "$WORK/bin/uutils" "$WORK/bin/apple" "$WORK/bin/apple-as-reviewed" "$WORK/bin/freebsd"
cat > "$WORK/shim/capsicum_helpers.h" <<'H'
static inline int caph_limit_stdio(void) { return 0; }
static inline int caph_enter(void) { return 0; }
H
cc -w -I"$WORK/shim" '-D__FBSDID(x)=' -o "$WORK/bin/apple/printenv" "$APPLE" || { echo "the Apple source did not compile" >&2; exit 2; }
cc -w -I"$WORK/shim" '-D__FBSDID(x)=' -o "$WORK/bin/freebsd/printenv" "$FREEBSD" || { echo "the FreeBSD source did not compile" >&2; exit 2; }
reviewed_build="compiled"
cp "$APPLE" "$WORK/apple.c"
(cd "$WORK" && cc -w -D__APPLE__ '-D__FBSDID(x)=' apple.c -o bin/apple-as-reviewed/printenv) 2>"$WORK/reviewed-build.err" || reviewed_build="did not compile"
IMPLEMENTATIONS=""
host=$(readlink -f "$(command -v printenv)"); gnu=$(command -v gnuprintenv || true)
case "$("$host" --version 2>/dev/null | head -1)" in
  *uutils*) ln -s "$host" "$WORK/bin/uutils/printenv"; IMPLEMENTATIONS="$IMPLEMENTATIONS uutils";;
  *GNU*) [ -n "$gnu" ] || gnu=$host;;
esac
if [ -n "$gnu" ]; then ln -s "$(readlink -f "$gnu")" "$WORK/bin/gnu/printenv"; IMPLEMENTATIONS="gnu$IMPLEMENTATIONS"; fi
IMPLEMENTATIONS="$IMPLEMENTATIONS apple"
[ "$reviewed_build" = compiled ] && IMPLEMENTATIONS="$IMPLEMENTATIONS apple-as-reviewed"
IMPLEMENTATIONS="$IMPLEMENTATIONS freebsd"

describe() {
  case "$1" in
    gnu|uutils) "$WORK/bin/$1/printenv" --version 2>&1 | head -1;;
    apple) echo "Apple's printenv.c, sha256 $(sha256sum "$APPLE" | cut -d' ' -f1), built with the shims";;
    apple-as-reviewed) echo "the same Apple source, built with cc -D__APPLE__ '-D__FBSDID(x)=' apple.c -o bin/printenv";;
    freebsd) echo "FreeBSD's printenv.c, sha256 $(sha256sum "$FREEBSD" | cut -d' ' -f1), built with the shims";;
  esac
}

# one run of bun test under one implementation: the exit code, bun's totals, and for a failure the
# failing line and what it received
run() { # run <checkout> <implementation> <bun test arguments...>
  local checkout=$1 implementation=$2; shift 2
  local out="$WORK/run.out"
  (cd "$checkout" && env -u CLAUDECODE PATH="$WORK/bin/$implementation:$PATH" bun test "$@") >"$out" 2>&1
  local rc=$?
  echo "    rc=$rc; $(grep -E '^ *[0-9]+ (pass|fail|skip)|expect\(\) calls' "$out" | tr -s ' ' | tr '\n' ';')"
  if [ "$rc" -ne 0 ]; then
    grep -E '^\(fail\)' "$out" | sort -u | sed 's/^/      /'
    grep -nE '^ *at .*work-lanes\.test\.ts:[0-9]+' "$out" | head -2 | sed -E 's/^[0-9]+: */      /'
    awk '/^error: expect/ {on = 1} on {print "      | " $0} /^ *at / {on = 0}' "$out" | head -40
  fi
}

{
  echo "# 00314-2026-12-25-fixture-under-printenv.sh; $(date -u +%Y-%m-%dT%H:%M:%SZ); bun $(bun --version); $(cc --version | head -1); $(uname -s) $(uname -m)"
  echo "# reviewed: $(git -C "$REVIEWED" rev-parse HEAD) ($(git -C "$REVIEWED" status --porcelain | wc -l) changed or untracked paths)"
  echo "# head:     $(git -C "$HEAD_" rev-parse HEAD) ($(git -C "$HEAD_" status --porcelain | wc -l) changed or untracked paths)"
  echo "# the review's build command for the Apple source: $reviewed_build"
  [ "$reviewed_build" = compiled ] || sed 's/^/#   /' "$WORK/reviewed-build.err" | head -8
  echo
  echo "===== the line that builds the fixture seat's script, at each commit ====="
  for pair in "reviewed:$REVIEWED" "head:$HEAD_"; do
    echo "${pair%%:*}:"
    grep -n 'const reads = \|One printenv a name' "${pair#*:}/$TEST" | sed 's/^/    /'
  done
  echo
  echo "\$ git diff --numstat <reviewed> <head>"
  git -C "$HEAD_" diff --numstat "$(git -C "$REVIEWED" rev-parse HEAD)" "$(git -C "$HEAD_" rev-parse HEAD)" | sed 's/^/    /'
  echo
  echo "===== each implementation, given two names and then one name at a time ====="
  echo "# every run is: env -i PATH=<a directory holding only that printenv> A=1 B=2 /bin/sh -c '<command>'"
  for implementation in $IMPLEMENTATIONS; do
    echo "--- $implementation: $(describe "$implementation")"
    for command in 'printenv A B' '{ printenv A; printenv B; }' '{ printenv MISSING; printenv B; }'; do
      out=$(env -i PATH="$WORK/bin/$implementation" A=1 B=2 /bin/sh -c "$command" 2>/dev/null); rc=$?
      echo "    $command  ->  exit $rc; stdout: $(printf '%s' "$out" | tr '\n' ' ' | sed 's/ $//; s/^$/(nothing)/')"
    done
  done
  echo
  echo "===== the test, under each implementation, at each commit ====="
  echo "# every run is: PATH=<a directory holding only that printenv>:\$PATH bun test $TEST -t '$NAME'"
  for implementation in $IMPLEMENTATIONS; do
    echo "--- $implementation"
    echo "  reviewed ($(git -C "$REVIEWED" rev-parse --short=12 HEAD)):"
    run "$REVIEWED" "$implementation" "$TEST" -t "$NAME"
    echo "  head ($(git -C "$HEAD_" rev-parse --short=12 HEAD)):"
    run "$HEAD_" "$implementation" "$TEST" -t "$NAME"
  done
  echo
  echo "===== at the head only: every environment test of the two files, and the two files whole ====="
  for implementation in $IMPLEMENTATIONS; do
    echo "--- $implementation"
    echo "  \$ bun test $TEST skills/fix-github-issue/lib/review-freshness.test.ts -t environment"
    run "$HEAD_" "$implementation" "$TEST" skills/fix-github-issue/lib/review-freshness.test.ts -t environment
    echo "  \$ bun test $TEST skills/fix-github-issue/lib/review-freshness.test.ts"
    run "$HEAD_" "$implementation" "$TEST" skills/fix-github-issue/lib/review-freshness.test.ts
  done
  echo
  echo "the checkouts after the runs: reviewed $(git -C "$REVIEWED" status --porcelain | wc -l), head $(git -C "$HEAD_" status --porcelain | wc -l) changed or untracked paths"
} 2>&1 | sed -e "s#$REVIEWED#<reviewed>#g" -e "s#$HEAD_#<head>#g" -e "s#$WORK#<work>#g" -e "s#$HOME#<home>#g"
