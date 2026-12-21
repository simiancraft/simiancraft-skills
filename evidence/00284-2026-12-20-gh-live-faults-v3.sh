#!/usr/bin/env bash
# gh-live-faults-v3.sh <checkout>
#
# What the real `gh` prints when it cannot reach its server, and how the checkout's `sh` classes
# each. The two reads of the checks wait are run by `sh` under faults arranged from outside, with
# nothing stubbed in between:
#   part 1 (cases 1 to 17)    gh pr view 1 --json statusCheckRollup,headRefOid
#   part 2 (cases S1 to S19)  the check-suites read, with the argv the checkout itself builds
#                             (taken from its `awaitGreenChecks`; see gh-live-classify-v3.ts), so
#                             the same file reads `--jq <filter>` at one commit and
#                             `--paginate --slurp` at another
# Cases 1 to 17 and S1 to S16 keep the second version's ids and faults. v3 adds S17 (a first page
# that answers and a second page that is a gateway's HTML 503), and S18 and S19 (answers that are
# not failures: one page, and two pages).
#
# No request reaches GitHub and no credential is used: `gh` runs with a private, empty
# GH_CONFIG_DIR and a placeholder token, and is pointed at
#   - a host name under .invalid, which never resolves;
#   - a proxy address nothing listens on (127.0.0.1:1);
#   - a Unix socket (`http_unix_socket`) served by gh-fault-server-v3.ts, which answers with a
#     chosen status or closes the connection;
#   - a local TCP port (the first free one from PORT_START, default 46276) that accepts and then
#     says nothing;
#   - a proxy at 192.0.2.1, an address reserved for documentation that nothing routes to;
#   - a proxy at [2001:db8::1], an IPv6 documentation address: on a machine with no IPv6 default
#     route the kernel answers the connect with "network is unreachable";
#   - a proxy at NO_HOST_ADDRESS, an address on a directly attached network that no host holds:
#     the kernel answers "no route to host" after about three seconds. It differs by machine, so
#     it is a parameter; cases 17 and S5 are skipped when it is not set.
# Cases 5 and 6 wait out the client's own timeouts: about 10 and 30 seconds.
#
# Needs bash, bun, gh, ip, and ss on PATH, and gh-fault-server-v3.ts and gh-live-classify-v3.ts
# beside this file (found by the end of their names, so stored copies with a prefix work).
set -u
[ $# -eq 1 ] || { echo "usage: gh-live-faults-v3.sh <checkout>" >&2; exit 2; }
HERE=$(cd "$(dirname "$0")" && pwd -P)
CHECKOUT=$(cd "$1" && pwd -P)
FAULT_SERVER=$(ls "$HERE"/*gh-fault-server-v3.ts | head -1)
CLASSIFY=$(ls "$HERE"/*gh-live-classify-v3.ts | head -1)
WORK=$(mktemp -d)
mkdir -p "$WORK/plain" "$WORK/socket"
SOCK=$WORK/api.sock
MODE=$WORK/mode
printf 'http_unix_socket: %s\n' "$SOCK" > "$WORK/socket/config.yml"
echo 502 > "$MODE"
bun run "$FAULT_SERVER" "$SOCK" "$MODE" > "$WORK/server.log" 2>&1 &
SERVER=$!
for _ in $(seq 50); do [ -S "$SOCK" ] && break; sleep 0.1; done
PORT=${PORT_START:-46276}
while ss -ltn | grep -q ":$PORT "; do PORT=$((PORT + 1)); done
bun -e "Bun.listen({ hostname: '127.0.0.1', port: $PORT, socket: { data() {} } }); await Bun.sleep(600000);" &
SILENT=$!
for _ in $(seq 50); do ss -ltn | grep -q ":$PORT " && break; sleep 0.1; done
NO_HOST=${NO_HOST_ADDRESS:-}

classify() { # classify <rollup|suites> <label>; the environment is the caller's
  (cd "$CHECKOUT" && NO_COLOR=1 bun run "$CLASSIFY" "$1" "$2" 2>&1)
  echo
}
plain() { env -u GH_HOST -u GH_ENTERPRISE_TOKEN -u GITHUB_TOKEN GH_CONFIG_DIR="$WORK/plain" GH_TOKEN=placeholder GH_PROMPT_DISABLED=1 "$@"; }
socket() { echo "$1" > "$MODE"; shift; env -u GH_HOST -u GH_ENTERPRISE_TOKEN -u GITHUB_TOKEN -u HTTPS_PROXY -u https_proxy GH_CONFIG_DIR="$WORK/socket" GH_TOKEN=placeholder GH_PROMPT_DISABLED=1 "$@"; }

{
echo "gh-live-faults-v3: the real gh under arranged faults, read by the checkout's sh"
echo "checkout commit: $(git -C "$CHECKOUT" rev-parse HEAD)"
echo "modified or untracked files under skills/ in the checkout: $(git -C "$CHECKOUT" status --porcelain -- skills | wc -l)"
gh --version | head -1
echo "bun $(bun --version)"
echo "IPv6 default routes on this machine: $(ip -6 route show default | wc -l)"
echo "NO_HOST_ADDRESS: ${NO_HOST:-not set}"
echo
export -f classify; export CLASSIFY CHECKOUT

echo "##### part 1: gh pr view 1 --json statusCheckRollup,headRefOid"
echo
echo "=== connection faults"
plain env GH_HOST=tracker-outage.invalid GH_ENTERPRISE_TOKEN=placeholder bash -c 'classify rollup "1. the host name does not resolve (GH_HOST=tracker-outage.invalid)"'
plain env HTTPS_PROXY=http://127.0.0.1:1 bash -c 'classify rollup "2. the connection is refused (HTTPS_PROXY=http://127.0.0.1:1)"'
plain env HTTPS_PROXY=http://proxy-outage.invalid:3128 bash -c 'classify rollup "3. the proxy name does not resolve (HTTPS_PROXY=http://proxy-outage.invalid:3128)"'
socket close bash -c 'classify rollup "4. the server closes the connection without answering"'
plain env GH_HOST=127.0.0.1:$PORT GH_ENTERPRISE_TOKEN=placeholder bash -c 'classify rollup "5. the server accepts the connection and then says nothing (GH_HOST=127.0.0.1:<port>)"'
plain env HTTPS_PROXY=http://192.0.2.1:3128 bash -c 'classify rollup "6. the connection attempt is never answered (HTTPS_PROXY=http://192.0.2.1:3128)"'

echo "=== server errors"
socket 500 bash -c 'classify rollup "7. the server answers 500"'
socket 502 bash -c 'classify rollup "8. the server answers 502"'
socket html502 bash -c 'classify rollup "9. the server answers 502 with an HTML body, as a gateway does"'
socket 503 bash -c 'classify rollup "10. the server answers 503"'
socket 504 bash -c 'classify rollup "11. the server answers 504"'

echo "=== controls: failures that are answers, not outages"
socket 404 bash -c 'classify rollup "12. the server answers 404"'
socket 401 bash -c 'classify rollup "13. the server answers 401"'
socket 422plain bash -c 'classify rollup "14. the server answers 422"'
socket 422 bash -c 'classify rollup "15. the server answers 422, and the error text it sends back quotes an outage"'

echo "=== a network with no way to the address (new in v2)"
plain env 'HTTPS_PROXY=http://[2001:db8::1]:3128' bash -c 'classify rollup "16. the network has no route to the address (HTTPS_PROXY=http://[2001:db8::1]:3128)"'
if [ -n "$NO_HOST" ]; then
  plain env "HTTPS_PROXY=http://$NO_HOST:3128" bash -c 'classify rollup "17. no host holds the address on an attached network (HTTPS_PROXY=http://<NO_HOST_ADDRESS>:3128)"'
else
  echo "17. skipped: NO_HOST_ADDRESS is not set"; echo
fi

echo "##### part 2: the check-suites read, as this checkout builds it (the command line is printed with each case)"
echo
echo "=== connection faults"
plain env GH_HOST=tracker-outage.invalid GH_ENTERPRISE_TOKEN=placeholder bash -c 'classify suites "S1. the host name does not resolve (GH_HOST=tracker-outage.invalid)"'
plain env HTTPS_PROXY=http://127.0.0.1:1 bash -c 'classify suites "S2. the connection is refused (HTTPS_PROXY=http://127.0.0.1:1)"'
socket close bash -c 'classify suites "S3. the server closes the connection without answering"'
plain env 'HTTPS_PROXY=http://[2001:db8::1]:3128' bash -c 'classify suites "S4. the network has no route to the address (HTTPS_PROXY=http://[2001:db8::1]:3128)"'
if [ -n "$NO_HOST" ]; then
  plain env "HTTPS_PROXY=http://$NO_HOST:3128" bash -c 'classify suites "S5. no host holds the address on an attached network (HTTPS_PROXY=http://<NO_HOST_ADDRESS>:3128)"'
else
  echo "S5. skipped: NO_HOST_ADDRESS is not set"; echo
fi

echo "=== server errors with a JSON body"
socket 500 bash -c 'classify suites "S6. the server answers 500"'
socket 502 bash -c 'classify suites "S7. the server answers 502"'
socket 503 bash -c 'classify suites "S8. the server answers 503"'
socket 504 bash -c 'classify suites "S9. the server answers 504"'

echo "=== server errors with an HTML body, as a gateway sends"
socket html502 bash -c 'classify suites "S10. the server answers 502 with an HTML body"'
socket html503 bash -c 'classify suites "S11. the server answers 503 with an HTML body"'

echo "=== controls: failures that are answers, not outages"
socket 404 bash -c 'classify suites "S12. the server answers 404"'
socket 401 bash -c 'classify suites "S13. the server answers 401"'
socket 403 bash -c 'classify suites "S14. the server answers 403"'
socket 422plain bash -c 'classify suites "S15. the server answers 422"'
socket 422 bash -c 'classify suites "S16. the server answers 422, and the error text it sends back quotes an outage"'

echo "=== pages (new in v3)"
socket page2html503 bash -c 'classify suites "S17. the first page answers 200 with a next link; the second page is a 503 with an HTML body"'
socket ok1 bash -c 'classify suites "S18. one page answers 200"'
socket twopagesdone bash -c 'classify suites "S19. two pages answer 200"'
} 2>&1 | sed -E -e "s#$CHECKOUT#<checkout>#g" -e "s#$WORK#<work>#g" -e "s#$HERE#<evidence>#g" -e "s#127\.0\.0\.1:$PORT#127.0.0.1:<port>#g" ${NO_HOST:+-e "s#$NO_HOST#<NO_HOST_ADDRESS>#g"}
kill "$SERVER" "$SILENT" 2>/dev/null
wait "$SERVER" "$SILENT" 2>/dev/null
