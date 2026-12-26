#!/usr/bin/env bash
# Runs the burn-down driver (skills/burn-down-github-issues/loop.ts) of one checkout, unmodified, in
# a throwaway fixture repository against a stand-in gh, and prints when each seat turn started and
# ended. No model runs and nothing reaches GitHub: the seats are the collection's own fixture
# engine, and the tracker is files in a temporary directory.
#
#   00317-2026-12-26-opening-e2e-v4.sh <checkout> <scene> [driver arguments...]
#
# Third version: the eleven scenes of the second are unchanged; the six `board-` scenes and `labelled-ready` are new.
# Fourth version: the eighteen scenes of the third are unchanged; `closed-lane` and `dirty-lane` are
# new. They leave a lane directory with uncommitted work on disk before the driver starts, which is
# what the driver's start-up clean-up (`reconcile`) judges before any card is placed.
# They give the fixture repository an operator's board (the pointer file the driver looks for, and
# a stand-in for the board's reads and writes), so a card can sit in a column its issue's labels
# would not put it in.
#
# Needs 00307-2026-12-25-lift-e2e-stand-in-gh-v2.sh and 00317-2026-12-25-opening-e2e-stand-in-board.sh
# (on the evidence branch) beside it, or named by STAND_IN and STAND_IN_BOARD, and bun, git, jq, and
# flock on PATH. Each run makes one new directory under
# ${TMPDIR:-/tmp}/opening-e2e-worlds (TOP names another place) and leaves it there. The fixture
# repository's config says `concurrency: 2`, `appraiserConcurrency: 3`, and `maxPoints: 5`. The
# setup (fixture repository, seats, tracker files) is that of 00316-2026-12-25-concurrency-e2e.sh;
# the scenes, the per-seat holds, the carver seat, and the front that can refuse a read are new.
#
# Every held seat turn writes a line when it starts and a line when it ends. A coder or prover turn
# holds HOLD seconds (default 2) and then fails, so its lane settles; an appraiser or carver turn
# holds HOLD_SIZING seconds (default 6).
#
# Scenes:
#   sizing    issues 8 and 10 are Ready; issue 12 has no size label; sizing is on. The appraiser of
#             12 holds, then sizes it 2 points
#   carve     as `sizing`, but the appraiser sizes 12 at 8 points, over the ceiling of 5, so the
#             sizing stage runs that issue's size callback in line, which starts a carve; the
#             carver holds, then fails its turn
#   limit     issue 8 is Ready and issue 7 has a pull request nobody is driving; --limit 1
#   limit-ready  issues 8, 10, and 14 are Ready; --limit 1
#   shared    issues 8 and 10 are Ready and issues 7 and 11 each have a pull request nobody is
#             driving; sizing is off
#   idle      nothing is Ready; issue 12 has no size label; sizing is on
#   empty     no open issue at all
#   stop      as `sizing`; SIGINT is sent to the driver half a second after the appraiser's turn
#             opens
#   stale-claim  issue 8 is Ready; issue 10 is sized and carries loop/working from an earlier run
#             whose claim has expired and was never released; sizing is off
#   held-meanwhile  issues 8 and 10 are Ready; sizing is off; straight after the run's Nth
#             `gh issue list` (LABEL_AFTER, default 5) a person's loop/skip label lands on issue 10
#   labelled-ready  as `sizing`, but issue 8 also carries loop/coded-by: fixture, a label of the
#             loop's that is not a claim
#   board-stale-claim  there is a board, and the cards of issues 8 and 10 are both in its Ready
#             column. Issue 8 is Ready. Issue 10 has an open pull request of the driver's own (12)
#             and still carries loop/working: the run that coded it died holding its claim, which
#             has expired and was never released; sizing is off
#   board-stale-claim-limit  as `board-stale-claim`, with --limit 1
#   board-stale-claim-only  as `board-stale-claim`, with --only 10
#   board-stale-claim-person-pull  as `board-stale-claim`, but the open pull request that owns
#             issue 10 is a person's, on a branch of their own, and the thread of issue 10 holds
#             only the dead run's claim: nothing was ever announced as coded
#   board-carving-claim  as `board-stale-claim`, but issue 10 has no pull request and carries
#             loop/carving, with one expired, unreleased carving claim
#   board-live-claim  as `board-stale-claim`, but issue 10 has no pull request and its
#             loop/working is another run's live claim (it expires 30 minutes after the scene starts)
#   closed-lane  as `sizing`, and issue 20 is closed, with a lane directory of an earlier run on
#             disk that holds one uncommitted file and has no pull request
#   dirty-lane  as `closed-lane`, but issue 20 is open and Ready (sized 2 points)
#   refused   issues 8 and 10 are Ready; sizing is off; the tracker refuses the run's Nth
#             `gh issue list` and every one after it (REFUSE_FROM, default 6)
#               with --concurrency 4) takes all four to "approved, waiting on checks" and is killed
#               there; its claims are aged past their lease, the checks turn green, and a second run
#               with the given arguments resumes the four lanes left on disk; each reviewer holds
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
CHECKOUT=$(cd "$1" && pwd); SCENE=$2; shift 2
SKILLS=$CHECKOUT/skills
STAND_IN=${STAND_IN:-$HERE/00307-2026-12-25-lift-e2e-stand-in-gh-v2.sh}
STAND_IN_BOARD=${STAND_IN_BOARD:-$HERE/00317-2026-12-25-opening-e2e-stand-in-board.sh}
HOLD_SIZING=${HOLD_SIZING:-6}
HOLD=${HOLD:-2}
TOP=${TOP:-${TMPDIR:-/tmp}/opening-e2e-worlds}; mkdir -p "$TOP"
REAL_GIT=$(command -v git)
g() { "$REAL_GIT" -c user.name=fixture -c user.email=fixture@example.invalid -c commit.gpgsign=false "$@"; }

