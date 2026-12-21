#!/usr/bin/env bash
# gate.sh <checkout>: the command CI runs (.github/workflows/ci.yml), from the root of the checkout named.
# Prints the install and gate command lines, their whole output, and each exit code. The checkout
# path prints as <checkout>. Needs bash, git, and bun on PATH.
set -u
CHECKOUT=$(cd "$1" && pwd -P)
{
echo "gate: bun install --frozen-lockfile, then bun run gate"
echo "checkout commit: $(git -C "$CHECKOUT" rev-parse HEAD)"
echo "modified or untracked files in the checkout: $(git -C "$CHECKOUT" status --porcelain | wc -l)"
echo "bun $(bun --version)"
echo
echo '$ bun install --frozen-lockfile'
(cd "$CHECKOUT" && bun install --frozen-lockfile 2>&1); echo "exit code: $?"
echo
echo '$ bun run gate'
(cd "$CHECKOUT" && NO_COLOR=1 bun run gate 2>&1); rc=$?
echo "exit code: $rc"
} 2>&1 | sed -e "s#$CHECKOUT#<checkout>#g" -e 's/\x1b\[[0-9;]*m//g'
