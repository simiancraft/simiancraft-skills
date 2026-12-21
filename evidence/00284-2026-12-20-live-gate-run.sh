#!/usr/bin/env bash
# live-gate-run.sh <checkout>
#
# The last read before a merge, through a tracker that cannot answer, in one run: the checkout's
# `liveGate`, its production tracker (`ghIo`), its `sh`, the REAL `gh`, and its `recordThrow`, with
# nothing replaced inside the checkout. Run the same file from a checkout of the reviewed commit
# and of the head.
#
# A wrapper `gh` is first on PATH. It passes each of the gate's three reads to the real gh with the
# same arguments:
#   gh issue view <n> --json ...                    (read `issue`)
#   gh api repos/<repo>/issues/<n>/comments ...     (read `comments`)
#   gh api graphql ...                              (read `blockers`)
# under the fault FAULTS names for that read, as `<read>=<fault>` words:
#   dns       the real gh runs with GH_HOST=tracker-outage.invalid, a host name that cannot resolve
#   refused   the real gh runs with HTTPS_PROXY=http://127.0.0.1:1, where nothing listens
#   any other word, or none: the real gh runs against gate-fault-server.ts on a Unix socket
#   (`http_unix_socket` in a private GH_CONFIG_DIR, placeholder token), which answers that read as
#   the word says (see that file). Nothing reaches GitHub.
# It logs every call as READ or WRITE, accepts any `gh issue edit`, `gh issue comment`,
# `gh pr edit`, `gh pr comment`, or `gh label create` as a write without running it, and exits 97
# on anything else.
#
# Needs bash, bun, and gh on PATH, and live-gate-probe.ts and gate-fault-server.ts beside this file
# (found by the end of their names, so stored copies with a prefix work). About 15 seconds.
# In the output, a line beginning `said:` or `log:` is what the checkout printed; `WRITE` lines are
# cut at 110 characters.
set -u
[ $# -eq 1 ] || { echo "usage: live-gate-run.sh <checkout>" >&2; exit 2; }
HERE=$(cd "$(dirname "$0")" && pwd -P)
CHECKOUT=$(cd "$1" && pwd -P)
PROBE=$(ls "$HERE"/*live-gate-probe.ts | head -1)
FAULT_SERVER=$(ls "$HERE"/*gate-fault-server.ts | head -1)
REAL_GH=${REAL_GH:-$(command -v gh)}
WORK=$(mktemp -d)
BIN=$WORK/bin
mkdir -p "$BIN" "$WORK/empty-config"

cat > "$BIN/gh" <<'GH'
#!/usr/bin/env bash
set -u
orig=("$@")
shown=()
for ((i = 0; i < ${#orig[@]}; i++)); do
  case "${orig[$i]}" in
    query=*) shown+=('query=<query>') ;;
    *) shown+=("${orig[$i]}") ;;
  esac
done
read=
case "${1:-} ${2:-}" in
  'issue view') read=issue ;;
  'api graphql') read=blockers ;;
  api\ repos/*/comments) read=comments ;;
  'issue edit'|'issue comment'|'pr edit'|'pr comment'|'label create')
    echo "WRITE gh $(printf '%s ' "${shown[@]}" | tr '\n' ' ' | cut -c1-110) ..." >> "$FAKE_LOG"; exit 0 ;;
  *) echo "UNHANDLED gh ${shown[*]}" >> "$FAKE_LOG"; echo "wrapper gh: unhandled: ${shown[*]}" >&2; exit 97 ;;
esac
fault=ok
for word in $FAULTS; do [ "${word%%=*}" = "$read" ] && fault=${word#*=}; done
echo "READ  gh ${shown[*]}   (real gh; $read=$fault)" >> "$FAKE_LOG"
unset GITHUB_TOKEN https_proxy
export GH_TOKEN=placeholder GH_PROMPT_DISABLED=1
case "$fault" in
  dns) exec env -u HTTPS_PROXY GH_CONFIG_DIR="$FAKE_EMPTY_CONFIG" GH_HOST=tracker-outage.invalid GH_ENTERPRISE_TOKEN=placeholder "$REAL_GH" "${orig[@]}" ;;
  refused) exec env -u GH_HOST -u GH_ENTERPRISE_TOKEN GH_CONFIG_DIR="$FAKE_EMPTY_CONFIG" HTTPS_PROXY=http://127.0.0.1:1 "$REAL_GH" "${orig[@]}" ;;
  *) exec env -u HTTPS_PROXY -u GH_HOST -u GH_ENTERPRISE_TOKEN GH_CONFIG_DIR="$FAKE_GH_CONFIG" "$REAL_GH" "${orig[@]}" ;;
esac
GH
chmod +x "$BIN/gh"

