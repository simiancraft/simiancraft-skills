#!/usr/bin/env bash
# checks-wait-run-v2.sh <checkout>
#
# The checks wait of a landing, through an unreachable tracker, in one run: the checkout's
# `awaitGreenChecks`, its `sh`, a `gh` process, and its `recordThrow`, with nothing replaced inside
# the checkout. Run the same file from a checkout of the base, of the reviewed commit, and of the
# head. Scenarios A and B are the first version's, unchanged; v2 adds a plan for the check-suites
# read and scenarios C to G.
#
# Nothing here reaches GitHub. A stand-in `gh` is first on PATH. It answers the pull request read
# (`gh pr view 9 --json statusCheckRollup,headRefOid`) from FAKE_PLAN and the check-suites read
# (`gh api --paginate .../check-suites?per_page=100 --jq ...`) from FAKE_SUITES_PLAN, one word per
# call, the last word repeating:
#   pending   (pull request read) the build check is still running
#   green     (pull request read) the build check passed
#   none      (check-suites read) one page, no open suite
#   down      exit 1 with the two lines the real gh prints when the host cannot be reached
#   502       (check-suites read) exit 1 with what the real gh prints for a 502 with a JSON body:
#             the body on stdout and `gh: Server Error (HTTP 502)` on stderr
#   html502   (check-suites read) exit 1 with what the real gh prints for a 502 with an HTML body
#             under --jq: `invalid character '<' looking for beginning of value` on stderr
# (the three failure texts are the ones gh-live-faults-v2.sh records from the real gh, cases 1,
# S7, and S10). It logs every call as READ or WRITE, accepts any `gh issue ...`, `gh pr edit`,
# `gh pr comment`, or `gh label` write, and exits 97 on anything else.
#
# Waits are real. SCENARIOS picks the scenarios (default "A B C D E", about 45 seconds side by
# side); F and G wait out the five minute window and take five minutes.
# Needs bash and bun on PATH, and checks-wait-probe.ts beside this file (found by the end of its
# name, so a stored copy with a prefix works).
set -u
[ $# -eq 1 ] || { echo "usage: checks-wait-run-v2.sh <checkout>" >&2; exit 2; }
HERE=$(cd "$(dirname "$0")" && pwd -P)
CHECKOUT=$(cd "$1" && pwd -P)
PROBE=$(ls "$HERE"/*checks-wait-probe.ts | head -1)
WORK=$(mktemp -d)
BIN=$WORK/bin
mkdir -p "$BIN"

cat > "$BIN/gh" <<'GH'
#!/usr/bin/env bash
set -u
line=$(printf ' %q' "$@")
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
  'api --paginate')
    case "${args[2]:-}" in
      */check-suites*)
        n=$(($(cat "$FAKE_STATE/suites" 2>/dev/null || echo 0) + 1)); echo "$n" > "$FAKE_STATE/suites"
        read -r -a plan <<< "${FAKE_SUITES_PLAN:-none}"
        word=${plan[$((n - 1))]:-${plan[-1]}}
        echo "READ  gh api --paginate .../check-suites?per_page=100 --jq <filter>   (suites read $n: $word)" >> "$FAKE_LOG"
        case "$word" in
          none) echo '{"total":1,"seen":1}' ;;
          down) down ;;
          502) echo '{"message":"Server Error"}'; echo 'gh: Server Error (HTTP 502)' >&2; exit 1 ;;
          html502) echo "invalid character '<' looking for beginning of value" >&2; exit 1 ;;
        esac ;;
      *) echo "UNHANDLED gh$line" >> "$FAKE_LOG"; echo "stand-in gh: unhandled:$line" >&2; exit 97 ;;
    esac ;;
  'issue edit'|'issue comment'|'pr edit'|'pr comment'|'label create')
    echo "WRITE gh$line" >> "$FAKE_LOG" ;;
  *) echo "UNHANDLED gh$line" >> "$FAKE_LOG"; echo "stand-in gh: unhandled:$line" >&2; exit 97 ;;
esac
GH
chmod +x "$BIN/gh"

scenario() { # scenario <state dir> <timeout minutes> <pull request plan> <check-suites plan>
  local state=$WORK/$1
  mkdir -p "$state"
  : > "$state/calls.log"
  (cd "$CHECKOUT" && PATH="$BIN:$PATH" NO_COLOR=1 FAKE_STATE=$state FAKE_LOG=$state/calls.log FAKE_PLAN="$3" \
    FAKE_SUITES_PLAN="$4" CHECKS_TIMEOUT_MINUTES=$2 bun run "$PROBE" 2>&1)
  echo "exit code: $?"
  echo "tracker calls, in order:"
  sed 's/^/  /' "$state/calls.log"
  echo "pull request reads: $(grep -c "^READ  gh pr view" "$state/calls.log")   check-suites reads: $(grep -c "^READ  gh api" "$state/calls.log")   writes: $(grep -c '^WRITE' "$state/calls.log")   unhandled: $(grep -c '^UNHANDLED' "$state/calls.log")"
}

declare -A TITLE TIMEOUT PLAN SUITES
TITLE[A]="one poll answered, then two polls the tracker cannot answer, then green"; TIMEOUT[A]=45; PLAN[A]='pending down down green'; SUITES[A]='none'
TITLE[B]="the tracker never answers the pull request read, and the checks timeout is 30 seconds"; TIMEOUT[B]=0.5; PLAN[B]='down'; SUITES[B]='none'
TITLE[C]="green checks; the check-suites read is answered 502 twice, then answers"; TIMEOUT[C]=45; PLAN[C]='green'; SUITES[C]='502 502 none'
TITLE[D]="green checks; the check-suites read is answered 502 for ever, and the checks timeout is 30 seconds"; TIMEOUT[D]=0.5; PLAN[D]='green'; SUITES[D]='502'
TITLE[E]="green checks; the check-suites read is answered 502 with an HTML body for ever, and the checks timeout is 30 seconds"; TIMEOUT[E]=0.5; PLAN[E]='green'; SUITES[E]='html502'
TITLE[F]="the tracker never answers the pull request read, and the checks timeout is 45 minutes"; TIMEOUT[F]=45; PLAN[F]='down'; SUITES[F]='none'
TITLE[G]="green checks; the check-suites read is answered 502 for ever, and the checks timeout is 45 minutes"; TIMEOUT[G]=45; PLAN[G]='green'; SUITES[G]='502'

# The scenarios run side by side, each with its own state; their output is printed in order.
RUN=${SCENARIOS:-A B C D E}
for s in $RUN; do
  scenario "$s" "${TIMEOUT[$s]}" "${PLAN[$s]}" "${SUITES[$s]}" > "$WORK/$s.out" 2>&1 &
done
wait

{
echo "checks-wait-run-v2: the checks wait through an unreachable tracker"
echo "checkout commit: $(git -C "$CHECKOUT" rev-parse HEAD)"
echo "modified or untracked files under skills/ in the checkout: $(git -C "$CHECKOUT" status --porcelain -- skills | wc -l)"
echo "bun $(bun --version)"
echo "scenarios: $RUN"
for s in $RUN; do
  echo
  echo "=== $s. ${TITLE[$s]} (pull request plan: ${PLAN[$s]}; check-suites plan: ${SUITES[$s]})"
  cat "$WORK/$s.out"
done
} | sed -E -e "s#$CHECKOUT#<checkout>#g" -e "s#$WORK#<work>#g" -e "s#$HERE#<evidence>#g"