W=$(mktemp -d "$TOP/world-XXXXXX"); S=$W/state
mkdir -p "$W/bin" "$S" "$W/answers" "$W/answers2" "$W/seed"
cp "$STAND_IN" "$W/bin/gh-stand-in"; chmod +x "$W/bin/gh-stand-in"
cp "$STAND_IN_BOARD" "$W/bin/gh-board"; chmod +x "$W/bin/gh-board"
# The tracker is the stand-in behind a small front. When the file refuse-issue-list-from holds N,
# the Nth `gh issue list` of the run and every one after it fails the way a refused read does.
cat > "$W/bin/gh" <<'SH'
#!/usr/bin/env bash
# The board's reads and writes go to the board stand-in.
case "${1:-} ${2:-}" in
  project\ *) exec "$SCENE_W/bin/gh-board" "$@" ;;
  'api graphql') case "$*" in *ProjectV2*) exec "$SCENE_W/bin/gh-board" "$@" ;; esac ;;
esac
if [ "${1:-} ${2:-}" = 'issue list' ]; then
  echo x >> "$SCENE_W/issue-list-reads"
  if [ -e "$SCENE_W/refuse-issue-list-from" ] && [ "$(wc -l < "$SCENE_W/issue-list-reads")" -ge "$(cat "$SCENE_W/refuse-issue-list-from")" ]; then
    echo "$(date +%s%N) refused" >> "$SCENE_W/refused.log"
    echo 'stand-in gh: this issue list read is refused (staged failure)' >&2; exit 1
  fi
  # When the file label-after-issue-list holds "N issue label", that label lands on that issue
  # straight after the Nth read is answered, as a person's edit made between two reads would.
  if [ -e "$SCENE_W/label-after-issue-list" ]; then
    read -r at n label < "$SCENE_W/label-after-issue-list"
    if [ "$(wc -l < "$SCENE_W/issue-list-reads")" -eq "$at" ]; then
      "$SCENE_W/bin/gh-stand-in" "$@"; rc=$?
      jq --arg l "$label" '.labels += [{name: $l}]' "$SCENE_W/state/issue-$n.json" > "$SCENE_W/state/label.tmp" && mv "$SCENE_W/state/label.tmp" "$SCENE_W/state/issue-$n.json"
      echo "$(date +%s%N) $label on issue $n" >> "$SCENE_W/labelled.log"
      exit $rc
    fi
  fi
fi
exec "$SCENE_W/bin/gh-stand-in" "$@"
SH
chmod +x "$W/bin/gh"
# One line per start and end of a held turn: <enter|leave> <role> <issue> <nanoseconds>.
cat > "$W/bin/stamp" <<'SH'
#!/bin/sh
echo "$1 $2 $3 $(date +%s%N)" >> "$SCENE_W/turns.log"
SH
chmod +x "$W/bin/stamp"
export SCENE_W=$W HOLD HOLD_SIZING
g init -q --bare -b main "$W/origin.git"
g -C "$W/seed" init -q -b main
cat > "$W/seed/burn-down-github-issues.config.ts" <<CONFIG
export default {
  maxPoints: 5,
  checksTimeoutMinutes: 5,
  requiredChecks: ['build'],
  agentTimeoutMinutes: 5,
  maxWorkerAttempts: 1,
  concurrency: 2,
  appraiserConcurrency: 3,
  seats: {
    appraiser: 'fixture:$W/answers/verdict.json', confirmer: 'fixture2:$W/answers2/review.json',
    callback: 'fixture:$W/answers/verdict.json', walker: 'fixture:$W/answers/verdict.json',
    worker: 'fixture:$W/answers/verdict.json', reviewer: 'fixture2:$W/answers2/review.json',
  },
  project: {
    name: 'concurrency-fixture',
    repo: 'example-owner/lift-fixture',
    remote: 'origin',
    baseBranch: 'main',
    evidenceBranch: '__evidence_locker__',
    checkCommand: 'true',
    installCommand: 'true',
    conventionDocs: [],
    sizingScale: 'the Fibonacci point scale',
    sharedServices: [],
    portBase: 46148,
    portSpan: 100,
    pathAliases: [],
    sourceExtensions: ['.ts'],
    alwaysInvalidates: [],
    touchPaths: { migration: [], ci: [] },
    worktreeRoot: '../lanes',
  },
};
CONFIG
mkdir -p "$W/seed/src"
printf '%s\n' 'export const greeting = "hello";' > "$W/seed/src/greeting.ts"
g -C "$W/seed" add -A; g -C "$W/seed" commit -q -m 'chore: start'
g -C "$W/seed" remote add origin "$W/origin.git"; g -C "$W/seed" push -q origin main

# Fixture answers. One worker seat fills the coder's and the prover's roles.
echo '{}' > "$W/answers/verdict.json"
# The coder of a new issue holds, then fails its turn: the lane settles without a pull request.
cat > "$W/answers/verdict.coder.sh" <<'SH'
n=$(basename "$PWD" | grep -o '[0-9]*$')
stamp enter coder "$n"; sleep "$HOLD"; stamp leave coder "$n"
rm -f "${LOOP_RESULT_DIR:-.}/loop-code.json"; echo "fixture coder: this turn fails (issue $n)" >&2; exit 1
SH
# The prover holds. It fails its turn (a dead letter) unless the file prover-may-pass exists; then it
# proves the head and marks the pull request ready.
echo '{"issue":7,"verdict":"proved","reason":"the change holds on this head","pr":9,"sha":"SHA","touches":["code"],"gateRun":{"command":"true","sha":"SHA","exitCode":0}}' > "$W/answers/verdict.prover.json"
cat > "$W/answers/verdict.prover.sh" <<'SH'
n=$(basename "$PWD" | grep -o '[0-9]*$'); pr=$((n + 2))
stamp enter prover "$n"; sleep "$HOLD"; stamp leave prover "$n"
if [ ! -e "$SCENE_W/prover-may-pass" ]; then
  rm -f "${LOOP_RESULT_DIR:-.}/loop-proof.json"; echo 'fixture prover: this turn fails' >&2; exit 1
