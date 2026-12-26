#!/usr/bin/env bash
# Runs the burn-down driver (skills/burn-down-github-issues/loop.ts) of one checkout, unmodified, in
# a throwaway fixture repository against a stand-in gh, and counts how many seat turns are live at
# once. No model runs and nothing reaches GitHub: the seats are the collection's own fixture engine,
# and the tracker is files in a temporary directory.
#
#   00316-2026-12-25-concurrency-e2e.sh <checkout> <scene> [driver arguments...]
#
# Needs 00307-2026-12-25-lift-e2e-stand-in-gh-v2.sh (on the evidence branch) beside it, or named by
# STAND_IN, and bun, git, jq, and flock on PATH. Each run makes one new directory under
# ${TMPDIR:-/tmp}/concurrency-e2e-worlds (TOP names another place) and leaves it there. The fixture
# repository's config says `concurrency: 2` and `appraiserConcurrency: 3` in every scene; the driver
# arguments after the scene are what vary.
#
# Every held seat turn writes a line when it starts and a line when it ends, holds HOLD seconds
# (default 2) in between, and the script counts the most turns of one role open at the same moment.
#
# Scenes:
#   work        five Ready issues (8, 10, 12, 14, 16), sizing off; each coder holds, then fails its
#               turn, so every lane settles without a pull request
#   arrival     two Ready issues (8, 10); while the first coder turn is open, issues 12, 14, and
#               16 are filed, already sized, and join the run as lanes settle
#   driverless  four issues (7, 11, 15, 19), each with an open pull request of the driver's own that
#               nobody is driving; each prover holds, then fails its turn (a dead letter)
#   sizing      four issues with no size label (8, 10, 12, 14), sizing on; each appraiser holds, then
#               sizes its issue 2 points; the four are then worked as in `work`
#   cli         no scene of work: a list of argument rows, each one start of the driver run to its
#               exit, with its exit status, its stderr, and the tracker calls made during it
#   stranded    four issues with a pull request each; a first run of the same driver (always started
#               with --concurrency 4) takes all four to "approved, waiting on checks" and is killed
#               there; its claims are aged past their lease, the checks turn green, and a second run
#               with the given arguments resumes the four lanes left on disk; each reviewer holds
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
CHECKOUT=$(cd "$1" && pwd); SCENE=$2; shift 2
SKILLS=$CHECKOUT/skills
STAND_IN=${STAND_IN:-$HERE/00307-2026-12-25-lift-e2e-stand-in-gh-v2.sh}
HOLD=${HOLD:-2}
TOP=${TOP:-${TMPDIR:-/tmp}/concurrency-e2e-worlds}; mkdir -p "$TOP"
REAL_GIT=$(command -v git)
g() { "$REAL_GIT" -c user.name=fixture -c user.email=fixture@example.invalid -c commit.gpgsign=false "$@"; }

W=$(mktemp -d "$TOP/world-XXXXXX"); S=$W/state
mkdir -p "$W/bin" "$S" "$W/answers" "$W/answers2" "$W/seed"
cp "$STAND_IN" "$W/bin/gh"; chmod +x "$W/bin/gh"
# One line per start and end of a held turn: <enter|leave> <role> <issue> <nanoseconds>.
cat > "$W/bin/stamp" <<'SH'
#!/bin/sh
echo "$1 $2 $3 $(date +%s%N)" >> "$SCENE_W/turns.log"
SH
chmod +x "$W/bin/stamp"
export SCENE_W=$W HOLD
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
stamp enter appraiser "$n"; sleep "$HOLD"; stamp leave appraiser "$n"
for f in loop-appraisal.json "${LOOP_RESULT_DIR:-.}/loop-appraisal.json"; do [ -e "$f" ] && sed -i "s/\"issue\":0/\"issue\":$n/" "$f"; done
exit 0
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

