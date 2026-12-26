#!/usr/bin/env bash
# tracker-run.sh <checkout> <probe script> [more probe arguments]
#
# Starts tracker-server.ts (beside this script) on a Unix socket in a new temporary directory,
# points the real `gh` at it through `http_unix_socket` in a private GH_CONFIG_DIR with a
# placeholder token, and runs the probe from inside <checkout>. No request leaves the machine and
# the account's own gh configuration and token are never read. gh keeps a day-long cache of some
# answers, so it is given an empty cache directory of its own: an answer another run cached from
# another stand-in is otherwise read back here. The server is stopped by the pid
# recorded when it was started; the temporary directory is left for the caller to delete.
# REAL_GH=<path> picks the gh binary (default: the first on PATH).
set -u
here=$(cd "$(dirname "$0")" && pwd -P)
checkout=$(cd "$1" && pwd -P)
probe=$2
shift 2
real_gh=${REAL_GH:-$(command -v gh)}

proof_dir=$(mktemp -d /tmp/proof-212-XXXXXX)
mkdir "$proof_dir/cfg" "$proof_dir/bin" "$proof_dir/cache"
# Every gh process is logged with its arguments, one line each, before the real gh runs.
cat > "$proof_dir/bin/gh" <<GH
#!/usr/bin/env bash
printf '%s\x1f' "\$@" | tr '\n' ' ' >> "$proof_dir/argv.log"; echo >> "$proof_dir/argv.log"
exec "$real_gh" "\$@"
GH
chmod +x "$proof_dir/bin/gh"
: > "$proof_dir/argv.log"
printf 'http_unix_socket: %s\n' "$proof_dir/gh.sock" > "$proof_dir/cfg/config.yml"
: > "$proof_dir/req.log"
: > "$proof_dir/refusals"
echo '{"issues":[],"pulls":[]}' > "$proof_dir/table.json"

# The server script, under its own name or with the evidence branch's prefix on it.
server_script=$(ls "$here"/*tracker-server.ts | head -1)
bun "$server_script" "$proof_dir/gh.sock" "$proof_dir/table.json" "$proof_dir/refusals" "$proof_dir/req.log" > "$proof_dir/server.out" 2>&1 &
server=$!
for _ in $(seq 50); do [ -S "$proof_dir/gh.sock" ] && break; sleep 0.1; done

echo "commit: $(git -C "$checkout" rev-parse HEAD)"
echo "modified or untracked files under skills/ in the checkout: $(git -C "$checkout" status --porcelain -- skills | wc -l)"
echo "gh: $("$real_gh" --version | head -1)"
echo "bun: $(bun --version)"
echo
(
  cd "$checkout" || exit 1
  env -u GITHUB_TOKEN -u GH_HOST -u GH_REPO -u GH_ENTERPRISE_TOKEN \
    PATH="$proof_dir/bin:$PATH" GH_CONFIG_DIR="$proof_dir/cfg" XDG_CACHE_HOME="$proof_dir/cache" \
    GH_TOKEN=placeholder NO_COLOR=1 \
    GH_PROMPT_DISABLED=1 PROOF_DIR="$proof_dir" bun "$probe" "$@"
) 2>&1 | sed -e "s#$checkout#<checkout>#g" -e "s#$proof_dir#<work>#g"
rc=${PIPESTATUS[0]}
kill "$server" 2>/dev/null
wait "$server" 2>/dev/null
echo
echo "probe exit: $rc"
echo "requests the server could not name: $(grep -c '^other' "$proof_dir/req.log")"