fi
sed -i "s/SHA/$(git rev-parse HEAD)/g; s/\"issue\":7/\"issue\":$n/; s/\"pr\":9/\"pr\":$pr/" "${LOOP_RESULT_DIR:-.}/loop-proof.json"
gh pr ready $pr
SH
# The reviewer holds, then accepts the head.
echo '{"pr":9,"decision":"merge","adequacy":"the fixture reviewer accepts this head","confidence":"high","blocking":[],"touches":["code"]}' > "$W/answers2/review.json"
cat > "$W/answers2/review.reviewer.sh" <<'SH'
n=$(basename "$PWD" | grep -o '[0-9]*$')
stamp enter reviewer "$n"; sleep "$HOLD"; stamp leave reviewer "$n"
sed -i "s/\"pr\":9/\"pr\":$((n + 2))/" "${LOOP_RESULT_DIR:-.}/loop-review.json"
SH
# The appraiser holds, then sizes its issue 2 points. Its turn runs in a directory named appraise-<issue>-<random>.
echo '{"issue":0,"verdict":"valid","points":2,"reason":"a small, well-bounded change","touches":[]}' > "$W/answers/verdict.appraiser.json"
cat > "$W/answers/verdict.appraiser.sh" <<'SH'
n=$(basename "$PWD" | sed -E 's/^appraise-([0-9]+)-.*/\1/')
stamp enter appraiser "$n"; sleep "$HOLD_SIZING"; stamp leave appraiser "$n"
points=2; [ -e "$SCENE_W/points-$n" ] && points=$(cat "$SCENE_W/points-$n")
for f in loop-appraisal.json "${LOOP_RESULT_DIR:-.}/loop-appraisal.json"; do [ -e "$f" ] && sed -i "s/\"issue\":0/\"issue\":$n/; s/\"points\":2/\"points\":$points/" "$f"; done
exit 0
SH
# The carver of an issue sized over the ceiling holds, then fails its turn. Its turn runs in a directory named carve-<issue>-<random>.
echo '{}' > "$W/answers/verdict.carver.json"
cat > "$W/answers/verdict.carver.sh" <<'SH'
n=$(basename "$PWD" | sed -E 's/^carve-([0-9]+)-.*/\1/')
stamp enter carver "$n"; sleep "$HOLD_SIZING"; stamp leave carver "$n"
echo "fixture carver: this turn fails (issue $n)" >&2; exit 1
SH
echo 0 > "$S/seq"; echo 100 > "$S/next-id"; : > "$W/calls.log"; : > "$W/turns.log"
echo '{"login":"fixture-bot"}' > "$S/user.json"
echo '{"data":{"repository":{}}}' > "$S/blocker-states.json"
SIZED='[{"name":"size: 2"}]'
issue() { # issue <number> <title> [labels json]
  jq -n --argjson n "$1" --arg t "$2" --argjson labels "${3:-$SIZED}" '
    {number: $n, title: $t, author: {login: "a-person"}, assignees: [],
     body: "the issue body", state: "OPEN", stateReason: null, labels: $labels,
     createdAt: "2026-12-24T10:\($n + 10):00Z", updatedAt: "2026-12-24T10:\($n + 10):00Z", closedAt: null, parent: null, subIssues: [],
     subIssuesSummary: {total: 0, completed: 0, percentCompleted: 0}, blockedBy: [], milestone: null,
     comments: [],
     url: "https://github.com/example-owner/lift-fixture/issues/\($n)"}' > "$S/issue-$1.json"
}
pulled() { # pulled <issue>: the issue has pull request <issue + 2>, coded by an earlier run and left with nobody driving it
  local n=$1 pr=$(($1 + 2)) b=fix/a-proved-change-$1 a
  g -C "$W/seed" checkout -q -b "$b" main; echo "export const piece$n = $n;" > "$W/seed/src/piece-$n.ts"
  g -C "$W/seed" add -A; g -C "$W/seed" commit -q -m "fix: piece $n"; g -C "$W/seed" push -q origin "$b"
  a=$(g -C "$W/seed" rev-parse HEAD); g -C "$W/seed" checkout -q main
  issue "$n" "a change with a pull request ($n)" '[{"name":"size: 2"},{"name":"loop/coded-by: fixture"}]'
  jq --arg b "$b" --arg a "$a" --argjson n "$n" '
    def c($i; $body): {id: "IC_\($n * 10 + $i)", dbid: ($n * 10 + $i), author: {login: "fixture-bot"}, body: $body, createdAt: "2026-12-25T10:0\($i):00Z"};
    .comments = [
      c(1; "<!-- carve-claim kind=working run=earlier-run-1-1 at=2026-12-25T10:00:00.000Z expires=2026-12-25T10:30:00.000Z token=00000000-0000-4000-8000-0000000000\($n + 10) -->"),
      c(2; "<!-- loop-step coded run=earlier-run-1-1 branch=\($b) sha=\($a) gated=\($a) touches=code maker=fixture -->\n**Coded** at `\($a[0:12])` on `\($b)`; proving next."),
      c(3; "<!-- carve-unclaim kind=working run=earlier-run-1-1 -->")]' "$S/issue-$n.json" > "$S/i.tmp" && mv "$S/i.tmp" "$S/issue-$n.json"
  jq -n --arg b "$b" --argjson n "$n" --argjson pr "$pr" '{number: $pr, isDraft: false, mergedAt: null, merged: false, headRefName: $b,
    baseRefName: "main", body: "Refs #\($n)", title: "fix: piece \($n)", state: "OPEN", createdAt: "2026-12-25T10:01:30Z",
    author: {login: "fixture-bot"}, isCrossRepository: false, mergeCommit: null, labels: [], prComments: [], files: [],
    url: "https://github.com/example-owner/lift-fixture/pull/\($pr)"}' > "$S/pr-$pr.json"
}
green() { echo '[{"__typename":"CheckRun","workflowName":"CI","detailsUrl":"https://example.invalid/run","startedAt":"2026-12-25T09:30:00Z","completedAt":"2026-12-25T09:40:00Z","name":"build","status":"COMPLETED","conclusion":"SUCCESS"}]' > "$S/checks.json"
  echo '[{"total_count":1,"check_suites":[{"id":1,"status":"completed","conclusion":"success","latest_check_runs_count":1,"app":{"slug":"github-actions"}}]}]' > "$S/suites.json"; }