names() {
  sed -E -e "s#$W#<W>#g" -e "s#$SKILLS#<skills>#g" -e 's/\x1b\[[0-9;]*m//g' -e 's/^[0-9]{2}:[0-9]{2}:[0-9]{2}  //'
}
drive() { # drive <arguments...>: starts the driver in the background; its output goes to out.txt
  echo "\$ bun <skills>/burn-down-github-issues/loop.ts $*   # started in the fixture repository"
  ( cd "$W/seed" && exec env SCENE_W="$W" HOLD="$HOLD" PATH="$W/bin:$PATH" NO_COLOR=1 \
      GIT_AUTHOR_NAME=fixture GIT_AUTHOR_EMAIL=fixture@example.invalid GIT_COMMITTER_NAME=fixture GIT_COMMITTER_EMAIL=fixture@example.invalid \
      bun "$SKILLS/burn-down-github-issues/loop.ts" "$@" ) >> "$W/out.txt" 2>&1 &
  JOB=$!
}
finish() {
  local i=0; while kill -0 "$JOB" 2>/dev/null && [ $i -lt 3000 ]; do sleep 0.1; i=$((i + 1)); done
  if kill -0 "$JOB" 2>/dev/null; then echo "  (the driver is still running after 300 s; stopping the process this script started)"; kill -9 "$JOB"; fi
  wait "$JOB" 2>/dev/null; echo "  the driver exited with status $?"
}
said() { # the driver's own lines about how many it takes at once, and any refusal of its arguments
  tail -n +"${1:-1}" "$W/out.txt" | names | grep -E 'at a time|Resuming|expects|unknown flag|needs a value|nothing in Ready' | sed 's/^/    | /'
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

echo "scene $SCENE at $(g -C "$CHECKOUT" rev-parse HEAD); driver arguments after the scene's own: ${*:-(none)}"
echo "the fixture config: $(grep -E '^\s*(concurrency|appraiserConcurrency):' "$W/seed/burn-down-github-issues.config.ts" | tr -s ' ' | tr '\n' ' ')"
before=$(sum); echo "  sha256 of the config before the run: $before"
echo
case "$SCENE" in
work)
  for n in 8 10 12 14 16; do issue "$n" "a new piece of work ($n)"; done
  echo "start: issues 8, 10, 12, 14, and 16 are Ready"
  drive --no-appraise --limit 9 --silent "$@"; finish
  said; overlap coder
  ;;
arrival)
  for n in 8 10; do issue "$n" "a new piece of work ($n)"; done
  echo "start: issues 8 and 10 are Ready"
  drive --no-appraise --limit 9 --silent "$@"
  i=0; while ! grep -q '^enter coder' "$W/turns.log" && [ $i -lt 600 ] && kill -0 "$JOB" 2>/dev/null; do sleep 0.1; i=$((i + 1)); done
  echo "(while the first coder turn is open, a person files issues 12, 14, and 16, each sized 2 points)"
  for n in 12 14 16; do issue "$n" "a piece of work filed during the run ($n)"; done
  finish
  said; overlap coder
  ;;
driverless)
  for n in 7 11 15 19; do pulled "$n"; done
  echo "start: issues 7, 11, 15, and 19 each have an open pull request of the driver's own that nobody is driving"
  drive --no-appraise --limit 9 --silent "$@"; finish
  said; overlap prover
  echo "  dead-letter labels at the end: $(for n in 7 11 15 19; do jq -r '[.labels[].name | select(startswith("loop/dlq"))] | length' "$S/issue-$n.json"; done | paste -sd+ | bc) of 4 issues"
  ;;
sizing)
  for n in 8 10 12 14; do issue "$n" "an unsized piece of work ($n)" '[]'; done
  echo "start: issues 8, 10, 12, and 14 are open with no size label; sizing is on"
  drive --limit 9 --silent "$@"; finish
  said; overlap appraiser; overlap coder
  echo "  size labels at the end: $(for n in 8 10 12 14; do jq -r '[.labels[].name | select(startswith("size:"))] | join(",")' "$S/issue-$n.json"; done | paste -sd' ')"
  ;;
