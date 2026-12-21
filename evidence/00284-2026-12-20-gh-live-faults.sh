#!/usr/bin/env bash
# gh-live-faults.sh <checkout>
#
# What the real `gh` prints when it cannot reach its server, and how the checkout's `sh` classes
# each: the checks wait's own read, `gh pr view 1 --json statusCheckRollup,headRefOid`, is run by
# `sh` under faults arranged from outside, with nothing stubbed in between.
#
# No request reaches GitHub and no credential is used: `gh` runs with a private, empty
# GH_CONFIG_DIR and a placeholder token, and is pointed at
#   - a host name under .invalid, which never resolves;
#   - a proxy address nothing listens on (127.0.0.1:1);
#   - a Unix socket (`http_unix_socket`) served by gh-fault-server.ts, which answers with a chosen
#     status or closes the connection;
#   - a local TCP port (the first free one from 46276) that accepts and then says nothing;
#   - a proxy at 192.0.2.1, an address reserved for documentation that nothing routes to.
# Cases 5 and 6 wait out the client's own timeouts: about 10 and 30 seconds.
#
# Needs bash, bun, gh, and ss on PATH, and gh-fault-server.ts and gh-live-classify.ts beside this
# file (found by the end of their names, so stored copies with a prefix work).
set -u
[ $# -eq 1 ] || { echo "usage: gh-live-faults.sh <checkout>" >&2; exit 2; }
HERE=$(cd "$(dirname "$0")" && pwd -P)
CHECKOUT=$(cd "$1" && pwd -P)
FAULT_SERVER=$(ls "$HERE"/*gh-fault-server.ts | head -1)
CLASSIFY=$(ls "$HERE"/*gh-live-classify.ts | head -1)
WORK=$(mktemp -d)
mkdir -p "$WORK/plain" "$WORK/socket"
SOCK=$WORK/api.sock
MODE=$WORK/mode
printf 'http_unix_socket: %s\n' "$SOCK" > "$WORK/socket/config.yml"
echo 502 > "$MODE"
bun run "$FAULT_SERVER" "$SOCK" "$MODE" > "$WORK/server.log" 2>&1 &
SERVER=$!
for _ in $(seq 50); do [ -S "$SOCK" ] && break; sleep 0.1; done
PORT=46276
while ss -ltn | grep -q ":$PORT "; do PORT=$((PORT + 1)); done
bun -e "Bun.listen({ hostname: '127.0.0.1', port: $PORT, socket: { data() {} } }); await Bun.sleep(600000);" &
SILENT=$!
for _ in $(seq 50); do ss -ltn | grep -q ":$PORT " && break; sleep 0.1; done

classify() { # classify <label>; the environment is the caller's
  (cd "$CHECKOUT" && NO_COLOR=1 bun run "$CLASSIFY" "$1" 2>&1)
  echo
}
plain() { env -u GH_HOST -u GH_ENTERPRISE_TOKEN -u GITHUB_TOKEN GH_CONFIG_DIR="$WORK/plain" GH_TOKEN=placeholder GH_PROMPT_DISABLED=1 "$@"; }
socket() { echo "$1" > "$MODE"; shift; env -u GH_HOST -u GH_ENTERPRISE_TOKEN -u GITHUB_TOKEN -u HTTPS_PROXY -u https_proxy GH_CONFIG_DIR="$WORK/socket" GH_TOKEN=placeholder GH_PROMPT_DISABLED=1 "$@"; }

{
echo "gh-live-faults: the real gh under arranged faults, read by the checkout's sh"
echo "checkout commit: $(git -C "$CHECKOUT" rev-parse HEAD)"
echo "modified or untracked files under skills/ in the checkout: $(git -C "$CHECKOUT" status --porcelain -- skills | wc -l)"
gh --version | head -1
echo "bun $(bun --version)"
echo

echo "=== connection faults"
export -f classify; export CLASSIFY CHECKOUT
plain env GH_HOST=tracker-outage.invalid GH_ENTERPRISE_TOKEN=placeholder bash -c 'classify "1. the host name does not resolve (GH_HOST=tracker-outage.invalid)"'
plain env HTTPS_PROXY=http://127.0.0.1:1 bash -c 'classify "2. the connection is refused (HTTPS_PROXY=http://127.0.0.1:1)"'
plain env HTTPS_PROXY=http://proxy-outage.invalid:3128 bash -c 'classify "3. the proxy name does not resolve (HTTPS_PROXY=http://proxy-outage.invalid:3128)"'
socket close bash -c 'classify "4. the server closes the connection without answering"'
plain env GH_HOST=127.0.0.1:$PORT GH_ENTERPRISE_TOKEN=placeholder bash -c 'classify "5. the server accepts the connection and then says nothing (GH_HOST=127.0.0.1:<port>)"'
plain env HTTPS_PROXY=http://192.0.2.1:3128 bash -c 'classify "6. the connection attempt is never answered (HTTPS_PROXY=http://192.0.2.1:3128)"'

echo "=== server errors"
socket 500 bash -c 'classify "7. the server answers 500"'
socket 502 bash -c 'classify "8. the server answers 502"'
socket html502 bash -c 'classify "9. the server answers 502 with an HTML body, as a gateway does"'
socket 503 bash -c 'classify "10. the server answers 503"'
socket 504 bash -c 'classify "11. the server answers 504"'

echo "=== controls: failures that are answers, not outages"
socket 404 bash -c 'classify "12. the server answers 404"'
socket 401 bash -c 'classify "13. the server answers 401"'
socket 422plain bash -c 'classify "14. the server answers 422"'
socket 422 bash -c 'classify "15. the server answers 422, and the error text it sends back quotes an outage"'
} 2>&1 | sed -E -e "s#$CHECKOUT#<checkout>#g" -e "s#$WORK#<work>#g" -e "s#$HERE#<evidence>#g" -e "s#127\.0\.0\.1:$PORT#127.0.0.1:<port>#g"
kill "$SERVER" "$SILENT" 2>/dev/null
wait "$SERVER" "$SILENT" 2>/dev/null