running() { echo '[{"__typename":"CheckRun","workflowName":"CI","detailsUrl":"https://example.invalid/run","startedAt":"2026-12-25T09:30:00Z","completedAt":null,"name":"build","status":"IN_PROGRESS","conclusion":""}]' > "$S/checks.json"
  echo '[{"total_count":1,"check_suites":[{"id":1,"status":"in_progress","conclusion":null,"latest_check_runs_count":1,"app":{"slug":"github-actions"}}]}]' > "$S/suites.json"; }
green
(cd "$W/seed" && PATH="$W/bin:$PATH" bun -e "
  const { loopLabels } = await import('$SKILLS/fix-github-issue/lib/labels.ts');
  console.log(JSON.stringify(loopLabels().map(([name]) => ({ name }))));") > "$S/labels.json"

# An operator's board for the fixture repository: the pointer file the driver reads, and the board
# itself as one file, with the Status and Phase options the checkout's own lane table names.
board_on() {
  mkdir -p "$W/lanes/runs"
  echo '{"owner":"example-owner","number":1,"id":"PVT_fixture","title":"fixture board","url":"https://example.invalid/board"}' > "$W/lanes/runs/board.json"
  (cd "$W/seed" && bun -e "
    const { LANES, PHASES, laneLabel, phaseLabel } = await import('$SKILLS/burn-down-github-issues/lib/lanes.ts');
    const phases = Object.keys(PHASES);
    console.log(JSON.stringify({
      status: { id: 'F_status', name: 'Status', options: LANES.map((l, i) => ({ id: 'S_' + i, name: laneLabel(l) })) },
      phase: { id: 'F_phase', name: 'Phase', options: phases.map((p, i) => ({ id: 'P_' + i, name: phaseLabel(p) })) },
      keys: Object.fromEntries(LANES.map((l) => [laneLabel(l), l.key + ' ' + l.name])),
      labels: Object.fromEntries(LANES.map((l) => [l.key, laneLabel(l)])),
      phases: Object.fromEntries(LANES.map((l) => [l.key, phaseLabel(l.phase)])),
      items: [],
    }));") > "$S/board.json"
}
card() { # card <issue> <lane key>: the issue's card is on the board, in that lane's column
  jq --argjson n "$1" --arg k "$2" '.items += [{id: "PVTI_\($n)", number: $n, status: .labels[$k], phase: .phases[$k]}]' "$S/board.json" > "$S/b.tmp" && mv "$S/b.tmp" "$S/board.json"
}
cards() { jq -r '.keys as $k | .items[] | "    issue \(.number): \($k[.status] // "no column")"' "$S/board.json"; }
board_writes() { # every Status write the driver made, in order, in seconds since the driver was started
  [ -s "$W/board.log" ] || { echo "    (none)"; return; }
  awk -v t0="$T0" '{ at = ($1 - t0) / 1e9; n = $2; $1 = ""; $2 = ""; sub(/^ +/, ""); printf "    %6.1f s  issue %s to %s\n", at, n, $0 }' "$W/board.log"
}
thread() { # thread <issue>: the first line of every comment on the issue, in order
  jq -r '.comments[].body | split("\n")[0]' "$S/issue-$1.json" | sed -E -e 's/token=[0-9a-f-]+/token=<token>/' -e 's/run=[a-z0-9.-]+-[0-9]+-[0-9]+/run=<run>/' | cut -c1-200 | sed 's/^/    | /'
}
board_scene_end() { # what the four board scenes print after the run
  echo "  the driver's lines about its stages, in the order printed:"; said
  echo "  every line the driver printed that names issue 10:"; names < "$W/out.txt" | grep -E '#10' | cut -c1-240 | sed 's/^/    | /'
  echo "  turns:"; timeline; together
  echo "  coder turns on issue 10: $(grep -c '^enter coder 10 ' "$W/turns.log"); prover turns on issue 10: $(grep -c '^enter prover 10 ' "$W/turns.log")"
  echo "  labels at the end:"; labels 8 10
  echo "  the thread of issue 10 at the end:"; thread 10
  echo "  the board's Status writes, in order:"; board_writes
  echo "  the board at the end:"; cards
  echo "  board stand-in: $(grep -c ' BOARD-READ ' "$W/calls.log") read(s), $(grep -c ' BOARD-WRITE ' "$W/calls.log") write(s)"
}
names() {
  sed -E -e "s#$W#<W>#g" -e "s#$SKILLS#<skills>#g" -e "s#$CHECKOUT#<checkout>#g" -e 's/run pid [0-9]+/run pid <pid>/' -e 's/\x1b\[[0-9;]*m//g' -e 's/^[0-9]{2}:[0-9]{2}:[0-9]{2}  //'
}
# Every LOOP_* variable of the calling shell is withheld from the driver, so its seats come from the
# fixture config alone (an inherited LOOP_CARVER would seat the carve a size callback starts).
UNSET=(); for v in $(env | sed -n 's/^\(LOOP_[A-Za-z0-9_]*\)=.*/\1/p'); do UNSET+=(-u "$v"); done
drive() { # drive <arguments...>: starts the driver in the background; its output goes to out.txt
  echo "\$ bun <skills>/burn-down-github-issues/loop.ts $*   # started in the fixture repository"
  ( cd "$W/seed" && exec env "${UNSET[@]}" SCENE_W="$W" HOLD="$HOLD" HOLD_SIZING="$HOLD_SIZING" PATH="$W/bin:$PATH" NO_COLOR=1 \
      GIT_AUTHOR_NAME=fixture GIT_AUTHOR_EMAIL=fixture@example.invalid GIT_COMMITTER_NAME=fixture GIT_COMMITTER_EMAIL=fixture@example.invalid \
      bun "$SKILLS/burn-down-github-issues/loop.ts" "$@" ) >> "$W/out.txt" 2>&1 &
  JOB=$!
}
finish() {
  local i=0; while kill -0 "$JOB" 2>/dev/null && [ $i -lt 3000 ]; do sleep 0.1; i=$((i + 1)); done
  if kill -0 "$JOB" 2>/dev/null; then echo "  (the driver is still running after 300 s; stopping the process this script started)"; kill -9 "$JOB"; fi
  wait "$JOB" 2>/dev/null; local status=$?
  echo "  the driver exited with status $status, $(awk -v t0="${T0:-0}" -v t1="$(date +%s%N)" 'BEGIN { printf "%.1f", (t1 - t0) / 1e9 }') s after it was started"
}
said() { # the driver's own lines about how many it takes at once, and any refusal of its arguments
  tail -n +"${1:-1}" "$W/out.txt" | names | grep -E 'at a time|Resuming|Sweeping|Sizing|more issue|Appraising|not selected|not resumed|nothing in Ready|threw' | cut -c1-260 | sed 's/^/    | /'
}
overlap() { # overlap <role> [from line of turns.log]: turns of that role, and the most open at one moment
  tail -n +"${2:-1}" "$W/turns.log" | awk -v role="$1" '$2 == role' | sort -k4,4n | awk -v role="$1" '
    $1 == "enter" { open += 1; turns += 1; if (open > most) most = open; order = order " +" $3 }
    $1 == "leave" { open -= 1; order = order " -" $3 }
    END { printf "  %s turns: %d; most open at one moment: %d\n", role, turns, most
          if (turns) printf "    order of starts (+issue) and ends (-issue):%s\n", order }'
}
sum() { sha256sum "$W/seed/burn-down-github-issues.config.ts" | cut -c1-64; }
tracker() { echo "  stand-in tracker: $(grep -c ' READ ' "$W/calls.log") read(s), $(grep -c ' WRITE ' "$W/calls.log") write(s), $(grep -c UNHANDLED "$W/calls.log") call(s) it did not know"; }

timeline() { # every held turn's start and end, in order, in seconds since the driver was started
  sort -k4,4n "$W/turns.log" | awk -v t0="$T0" '{ printf "    %6.1f s  %-5s %-9s issue %s\n", ($4 - t0) / 1e9, $1, $2, $3 }'
  [ -s "$W/refused.log" ] && awk -v t0="$T0" '{ printf "    %6.1f s  the tracker refused an issue list read\n", ($1 - t0) / 1e9 }' "$W/refused.log"
  [ -s "$W/labelled.log" ] && awk -v t0="$T0" '{ printf "    %6.1f s  the label %s lands, after the answer to an issue list read\n", ($1 - t0) / 1e9, $2 " " $3 " " $4 " " $5 }' "$W/labelled.log"
  [ -n "${SIGNAL_AT:-}" ] && awk -v t0="$T0" -v at="$SIGNAL_AT" 'BEGIN { printf "    %6.1f s  SIGINT sent to the driver\n", (at - t0) / 1e9 }'
  return 0
}
beside() { # beside <role>: how many coder and prover turns began, and ended, before the first turn of <role> ended
  sort -k4,4n "$W/turns.log" | awk -v role="$1" '
    $1 == "leave" && $2 == role && !done { done = 1 }
    !done && $1 == "enter" && ($2 == "coder" || $2 == "prover") { began += 1 }
    !done && $1 == "leave" && ($2 == "coder" || $2 == "prover") { ended += 1 }
    $1 == "enter" && ($2 == "coder" || $2 == "prover") { all += 1 }
    $1 == "enter" && $2 == role { turns += 1 }
    END { if (!turns) { printf "  no %s turn ran\n", role; exit }
          printf "  lane turns (coder or prover) begun before the first %s turn ended: %d of %d; ended before it: %d\n", role, began, all, ended }'
}
together() { # the most lane turns (coder or prover) open at one moment
  sort -k4,4n "$W/turns.log" | awk '
    ($2 == "coder" || $2 == "prover") && $1 == "enter" { open += 1; turns += 1; if (open > most) most = open }
    ($2 == "coder" || $2 == "prover") && $1 == "leave" { open -= 1 }
    END { printf "  lane turns (coder or prover): %d; most open at one moment: %d\n", turns, most }'
}
lines() { names < "$W/out.txt" | grep -vE '^\s*$' | cut -c1-240 | sed 's/^/    | /'; }
labels() { for n in "$@"; do echo "    issue $n: $(jq -r '[.labels[].name] | join(", ")' "$S/issue-$n.json")"; done; }
wait_for() { # wait_for <pattern in turns.log> [tenths of a second]
  local i=0; while ! grep -q "$1" "$W/turns.log" && [ $i -lt "${2:-600}" ] && kill -0 "$JOB" 2>/dev/null; do sleep 0.1; i=$((i + 1)); done
}

echo "scene $SCENE at $(g -C "$CHECKOUT" rev-parse HEAD); driver arguments after the scene's own: ${*:-(none)}"
echo "the fixture config: $(grep -E '^\s*(concurrency|appraiserConcurrency|maxPoints):' "$W/seed/burn-down-github-issues.config.ts" | tr -s ' ' | tr '\n' ' '); a coder or prover turn holds $HOLD s, a sizing or carving turn $HOLD_SIZING s"
before=$(sum); echo "  sha256 of the config before the run: $before"
echo
case "$SCENE" in
sizing)
  for n in 8 10; do issue "$n" "a piece of work already Ready ($n)"; done
  issue 12 "an unsized piece of work (12)" '[]'
  echo "start: issues 8 and 10 are Ready (sized 2 points); issue 12 is open with no size label; sizing is on"
  T0=$(date +%s%N); drive --limit 9 --silent "$@"; finish
  echo "  the driver's lines about its stages, in the order printed:"; said
  echo "  turns:"; timeline; beside appraiser; together
  echo "  labels at the end:"; labels 8 10 12
  ;;
carve)
  for n in 8 10; do issue "$n" "a piece of work already Ready ($n)"; done
  issue 12 "an unsized piece of work that is too large (12)" '[]'; echo 8 > "$W/points-12"
  echo "start: issues 8 and 10 are Ready (sized 2 points); issue 12 has no size label, and its appraiser will size it 8 points, over the ceiling of 5"
  T0=$(date +%s%N); drive --limit 9 --silent "$@"; finish
  echo "  the driver's lines about its stages, in the order printed:"; said
  echo "  the seats of the carve the size callback started, from its own log: $(names < "$W/lanes/runs/carve.log" | grep -m1 'seats:' | sed -E 's/ \| callbacks.*//; s/^.*seats: //')"
  echo "  the carve's own lines:"; names < "$W/lanes/runs/carve.log" | grep -E '#12 ' | cut -c1-200 | sed 's/^/    | /'
  echo "  turns:"; timeline; beside carver; together
  echo "  labels at the end:"; labels 8 10 12
  ;;