scenario() { # scenario <state dir> <issue number> <faults>
  local state=$WORK/$1
  mkdir -p "$state/config"
  : > "$state/calls.log"
  printf 'http_unix_socket: %s\n' "$state/api.sock" > "$state/config/config.yml"
  echo "$3" > "$state/mode"
  bun run "$FAULT_SERVER" "$state/api.sock" "$state/mode" > "$state/server.log" 2>&1 &
  local server=$!
  for _ in $(seq 50); do [ -S "$state/api.sock" ] && break; sleep 0.1; done
  (cd "$CHECKOUT" && PATH="$BIN:$PATH" NO_COLOR=1 FAKE_LOG=$state/calls.log FAULTS="$3" ISSUE=$2 \
    FAKE_GH_CONFIG=$state/config FAKE_EMPTY_CONFIG=$WORK/empty-config REAL_GH=$REAL_GH bun run "$PROBE" 2>&1)
  echo "exit code: $?"
  kill "$server" 2>/dev/null; wait "$server" 2>/dev/null
  echo "tracker calls, in order:"
  sed 's/^/  /' "$state/calls.log"
  echo "requests the local server answered: $(grep -c ' -> ' "$state/server.log")"
  echo "reads: $(grep -c '^READ' "$state/calls.log")   writes: $(grep -c '^WRITE' "$state/calls.log")   unhandled: $(grep -c '^UNHANDLED' "$state/calls.log")"
}

declare -A TITLE NUMBER FAULT
TITLE[A]="every read answers";                                                             NUMBER[A]=7;    FAULT[A]=''
TITLE[B]="every read answers; the issue is blocked by the open issue #2";                  NUMBER[B]=7;    FAULT[B]='issue=blocked'
TITLE[C]="issue read: the host name does not resolve";                                     NUMBER[C]=7;    FAULT[C]='issue=dns'
TITLE[D]="issue read: the host name does not resolve; the issue's number is 404";          NUMBER[D]=404;  FAULT[D]='issue=dns'
TITLE[E]="issue read: 502 with an HTML body; the issue's number is 1404";                  NUMBER[E]=1404; FAULT[E]='issue=html502'
TITLE[F]="issue read: the connection is refused; the issue's number is 4041";              NUMBER[F]=4041; FAULT[F]='issue=refused'
TITLE[G]="issue read: 502 with a JSON body";                                               NUMBER[G]=7;    FAULT[G]='issue=502'
TITLE[H]="issue read: 502 whose message is 'upstream not found' (a message written for this probe)"; NUMBER[H]=7; FAULT[H]='issue=notfound502'
TITLE[I]="issue read answers; comments read: 502 with a JSON body";                        NUMBER[I]=7;    FAULT[I]='comments=502'
TITLE[J]="issue read answers; comments read: 502 with an HTML body";                       NUMBER[J]=7;    FAULT[J]='comments=html502'
TITLE[K]="issue read answers; comments read: the connection is closed without an answer";  NUMBER[K]=7;    FAULT[K]='comments=close'
TITLE[L]="issue read answers; comments read: the host name does not resolve";              NUMBER[L]=7;    FAULT[L]='comments=dns'
TITLE[M]="issue read answers; comments read: 503 with an HTML body";                       NUMBER[M]=7;    FAULT[M]='comments=html503'
TITLE[N]="issue read answers; comments read: 403 (not an outage)";                         NUMBER[N]=7;    FAULT[N]='comments=403'
TITLE[O]="issue read: GitHub's answer for a number that is no issue (not an outage)";      NUMBER[O]=7;    FAULT[O]='issue=missing'
TITLE[P]="issue read: 404 (not an outage)";                                                NUMBER[P]=7;    FAULT[P]='issue=404'
TITLE[Q]="issue read: 403 (not an outage)";                                                NUMBER[Q]=7;    FAULT[Q]='issue=403'
TITLE[R]="the issue is blocked by #2; the read of the blockers' state reasons: 502";       NUMBER[R]=7;    FAULT[R]='issue=blocked blockers=502'
TITLE[S]="the issue is blocked by #2; the read of the blockers' state reasons: the host name does not resolve"; NUMBER[S]=7; FAULT[S]='issue=blocked blockers=dns'

TITLE[T]="the issue is blocked by #2, which is closed and completed; every read answers";  NUMBER[T]=7;    FAULT[T]='issue=blockeddone'
TITLE[U]="the issue is blocked by #2, which is closed and completed; the read of the blockers' state reasons: 502"; NUMBER[U]=7; FAULT[U]='issue=blockeddone blockers=502'
TITLE[V]="issue read: 403 (not an outage); the issue's number is 404";                     NUMBER[V]=404;  FAULT[V]='issue=403'

RUN=${SCENARIOS:-A B C D E F G H I J K L M N O P Q R S T U V}
for s in $RUN; do
  scenario "$s" "${NUMBER[$s]}" "${FAULT[$s]}" > "$WORK/$s.out" 2>&1 &
done
wait

{
echo "live-gate-run: the last read before a merge, through a tracker that cannot answer"
echo "checkout commit: $(git -C "$CHECKOUT" rev-parse HEAD)"
echo "modified or untracked files under skills/ in the checkout: $(git -C "$CHECKOUT" status --porcelain -- skills | wc -l)"
echo "bun $(bun --version)"
echo "the gh that makes every read: $("$REAL_GH" --version | head -1)"
echo "scenarios: $RUN"
for s in $RUN; do
  echo
  echo "=== $s. ${TITLE[$s]} (issue #${NUMBER[$s]}; faults: ${FAULT[$s]:-none})"
  cat "$WORK/$s.out"
done
} | sed -E -e "s#$CHECKOUT#<checkout>#g" -e "s#$WORK#<work>#g" -e "s#$HERE#<evidence>#g"
