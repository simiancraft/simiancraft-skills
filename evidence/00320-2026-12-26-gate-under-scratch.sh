#!/usr/bin/env bash
# Runs the project's gate (the command CI uses to decide) in a clean checkout of one commit with
# TMPDIR set to a directory on disk under the worktree root, as a seat on an issue is started by this
# change, and counts what the run leaves there.
#
#   gate-under-scratch.sh <checkout> <directory to use as TMPDIR>
#
# The directory should be as long a path as the issue's folder would be on the host, since a Unix
# socket path is limited to about 108 bytes.
set -u
CHECKOUT=$(cd "$1" && pwd); SCRATCH=$2
mkdir -p "$SCRATCH"
echo "commit: $(git -C "$CHECKOUT" rev-parse HEAD); tree clean: $([ -z "$(git -C "$CHECKOUT" status --porcelain)" ] && echo yes || echo no)"
echo "TMPDIR: a directory on disk under the worktree root, ${#SCRATCH} bytes long (filesystem type: $(stat -f -c %T "$SCRATCH")); /tmp is $(stat -f -c %T /tmp)"
echo "entries in it before the run: $(find "$SCRATCH" -mindepth 1 | wc -l)"
echo "\$ TMPDIR=<that directory> bun run gate"
cd "$CHECKOUT" && env -u CLAUDECODE TMPDIR="$SCRATCH" NO_COLOR=1 bun run gate 2>&1 | sed -e "s#$SCRATCH#<TMPDIR>#g" -e "s#$CHECKOUT#<checkout>#g" | grep -vE '^\(pass\)' | tail -40
echo "exit status of the gate: ${PIPESTATUS[0]}"
echo "entries left in the directory after the run: $(find "$SCRATCH" -mindepth 1 | wc -l) ($(find "$SCRATCH" -mindepth 1 -maxdepth 1 | wc -l) at its top level)"
echo "tree clean after the run: $([ -z "$(git -C "$CHECKOUT" status --porcelain)" ] && echo yes || echo no)"