limit)
  issue 8 "a piece of work already Ready (8)"; pulled 7
  echo "start: issue 8 is Ready; issue 7 has an open pull request of the driver's own that nobody is driving; the run is limited to one issue"
  T0=$(date +%s%N); drive --no-appraise --limit 1 --silent "$@"; finish
  echo "  the driver's lines about its stages, in the order printed:"; said
  echo "  turns:"; timeline; together
  ;;
limit-ready)
  for n in 8 10 14; do issue "$n" "a piece of work already Ready ($n)"; done
  echo "start: issues 8, 10, and 14 are Ready; the run is limited to one issue"
  T0=$(date +%s%N); drive --no-appraise --limit 1 --silent "$@"; finish
  echo "  the driver's lines about its stages, in the order printed:"; said
  echo "  turns:"; timeline; together
  ;;
shared)
  for n in 8 10; do issue "$n" "a piece of work already Ready ($n)"; done
  for n in 7 11; do pulled "$n"; done
  echo "start: issues 8 and 10 are Ready; issues 7 and 11 each have an open pull request of the driver's own that nobody is driving"
  T0=$(date +%s%N); drive --no-appraise --limit 9 --silent "$@"; finish
  echo "  the driver's lines about its stages, in the order printed:"; said
  echo "  turns:"; timeline; together
  ;;
