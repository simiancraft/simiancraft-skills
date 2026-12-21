#!/usr/bin/env bash
# checks-wait-run-v3.sh <checkout>
#
# The checks wait of a landing, through an unreachable tracker, in one run: the checkout's
# `awaitGreenChecks`, its `sh`, a `gh` process, and its `recordThrow`, with nothing replaced inside
# the checkout. Run the same file from a checkout of the base, of each reviewed commit, and of the
# head.
#
# v3 changes how the check-suites read is answered. In v2 a stand-in `gh` printed text copied from
# the real one, and matched the read by its argv; a checkout that builds another argv was not
# answered. In v3 the check-suites read is made by the REAL `gh`, with whatever argv the checkout
# builds, against gh-fault-server-v3.ts on a Unix socket (`http_unix_socket` in a private
# GH_CONFIG_DIR, placeholder token), so the status, the body, and the pages are real HTTP and what
# gh prints is gh's own. Nothing reaches GitHub.
#
# A wrapper `gh` is first on PATH. It answers the pull request read
# (`gh pr view 9 --json statusCheckRollup,headRefOid`) from FAKE_PLAN, one word per call, the last
# word repeating:
#   pending   the build check is still running
#   green     the build check passed
#   down      exit 1 with the two lines the real gh prints when the host cannot be reached
# For any `gh api` call it takes the next word of FAKE_SUITES_PLAN (the last repeating), writes it
# to the fault server's mode file, and runs the real gh with the same arguments. The words are the
# server's modes: ok1, open1, nullapp, twopages, twopagesdone, page2html503, 502, 503, html502,
# html503, 403, and the rest. It logs every call as READ or WRITE, accepts any `gh issue ...`,
# `gh pr edit`, `gh pr comment`, or `gh label` write, and exits 97 on anything else.
#
# Waits are real. SCENARIOS picks the scenarios (default "A B C D E H I J K L M", about 45 seconds
# side by side); F, G, and N wait out the five minute window and take five minutes; O is for a
# run with another gh (REAL_GH). A to G keep the
# second version's letters and plans (with `none` now `ok1`, and `502` and `html502` now answered
# by the server instead of printed).
# REAL_GH names the gh to run for the check-suites read (default: the gh on PATH).
# Needs bash, bun, and gh on PATH, and checks-wait-probe.ts and gh-fault-server-v3.ts beside this
# file (found by the end of their names, so stored copies with a prefix work).
set -u
[ $# -eq 1 ] || { echo "usage: checks-wait-run-v3.sh <checkout>" >&2; exit 2; }
HERE=$(cd "$(dirname "$0")" && pwd -P)
CHECKOUT=$(cd "$1" && pwd -P)
PROBE=$(ls "$HERE"/*checks-wait-probe.ts | head -1)
FAULT_SERVER=$(ls "$HERE"/*gh-fault-server-v3.ts | head -1)
REAL_GH=${REAL_GH:-$(command -v gh)}
WORK=$(mktemp -d)
BIN=$WORK/bin
mkdir -p "$BIN"

cat > "$BIN/gh" <<'GH'
#!/usr/bin/env bash
set -u
line=$(printf ' %q' "$@")
orig=("$@")
args=()
while [ $# -gt 0 ]; do
  case "$1" in
    -R) shift 2 ;;
    *) args+=("$1"); shift ;;
  esac
done
down() {
  echo 'error connecting to api.github.com' >&2
  echo 'check your internet connection or https://githubstatus.com' >&2
  exit 1
}
case "${args[0]:-} ${args[1]:-}" in
  'pr view')
    case " ${args[*]} " in
      *' statusCheckRollup,headRefOid '*)
        n=$(($(cat "$FAKE_STATE/polls" 2>/dev/null || echo 0) + 1)); echo "$n" > "$FAKE_STATE/polls"
        read -r -a plan <<< "$FAKE_PLAN"
        word=${plan[$((n - 1))]:-${plan[-1]}}
        echo "READ  gh$line   (poll $n: $word)" >> "$FAKE_LOG"
        case "$word" in
          down) down ;;
          pending) echo '{"headRefOid":"1111111111111111111111111111111111111111","statusCheckRollup":[{"__typename":"CheckRun","name":"build","status":"IN_PROGRESS","conclusion":""}]}' ;;
          green) echo '{"headRefOid":"1111111111111111111111111111111111111111","statusCheckRollup":[{"__typename":"CheckRun","name":"build","status":"COMPLETED","conclusion":"SUCCESS"}]}' ;;
        esac ;;
      *) echo "UNHANDLED gh$line" >> "$FAKE_LOG"; echo "stand-in gh: unhandled:$line" >&2; exit 97 ;;
    esac ;;
  api\ *)
    n=$(($(cat "$FAKE_STATE/suites" 2>/dev/null || echo 0) + 1)); echo "$n" > "$FAKE_STATE/suites"
    read -r -a plan <<< "${FAKE_SUITES_PLAN:-ok1}"
    word=${plan[$((n - 1))]:-${plan[-1]}}
    shown=()
    for ((i = 0; i < ${#orig[@]}; i++)); do
      if [ "$i" -gt 0 ] && [ "${orig[$((i - 1))]}" = '--jq' ]; then shown+=('<filter>'); else shown+=("${orig[$i]}"); fi
    done
    echo "READ  gh ${shown[*]}   (real gh; suites read $n, server mode: $word)" >> "$FAKE_LOG"
    echo "$word" > "$FAKE_MODE"
    exec env -u GH_HOST -u GH_ENTERPRISE_TOKEN -u GITHUB_TOKEN -u HTTPS_PROXY -u https_proxy \
      GH_CONFIG_DIR="$FAKE_GH_CONFIG" GH_TOKEN=placeholder GH_PROMPT_DISABLED=1 "$REAL_GH" "${orig[@]}" ;;
  'issue edit'|'issue comment'|'pr edit'|'pr comment'|'label create')
    echo "WRITE gh$line" >> "$FAKE_LOG" ;;
  *) echo "UNHANDLED gh$line" >> "$FAKE_LOG"; echo "stand-in gh: unhandled:$line" >&2; exit 97 ;;
esac
GH
chmod +x "$BIN/gh"

scenario() { # scenario <state dir> <timeout minutes> <pull request plan> <check-suites plan>
  local state=$WORK/$1
  mkdir -p "$state/config"
  : > "$state/calls.log"
  printf 'http_unix_socket: %s\n' "$state/api.sock" > "$state/config/config.yml"
  echo ok1 > "$state/mode"
  bun run "$FAULT_SERVER" "$state/api.sock" "$state/mode" > "$state/server.log" 2>&1 &
  local server=$!
  for _ in $(seq 50); do [ -S "$state/api.sock" ] && break; sleep 0.1; done
  (cd "$CHECKOUT" && PATH="$BIN:$PATH" NO_COLOR=1 FAKE_STATE=$state FAKE_LOG=$state/calls.log FAKE_PLAN="$3" \
    FAKE_SUITES_PLAN="$4" FAKE_MODE=$state/mode FAKE_GH_CONFIG=$state/config REAL_GH=$REAL_GH \
    CHECKS_TIMEOUT_MINUTES=$2 bun run "$PROBE" 2>&1)
  echo "exit code: $?"
  kill "$server" 2>/dev/null; wait "$server" 2>/dev/null
  echo "tracker calls, in order:"
  sed 's/^/  /' "$state/calls.log"
  echo "pull request reads: $(grep -c "^READ  gh pr view" "$state/calls.log")   check-suites reads: $(grep -c "^READ  gh api" "$state/calls.log")   writes: $(grep -c '^WRITE' "$state/calls.log")   unhandled: $(grep -c '^UNHANDLED' "$state/calls.log")"
}

declare -A TITLE TIMEOUT PLAN SUITES
TITLE[A]="one poll answered, then two polls the tracker cannot answer, then green"; TIMEOUT[A]=45; PLAN[A]='pending down down green'; SUITES[A]='ok1'
TITLE[B]="the tracker never answers the pull request read, and the checks timeout is 30 seconds"; TIMEOUT[B]=0.5; PLAN[B]='down'; SUITES[B]='ok1'
TITLE[C]="green checks; the check-suites read is answered 502 twice, then answers"; TIMEOUT[C]=45; PLAN[C]='green'; SUITES[C]='502 502 ok1'
TITLE[D]="green checks; the check-suites read is answered 502 for ever, and the checks timeout is 30 seconds"; TIMEOUT[D]=0.5; PLAN[D]='green'; SUITES[D]='502'
TITLE[E]="green checks; the check-suites read is answered 502 with an HTML body for ever, and the checks timeout is 30 seconds"; TIMEOUT[E]=0.5; PLAN[E]='green'; SUITES[E]='html502'
TITLE[F]="the tracker never answers the pull request read, and the checks timeout is 45 minutes"; TIMEOUT[F]=45; PLAN[F]='down'; SUITES[F]='ok1'
TITLE[G]="green checks; the check-suites read is answered 502 for ever, and the checks timeout is 45 minutes"; TIMEOUT[G]=45; PLAN[G]='green'; SUITES[G]='502'
TITLE[H]="green checks; the check-suites read is answered 503 with an HTML body twice, then answers"; TIMEOUT[H]=45; PLAN[H]='green'; SUITES[H]='html503 html503 ok1'
TITLE[I]="green checks; the check-suites read is answered 403 for ever, and the checks timeout is 30 seconds"; TIMEOUT[I]=0.5; PLAN[I]='green'; SUITES[I]='403'
TITLE[J]="green checks; two pages of suites, an open suite on page two, and the checks timeout is 30 seconds"; TIMEOUT[J]=0.5; PLAN[J]='green'; SUITES[J]='twopages'
TITLE[K]="green checks; page one answers and page two is a 503 with an HTML body, for ever, and the checks timeout is 30 seconds"; TIMEOUT[K]=0.5; PLAN[K]='green'; SUITES[K]='page2html503'
TITLE[L]="green checks; an open suite whose app is null, and the checks timeout is 30 seconds"; TIMEOUT[L]=0.5; PLAN[L]='green'; SUITES[L]='nullapp'
TITLE[M]="green checks; two pages of suites, every suite completed"; TIMEOUT[M]=45; PLAN[M]='green'; SUITES[M]='twopagesdone'
TITLE[N]="green checks; the check-suites read is answered 503 with an HTML body for ever, and the checks timeout is 45 minutes"; TIMEOUT[N]=45; PLAN[N]='green'; SUITES[N]='html503'
TITLE[O]="green checks; one page, one completed suite, and the checks timeout is 30 seconds"; TIMEOUT[O]=0.5; PLAN[O]='green'; SUITES[O]='ok1'

# The scenarios run side by side, each with its own state and its own server; their output is printed in order.
RUN=${SCENARIOS:-A B C D E H I J K L M}
for s in $RUN; do
  scenario "$s" "${TIMEOUT[$s]}" "${PLAN[$s]}" "${SUITES[$s]}" > "$WORK/$s.out" 2>&1 &
done
wait

{
echo "checks-wait-run-v3: the checks wait through an unreachable tracker"
echo "checkout commit: $(git -C "$CHECKOUT" rev-parse HEAD)"
echo "modified or untracked files under skills/ in the checkout: $(git -C "$CHECKOUT" status --porcelain -- skills | wc -l)"
echo "bun $(bun --version)"
echo "the gh that makes the check-suites read: $("$REAL_GH" --version | head -1)"
echo "scenarios: $RUN"
for s in $RUN; do
  echo
  echo "=== $s. ${TITLE[$s]} (pull request plan: ${PLAN[$s]}; check-suites plan: ${SUITES[$s]})"
  cat "$WORK/$s.out"
done
} | sed -E -e "s#$CHECKOUT#<checkout>#g" -e "s#$WORK#<work>#g" -e "s#$HERE#<evidence>#g"
