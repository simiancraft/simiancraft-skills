#!/usr/bin/env bash
# real-gh-run.sh <checkout> <probe script> [more probe arguments]
#
# Starts gh-rate-server.ts (beside this script) on a Unix socket in a new temporary directory,
# points the real `gh` at it through `http_unix_socket` in a private GH_CONFIG_DIR with a
# placeholder token, and runs the probe from inside <checkout>. No request leaves the machine and
# the account's own gh configuration and token are never read. The server is stopped by the pid
# recorded when it was started, and the temporary directory is left for the caller to delete.
set -u
here=$(cd "$(dirname "$0")" && pwd -P)
checkout=$1
probe=$2
shift 2

proof_dir=$(mktemp -d /tmp/proof-211-XXXXXX)
mkdir "$proof_dir/cfg"
printf 'http_unix_socket: %s\n' "$proof_dir/gh.sock" > "$proof_dir/cfg/config.yml"
: > "$proof_dir/req.log"
echo ok > "$proof_dir/mode"

# The server script, under its own name or with the evidence branch's prefix on it.
server_script=$(ls "$here"/*gh-rate-server.ts | head -1)
bun "$server_script" "$proof_dir/gh.sock" "$proof_dir/mode" "$proof_dir/req.log" > "$proof_dir/server.out" 2>&1 &
server=$!
for _ in $(seq 50); do [ -S "$proof_dir/gh.sock" ] && break; sleep 0.1; done

echo "commit: $(git -C "$checkout" rev-parse HEAD)"
echo "gh: $(gh --version | head -1)"
echo "bun: $(bun --version)"
echo
(
  cd "$checkout" || exit 1
  env -u GITHUB_TOKEN -u GH_HOST -u GH_REPO -u GH_ENTERPRISE_TOKEN -u CLAUDECODE \
    GH_CONFIG_DIR="$proof_dir/cfg" GH_TOKEN=placeholder NO_COLOR=1 GH_PROMPT_DISABLED=1 \
    PROOF_DIR="$proof_dir" bun "$probe" "$@"
)
rc=$?
kill "$server" 2>/dev/null
wait "$server" 2>/dev/null
echo
echo "== the server's request log =="
cat "$proof_dir/req.log"
echo
echo "probe exit: $rc"