idle)
  issue 12 "an unsized piece of work (12)" '[]'
  echo "start: nothing is Ready; issue 12 is open with no size label; sizing is on"
  T0=$(date +%s%N); drive --limit 9 --silent "$@"; finish
  echo "  the driver's lines about its stages, in the order printed:"; said
  echo "  turns:"; timeline; together
  ;;
empty)
  echo "start: no open issue at all; sizing is on"
  T0=$(date +%s%N); drive --limit 9 --silent "$@"; finish
  echo "  the driver's lines about its stages, in the order printed:"; said
  echo "  turns: $(wc -l < "$W/turns.log") line(s)"
  ;;
stop)
  for n in 8 10; do issue "$n" "a piece of work already Ready ($n)"; done
  issue 12 "an unsized piece of work (12)" '[]'
  echo "start: issues 8 and 10 are Ready; issue 12 has no size label; sizing is on; SIGINT goes to the driver half a second after the appraiser's turn opens"
  T0=$(date +%s%N); drive --limit 9 --silent "$@"
  wait_for '^enter appraiser'; sleep 0.5
  mark=$(( $(wc -l < "$W/out.txt") + 1 ))
  SIGNAL_AT=$(date +%s%N); echo "\$ kill -INT <the driver>   # the process this script started"; kill -INT "$JOB"
  finish
  echo "  turns:"; timeline; together
  echo "  everything the driver printed after the signal:"; tail -n +"$mark" "$W/out.txt" | names | grep -vE '^\s*$' | cut -c1-240 | sed 's/^/    | /'
  echo "  labels at the end:"; labels 8 10 12
  echo "  the run's lock file is still there: $([ -e "$W/lanes/runs/loop.lock" ] && echo yes || echo no); lanes left on disk: $(ls -d "$W"/lanes/issue-* 2>/dev/null | wc -l)"
  ;;
stale-claim)
  issue 8 "a piece of work already Ready (8)"
  issue 10 "a piece of work an earlier run died on (10)" '[{"name":"size: 2"},{"name":"loop/working"}]'
  jq '.comments = [{id: "IC_101", dbid: 101, author: {login: "fixture-bot"}, createdAt: "2026-12-25T10:00:00Z",
        body: "<!-- carve-claim kind=working run=earlier-run-1-1 at=2026-12-25T10:00:00.000Z expires=2026-12-25T10:30:00.000Z token=00000000-0000-4000-8000-000000000020 -->"}]' "$S/issue-10.json" > "$S/i.tmp" && mv "$S/i.tmp" "$S/issue-10.json"
  echo "start: issue 8 is Ready; issue 10 is sized 2 points and carries loop/working with one claim comment of an earlier run, expired on 2026-12-25 at 10:30 UTC and never released; sizing is off"
  T0=$(date +%s%N); drive --no-appraise --limit 9 --silent "$@"; finish
  echo "  the driver's lines about its stages, in the order printed:"; said
  echo "  the driver's lines that name issue 10 before its lane starts:"; names < "$W/out.txt" | sed -n '/^#10 a piece of work/q;p' | grep -E '#10|backlog by lane' | cut -c1-200 | sed 's/^/    | /'
  echo "  turns:"; timeline; together
  echo "  labels at the end:"; labels 8 10
  ;;
held-meanwhile)
  for n in 8 10; do issue "$n" "a piece of work already Ready ($n)"; done
  echo "${LABEL_AFTER:-5} 10 loop/skip" > "$W/label-after-issue-list"
  echo "start: issues 8 and 10 are Ready; sizing is off; loop/skip lands on issue 10 straight after the answer to the run's issue list read number ${LABEL_AFTER:-5}"
  T0=$(date +%s%N); drive --no-appraise --limit 9 --silent "$@"; finish
  echo "  issue list reads the driver made: $(wc -l < "$W/issue-list-reads")"
  echo "  the driver's lines about its stages, in the order printed:"; said
  echo "  every line the driver printed that names issue 10:"; names < "$W/out.txt" | grep -E '#10' | cut -c1-240 | sed 's/^/    | /'
  echo "  turns:"; timeline; together
  echo "  labels at the end:"; labels 8 10
  echo "  comments on issue 10 at the end: $(jq '.comments | length' "$S/issue-10.json"); lanes left on disk: $(ls -d "$W"/lanes/issue-* 2>/dev/null | wc -l)"
  ;;
