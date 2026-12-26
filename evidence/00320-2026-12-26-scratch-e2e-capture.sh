#!/usr/bin/env bash
# Runs every scene of 00320-2026-12-26-scratch-e2e.sh (beside this file) at two checkouts, the base first.
#   00320-2026-12-26-scratch-e2e-capture.sh <base checkout> <head checkout>
HERE=$(cd "$(dirname "$0")" && pwd)
for scene in M D R F; do
  for checkout in "$1" "$2"; do
    echo "================================================================================"
    bash "$HERE/00320-2026-12-26-scratch-e2e.sh" "$checkout" "$scene" 2>&1
    echo
  done
done
