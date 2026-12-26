#!/usr/bin/env bash
# Runs the four scenes of 00314-2026-12-25-ci-environment-e2e.sh at one checkout and prints one transcript.
#   00314-2026-12-25-ci-environment-e2e-capture.sh <checkout>
set -u
HERE=$(cd "$(dirname "$0")" && pwd); CHECKOUT=$(cd "$1" && pwd)
{
  echo "# 00314-2026-12-25-ci-environment-e2e.sh, scenes I, O, E, and F, at $(git -C "$CHECKOUT" rev-parse HEAD)"
  echo "# $(date -u +%Y-%m-%dT%H:%M:%SZ); bun $(bun --version); $(git --version); the checkout prints as <checkout>, the home directory as <home>"
  for scene in I O E F; do
    echo; echo "=================================================================="
    bash "$HERE/00314-2026-12-25-ci-environment-e2e.sh" "$CHECKOUT" "$scene" 2>&1
  done
} | sed -e "s#$CHECKOUT#<checkout>#g" -e "s#$HOME#<home>#g"