labelled-ready)
  issue 8 "a piece of work already Ready, coded once before (8)" '[{"name":"size: 2"},{"name":"loop/coded-by: fixture"}]'
  issue 10 "a piece of work already Ready (10)"
  issue 12 "an unsized piece of work (12)" '[]'
  echo "start: issues 8 and 10 are Ready (sized 2 points), and issue 8 also carries loop/coded-by: fixture; issue 12 is open with no size label; sizing is on"
  T0=$(date +%s%N); drive --limit 9 --silent "$@"; finish
  echo "  the driver's lines about its stages, in the order printed:"; said
  echo "  turns:"; timeline; beside appraiser; together
  echo "  labels at the end:"; labels 8 10 12
  ;;
board-stale-claim|board-stale-claim-limit|board-stale-claim-only)
  board_on
  issue 8 "a piece of work already Ready (8)"; card 8 B1
  pulled 10
  jq '.labels += [{name: "loop/working"}] | .comments |= map(select(.body | contains("carve-unclaim") | not))' "$S/issue-10.json" > "$S/i.tmp" && mv "$S/i.tmp" "$S/issue-10.json"
  card 10 B1
  limit=9; [ "$SCENE" = board-stale-claim-limit ] && limit=1
  only=(); [ "$SCENE" = board-stale-claim-only ] && only=(--only 10)
  echo "start: a board, with the cards of issues 8 and 10 both in its Ready column. Issue 8 is Ready. Issue 10 has open pull request 12 of the driver's own and carries loop/working: the run that coded it claimed it until 2026-12-25 at 10:30 UTC and never released the claim; sizing is off; --limit $limit${only:+; the run is restricted with --only 10}"
  echo "  the board at the start:"; cards
  echo "  labels at the start:"; labels 8 10
  echo "  the thread of issue 10 at the start:"; thread 10
  T0=$(date +%s%N); drive --no-appraise --limit "$limit" --silent ${only[@]+"${only[@]}"} "$@"; finish
  board_scene_end
  echo "  pull request 12 at the end: $(jq -r '"\(.state), draft: \(.isDraft)"' "$S/pr-12.json"); lanes left on disk: $(ls -d "$W"/lanes/issue-* 2>/dev/null | wc -l)"
  ;;
board-stale-claim-person-pull)
  board_on
  issue 8 "a piece of work already Ready (8)"; card 8 B1
  issue 10 "a piece of work an earlier run died on, which a person then fixed (10)" '[{"name":"size: 2"},{"name":"loop/working"}]'
  jq '.comments = [{id: "IC_101", dbid: 101, author: {login: "fixture-bot"}, createdAt: "2026-12-25T10:00:00Z",
        body: "<!-- carve-claim kind=working run=earlier-run-1-1 at=2026-12-25T10:00:00.000Z expires=2026-12-25T10:30:00.000Z token=00000000-0000-4000-8000-000000000020 -->"}]' "$S/issue-10.json" > "$S/i.tmp" && mv "$S/i.tmp" "$S/issue-10.json"
  g -C "$W/seed" checkout -q -b a-persons-branch main; echo 'export const theirs = 10;' > "$W/seed/src/theirs.ts"
  g -C "$W/seed" add -A; g -C "$W/seed" commit -q -m 'fix: their piece'; g -C "$W/seed" push -q origin a-persons-branch; g -C "$W/seed" checkout -q main
  jq -n '{number: 12, isDraft: false, mergedAt: null, merged: false, headRefName: "a-persons-branch",
    baseRefName: "main", body: "Refs #10", title: "fix: their piece", state: "OPEN", createdAt: "2026-12-25T11:00:00Z",
    author: {login: "a-person"}, isCrossRepository: false, mergeCommit: null, labels: [], prComments: [], files: [],
    url: "https://github.com/example-owner/lift-fixture/pull/12"}' > "$S/pr-12.json"
  card 10 B1
  echo "start: a board, with the cards of issues 8 and 10 both in its Ready column. Issue 8 is Ready. Issue 10 carries loop/working with one working claim of an earlier run, expired on 2026-12-25 at 10:30 UTC and never released, and nothing announced as coded; open pull request 12, by a person on a-persons-branch, owns it (Refs #10); sizing is off"
  echo "  the board at the start:"; cards
  echo "  labels at the start:"; labels 8 10
  echo "  the thread of issue 10 at the start:"; thread 10
  T0=$(date +%s%N); drive --no-appraise --limit 9 --silent "$@"; finish
  board_scene_end
  echo "  pull request 12 at the end: $(jq -r '"\(.state), draft: \(.isDraft)"' "$S/pr-12.json"); lanes left on disk: $(ls -d "$W"/lanes/issue-* 2>/dev/null | wc -l); branches on the remote that end in -10: $(g --git-dir="$W/origin.git" for-each-ref --format='%(refname:short)' 'refs/heads/*-10' | tr '\n' ' ')"
  ;;
board-carving-claim)
  board_on
  issue 8 "a piece of work already Ready (8)"; card 8 B1
  issue 10 "a piece of work a carve died on (10)" '[{"name":"size: 2"},{"name":"loop/carving"}]'
  jq '.comments = [{id: "IC_101", dbid: 101, author: {login: "fixture-bot"}, createdAt: "2026-12-25T10:00:00Z",
        body: "<!-- carve-claim kind=carving run=earlier-run-1-1 at=2026-12-25T10:00:00.000Z expires=2026-12-25T10:30:00.000Z token=00000000-0000-4000-8000-000000000020 -->"}]' "$S/issue-10.json" > "$S/i.tmp" && mv "$S/i.tmp" "$S/issue-10.json"
  card 10 B1
  echo "start: a board, with the cards of issues 8 and 10 both in its Ready column. Issue 8 is Ready. Issue 10 is sized 2 points, has no pull request, and carries loop/carving with one carving claim of an earlier run, expired on 2026-12-25 at 10:30 UTC and never released; sizing is off"
  echo "  the board at the start:"; cards
  echo "  labels at the start:"; labels 8 10
  T0=$(date +%s%N); drive --no-appraise --limit 9 --silent "$@"; finish
  board_scene_end
  ;;
