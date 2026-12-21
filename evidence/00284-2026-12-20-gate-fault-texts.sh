#!/usr/bin/env bash
# gate-fault-texts.sh
#
# What the real `gh` prints for the answers the live gate's tracker read swallows or wraps, so the
# text never reaches a live-gate-run transcript: a number that is no issue, a 404, and a 403 on the
# issue read (`gh issue view`), and a 403 on the comments read (`gh api .../comments`). The real gh
# runs against gate-fault-server.ts on a Unix socket (`http_unix_socket` in a private
# GH_CONFIG_DIR, placeholder token). Nothing reaches GitHub. Needs bash, bun, and gh on PATH, and
# gate-fault-server.ts beside this file. No checkout is read.
set -u
HERE=$(cd "$(dirname "$0")" && pwd -P)
FAULT_SERVER=$(ls "$HERE"/*gate-fault-server.ts | head -1)
WORK=$(mktemp -d)
mkdir -p "$WORK/config"
printf 'http_unix_socket: %s\n' "$WORK/api.sock" > "$WORK/config/config.yml"
echo "" > "$WORK/mode"
bun run "$FAULT_SERVER" "$WORK/api.sock" "$WORK/mode" > "$WORK/server.log" 2>&1 &
server=$!
for _ in $(seq 50); do [ -S "$WORK/api.sock" ] && break; sleep 0.1; done
unset GITHUB_TOKEN GH_HOST GH_ENTERPRISE_TOKEN HTTPS_PROXY https_proxy
export GH_CONFIG_DIR="$WORK/config" GH_TOKEN=placeholder GH_PROMPT_DISABLED=1 NO_COLOR=1
echo "gate-fault-texts: $(gh --version | head -1)"
cd "$WORK" || exit 1
for mode in missing 404 403; do
  echo "issue=$mode" > "$WORK/mode"
  echo
  echo "issue read answered '$mode':"
  echo "  \$ gh issue view 7 --json number,title -R example-owner/example-repo"
  gh issue view 7 --json number,title -R example-owner/example-repo > /dev/null 2> "$WORK/err"; rc=$?
  sed 's/^/  gh stderr | /' "$WORK/err"
  echo "  exit code: $rc"
done
echo "comments=403" > "$WORK/mode"
echo
echo "comments read answered '403':"
echo "  \$ gh api repos/example-owner/example-repo/issues/7/comments --paginate --slurp -X GET -f per_page=100"
gh api repos/example-owner/example-repo/issues/7/comments --paginate --slurp -X GET -f per_page=100 > /dev/null 2> "$WORK/err"; rc=$?
sed 's/^/  gh stderr | /' "$WORK/err"
echo "  exit code: $rc"
kill "$server" 2>/dev/null; wait "$server" 2>/dev/null
echo
echo "requests the local server answered: $(grep -c ' -> ' "$WORK/server.log")"
