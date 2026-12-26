#!/usr/bin/env bash
# Runs test files of one checkout, each with TMPDIR set to a new empty directory, and lists what the
# file's run left there. A test that cleans up after itself leaves nothing.
#
#   00320-2026-12-26-suite-leftovers.sh <checkout> <an empty directory to make the TMPDIRs in> <test file or --all>...
set -u
CHECKOUT=$(cd "$1" && pwd); TOP=$2; shift 2
echo "commit: $(git -C "$CHECKOUT" rev-parse HEAD)"
for file in "$@"; do
  T=$(mktemp -d "$TOP/t-XXXXXX")
  if [ "$file" = --all ]; then
    out=$(cd "$CHECKOUT" && env -u CLAUDECODE TMPDIR="$T" NO_COLOR=1 bun test 2>&1); rc=$?
    echo "\$ TMPDIR=<empty directory> bun test     # every test file"
  else
    out=$(cd "$CHECKOUT" && env -u CLAUDECODE TMPDIR="$T" NO_COLOR=1 bun test "$file" 2>&1); rc=$?
    echo "\$ TMPDIR=<empty directory> bun test $file"
  fi
  echo "    exit $rc; $(echo "$out" | grep -E '^ *[0-9]+ pass$' | tr -s ' '),$(echo "$out" | grep -E '^ *[0-9]+ fail$' | tr -s ' ')"
  left=$(cd "$T" && find . -mindepth 1 | sed 's#^\./#<TMPDIR>/#' | sort)
  if [ -n "$left" ]; then echo "    left in <TMPDIR> after the run ($(echo "$left" | wc -l) entries):"; echo "$left" | sed 's/^/      /'; else echo "    left in <TMPDIR> after the run: nothing"; fi
done