board-live-claim)
  board_on
  issue 8 "a piece of work already Ready (8)"; card 8 B1
  issue 10 "a piece of work another run holds (10)" '[{"name":"size: 2"},{"name":"loop/working"}]'
  at=$(date -u +%Y-%m-%dT%H:%M:%S.000Z); expires=$(date -u -d '+30 minutes' +%Y-%m-%dT%H:%M:%S.000Z)
  jq --arg at "$at" --arg expires "$expires" '.comments = [{id: "IC_101", dbid: 101, author: {login: "fixture-bot"}, createdAt: $at,
        body: "<!-- carve-claim kind=working run=another-run-1-1 at=\($at) expires=\($expires) token=00000000-0000-4000-8000-000000000020 -->"}]' "$S/issue-10.json" > "$S/i.tmp" && mv "$S/i.tmp" "$S/issue-10.json"
  card 10 B1
  echo "start: a board, with the cards of issues 8 and 10 both in its Ready column. Issue 8 is Ready. Issue 10 is sized 2 points, has no pull request, and carries loop/working with another run's working claim, made as the scene starts and expiring 30 minutes later; sizing is off"
  echo "  the board at the start:"; cards
  echo "  labels at the start:"; labels 8 10
  T0=$(date +%s%N); drive --no-appraise --limit 9 --silent "$@"; finish
  board_scene_end
  ;;
closed-lane|dirty-lane)
  for n in 8 10; do issue "$n" "a piece of work already Ready ($n)"; done
  issue 12 "an unsized piece of work (12)" '[]'
  issue 20 "a piece of work an earlier run left a lane for (20)"
  if [ "$SCENE" = closed-lane ]; then
    jq '.state = "CLOSED" | .stateReason = "COMPLETED" | .closedAt = "2026-12-25T11:00:00Z"' "$S/issue-20.json" > "$S/i.tmp" && mv "$S/i.tmp" "$S/issue-20.json"
  fi
  # The lane an earlier run left: a worktree of the fixture repository on a branch of its own, under
  # the lane root, holding one file that was never committed. No pull request and no claim.
  mkdir -p "$W/lanes"
  g -C "$W/seed" worktree add -q -b fix/an-abandoned-change-20 "$W/lanes/issue-20" main
  echo 'export const left = 20;' > "$W/lanes/issue-20/src/left-uncommitted.ts"
  echo "start: issues 8 and 10 are Ready (sized 2 points); issue 12 is open with no size label; sizing is on; issue 20 is $([ "$SCENE" = closed-lane ] && echo closed || echo 'open and Ready (sized 2 points)'); a lane directory for issue 20 is on disk with one uncommitted file (src/left-uncommitted.ts) and no pull request"
  echo "  lane directories on disk at the start: $(ls -d "$W"/lanes/issue-* 2>/dev/null | sed "s#$W#<W>#g" | tr '\n' ' ')"
  T0=$(date +%s%N); drive --limit 9 --silent "$@"; finish
  echo "  the driver's lines from its start-up clean-up, in the order printed:"; names < "$W/out.txt" | grep -E 'reconcile:' | sed -E 's#(refs/loop/rescued/issue-20/)[0-9a-f]{12}#\1<sha12>#' | cut -c1-260 | sed 's/^/    | /'
  echo "  the driver's lines about its stages, in the order printed:"; said
  echo "  every other line the driver printed that names issue 20:"; names < "$W/out.txt" | grep -E '#20' | grep -vE 'reconcile:' | cut -c1-240 | sed 's/^/    | /'
  echo "  turns:"; timeline; beside appraiser; together
  echo "  coder turns on issue 20: $(grep -c '^enter coder 20 ' "$W/turns.log")"
  echo "  labels at the end:"; labels 8 10 12 20
  echo "  the lane directory of issue 20 is still on disk: $([ -e "$W/lanes/issue-20" ] && echo yes || echo no); src/left-uncommitted.ts is still in it: $([ -e "$W/lanes/issue-20/src/left-uncommitted.ts" ] && echo yes || echo no)"
  echo "  refs under refs/loop/rescued in the fixture repository at the end:"
  g -C "$W/seed" for-each-ref --format='%(refname)' refs/loop/rescued | sed -E 's#/[0-9a-f]{12}$#/<sha12>#' | sed 's/^/    | /'
  for ref in $(g -C "$W/seed" for-each-ref --format='%(refname)' refs/loop/rescued); do
    echo "    files the kept commit holds that main does not: $(g -C "$W/seed" diff --name-only main "$ref" | tr '\n' ' ')"
  done
  ;;
refused)
  for n in 8 10; do issue "$n" "a piece of work already Ready ($n)"; done
  echo "${REFUSE_FROM:-6}" > "$W/refuse-issue-list-from"
  echo "start: issues 8 and 10 are Ready; sizing is off; the tracker refuses the run's issue list read number ${REFUSE_FROM:-6} and every one after it"
  T0=$(date +%s%N); drive --no-appraise --limit 9 --silent "$@"; finish
  echo "  issue list reads the driver made: $(wc -l < "$W/issue-list-reads"), refused: $(wc -l < "$W/refused.log" 2>/dev/null || echo 0)"
  echo "  turns:"; timeline; together
  echo "  everything the driver printed:"; lines
  echo "  labels at the end:"; labels 8 10
  ;;
*) echo "unknown scene $SCENE"; exit 2 ;;
esac
tracker
after=$(sum); echo "  sha256 of the config after the run:  $after ($([ "$before" = "$after" ] && echo unchanged || echo CHANGED))"
echo "world=$W" >&2