stranded)
  for n in 7 11 15 19; do pulled "$n"; done
  : > "$W/prover-may-pass"; running
  echo "start: issues 7, 11, 15, and 19 each have an open pull request; the required check is still running"
  echo "first run (always --concurrency 4, so all four lanes reach the wait on checks together):"
  drive --no-appraise --limit 9 --silent --concurrency 4
  i=0; while { [ "$(grep -c '^leave reviewer' "$W/turns.log")" -lt 4 ] || [ "$(grep -c 'review: merge' "$W/out.txt")" -lt 4 ] || ! grep -q 'checks still unfinished' "$W/out.txt"; } && [ $i -lt 1200 ] && kill -0 "$JOB" 2>/dev/null; do sleep 0.1; i=$((i + 1)); done
  sleep 1
  echo "  the first run's turns:"; overlap prover; overlap reviewer
  echo "  its lines about the reviews and the wait:"; names < "$W/out.txt" | grep -E 'review: |checks still unfinished|waiting for the landing line' | sed 's/^/    | /'
  echo "\$ kill -KILL <the first run's driver>   # the process this script started"
  kill -KILL "$JOB"; wait "$JOB" 2>/dev/null; echo "  the first run exited with status $?"
  said
  echo "  lanes left on disk: $(ls -d "$W"/lanes/issue-* 2>/dev/null | wc -l)"
  for f in "$S"/issue-*.json; do
    jq '.comments |= map(.body |= gsub("expires=20[0-9-]+T[0-9:.]+Z"; "expires=2026-12-25T10:30:00.000Z"))' "$f" > "$f.tmp" && mv "$f.tmp" "$f"
  done
  green; rm -f "$W/lanes/runs/loop.lock"
  echo "(every claim on the tracker is aged past its lease, and the required check is now green)"
  mark=$(( $(wc -l < "$W/out.txt") + 1 )); tmark=$(( $(wc -l < "$W/turns.log") + 1 ))
  echo; echo "second run:"
  drive --no-appraise --limit 9 --silent "$@"; finish
  said "$mark"; overlap reviewer "$tmark"; overlap prover "$tmark"
  echo "  pull requests merged at the end: $(for p in 9 13 17 21; do jq -r .state "$S/pr-$p.json"; done | grep -c MERGED) of 4"
  ;;
cli)
  for n in 8 10; do issue "$n" "a new piece of work ($n)"; done
  echo "start: issues 8 and 10 are Ready; each row below is one start of the driver, run to its exit (time limit 120 s)"
  row() { # row <arguments...>: one start of the driver with exactly these arguments
    local shown='' w reads writes status
    for w in "$@"; do case "$w" in ''|*' '*) shown="$shown '$w'" ;; *) shown="$shown $w" ;; esac; done
    reads=$(grep -c ' READ ' "$W/calls.log"); writes=$(grep -c ' WRITE ' "$W/calls.log")
    ( cd "$W/seed" && exec env SCENE_W="$W" HOLD=0 PATH="$W/bin:$PATH" NO_COLOR=1 \
        GIT_AUTHOR_NAME=fixture GIT_AUTHOR_EMAIL=fixture@example.invalid GIT_COMMITTER_NAME=fixture GIT_COMMITTER_EMAIL=fixture@example.invalid \
        timeout -s KILL 120 bun "$SKILLS/burn-down-github-issues/loop.ts" "$@" ) > "$W/row.out" 2> "$W/row.err"
    status=$?
    echo "\$ bun <skills>/burn-down-github-issues/loop.ts$shown"
    echo "  exit $status; stdout $(wc -l < "$W/row.out") line(s), stderr $(wc -l < "$W/row.err") line(s); tracker calls during it: $(( $(grep -c ' READ ' "$W/calls.log") - reads )) read(s), $(( $(grep -c ' WRITE ' "$W/calls.log") - writes )) write(s); a run directory exists: $([ -d "$W/lanes/runs" ] && echo yes || echo no)"
    names < "$W/row.err" | head -3 | sed 's/^/    stderr | /'
    names < "$W/row.out" | grep -nE "${SHOW:-concurrency|at a time|module\(s\) reachable}" | head -6 | sed 's/^/    stdout line /'
  }
  row --help
  row --concurrency
  row --concurrency --dry-run
  row --concurrency=3
  for v in 0 -1 1.5 abc ''; do row --concurrency "$v"; done
  row --concurrency 0 --closure src/greeting.ts
  row --concurrency 1 --closure src/greeting.ts
  row --closure src/greeting.ts
  SHOW='at a time|would|rehears' row --dry-run --no-appraise --silent --concurrency 1
  SHOW='at a time|would|rehears' row --dry-run --no-appraise --silent
  ;;
*) echo "unknown scene $SCENE"; exit 2 ;;
esac
tracker
after=$(sum); echo "  sha256 of the config after the run:  $after ($([ "$before" = "$after" ] && echo unchanged || echo CHANGED))"
echo "  the config still reads: $(grep -E '^\s*(concurrency|appraiserConcurrency):' "$W/seed/burn-down-github-issues.config.ts" | tr -s ' ' | tr '\n' ' ')"
echo "world=$W" >&2
