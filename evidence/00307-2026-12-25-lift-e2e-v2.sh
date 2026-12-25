#!/usr/bin/env bash
# Runs the burn-down driver (skills/burn-down-github-issues/loop.ts) of one checkout, unmodified, in
# a throwaway fixture repository against a stand-in gh, and lifts a dead letter while the run is
# going. No model runs and nothing reaches GitHub: the seats are the collection's own fixture
# engine, and the tracker is files in a temporary directory.
#
#   00307-2026-12-25-lift-e2e-v2.sh <checkout> <scene>
#
# Needs 00307-2026-12-25-lift-e2e-stand-in-gh-v2.sh beside it, and bun, git, jq, and flock on PATH. Each
# run makes one new directory under ${TMPDIR:-/tmp}/lift-e2e-worlds (TOP names another place) and
# leaves it there. In the output the fixture directory prints as <W>, the checkout's skills folder
# as <skills>, the pull request's first commit as <A>, any later commit as <B>; times, run ids,
# tokens, and durations are replaced by names so two runs compare line by line.
#
# Scenes:
#   W  the run writes the letter itself, a person lifts it while two other lanes are busy
#   S  the letter is standing when the run starts (an earlier run of the same driver wrote it)
#   N  as W, but nobody lifts the letter (control)
#   Q  as W, but the lift comes before any refill of the run has seen the letter
#   L  as W, with --limit 3: the start's resume and the two new issues spend the limit before the lift
#   P  two letters lifted, room under --limit for one
#   R  as S, then the resumed pull request is dead-lettered again by the run and lifted a second time
#   C  as W, but another run's claim and its working label are on the issue by the time the lift is seen
#   D  as C, with the other run's claim on the thread and its working label not yet on the issue
# Added in this version (the scenes above are unchanged):
#   A  sizing is on; the run writes the letter; a new unsized issue arrives; the letter is lifted while
#      the first refill that reads the letter is sizing that issue
#   The rest are scene W with one more act by a person at the moment of the lift:
#   B  the label is put back before the next refill
#   H  a needs-human label is added          U  a loop/paused label is added
#   X  pull request 9 is closed              Z  issue 7 is closed
#   O  the issue is re-sized over the ceiling
#   M  (scene control) pull request 9 is shown as opened by another login
#   K  a person checks the branch out at the lane's path and locks that worktree
#   Y  a person checks the branch out at the lane's path and leaves an untracked file there
#   F  the line switch is set to finish      T  the driver is sent an interrupt (the run is stopping)
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
CHECKOUT=$(cd "$1" && pwd); SCENE=$2
SKILLS=$CHECKOUT/skills
TOP=${TOP:-${TMPDIR:-/tmp}/lift-e2e-worlds}; mkdir -p "$TOP"
REAL_GIT=$(command -v git)
g() { "$REAL_GIT" -c user.name=fixture -c user.email=fixture@example.invalid -c commit.gpgsign=false "$@"; }
BRANCH=fix/a-proved-change-7

W=$(mktemp -d "$TOP/world-XXXXXX"); S=$W/state
mkdir -p "$W/bin" "$S" "$W/answers" "$W/answers2" "$W/seed"
cp "$HERE/00307-2026-12-25-lift-e2e-stand-in-gh-v2.sh" "$W/bin/gh"; chmod +x "$W/bin/gh"
export SCENE_W=$W
g init -q --bare -b main "$W/origin.git"
g -C "$W/seed" init -q -b main
cat > "$W/seed/burn-down-github-issues.config.ts" <<CONFIG
export default {
  maxPoints: 5,
  checksTimeoutMinutes: 1,
  requiredChecks: ['build'],
  agentTimeoutMinutes: 5,
  maxWorkerAttempts: 1,
  concurrency: 2,
  seats: {
    appraiser: 'fixture:$W/answers/verdict.json', confirmer: 'fixture2:$W/answers2/review.json',
    callback: 'fixture:$W/answers/verdict.json', walker: 'fixture:$W/answers/verdict.json',
    worker: 'fixture:$W/answers/verdict.json', reviewer: 'fixture2:$W/answers2/review.json',
  },
  project: {
    name: 'lift-fixture',
    repo: 'example-owner/lift-fixture',
    remote: 'origin',
    baseBranch: 'main',
    evidenceBranch: '__evidence_locker__',
    checkCommand: 'true',
    installCommand: 'true',
    conventionDocs: [],
    sizingScale: 'the Fibonacci point scale',
    sharedServices: [],
    portBase: 46299,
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
g -C "$W/seed" checkout -q -b "$BRANCH"
sed -i 's/"hello"/"hello, world"/' "$W/seed/src/greeting.ts"
g -C "$W/seed" commit -q -am 'fix: greet the world'; g -C "$W/seed" push -q origin "$BRANCH"
A=$(g -C "$W/seed" rev-parse HEAD)
g -C "$W/seed" checkout -q main

# Fixture answers. One worker seat fills the coder's and the prover's roles.
# The prover fails its turn until the file prover-may-pass exists; then it proves the head.
echo '{}' > "$W/answers/verdict.json"
echo '{"issue":7,"verdict":"proved","reason":"the change holds on this head","pr":9,"sha":"SHA","touches":["code"],"gateRun":{"command":"true","sha":"SHA","exitCode":0}}' > "$W/answers/verdict.prover.json"
cat > "$W/answers/verdict.prover.sh" <<'SH'
n=$(basename "$PWD" | grep -o '[0-9]*$'); pr=$((n + 2))
gh turn prover "in $(basename "$PWD")"
if [ ! -e "$SCENE_W/prover-may-pass" ]; then
  rm -f "${LOOP_RESULT_DIR:-.}/loop-proof.json"; echo 'fixture prover: this turn fails' >&2; exit 1
fi
sed -i "s/SHA/$(git rev-parse HEAD)/g; s/\"issue\":7/\"issue\":$n/; s/\"pr\":9/\"pr\":$pr/" "${LOOP_RESULT_DIR:-.}/loop-proof.json"
gh pr ready $pr
SH
# A resumed pull request whose thread holds the driver's own stop goes back to the coder with that
# stop as its brief; this answer makes one commit on the lane and pushes it.
echo '{"issue":7,"verdict":"coded","reason":"answered the stop on the thread","branch":"BRANCH","sha":"SHA","gated":"SHA","handoff":"one more line in src/greeting.ts","touches":["code"]}' > "$W/answers/verdict.coder-revise.json"
sed -i "s#BRANCH#$BRANCH#" "$W/answers/verdict.coder-revise.json"
cat > "$W/answers/verdict.coder-revise.sh" <<'SH'
set -e
n=$(basename "$PWD" | grep -o '[0-9]*$')
gh turn coder-revise "in $(basename "$PWD")"
if [ -e "$SCENE_W/revise-fails" ]; then
  rm -f "${LOOP_RESULT_DIR:-.}/loop-code.json"; echo 'fixture coder-revise: this turn fails' >&2; exit 1
fi
echo '// revised' > "src/revised-$n.ts"; git add "src/revised-$n.ts"
git -c user.name=fixture -c user.email=fixture@example.invalid -c commit.gpgsign=false commit -q -m 'fix: answer the stop'
git push -q origin HEAD
sed -i "s/SHA/$(git rev-parse HEAD)/g; s/\"issue\":7/\"issue\":$n/; s#\"branch\":\"[^\"]*\"#\"branch\":\"$(git rev-parse --abbrev-ref HEAD)\"#" "${LOOP_RESULT_DIR:-.}/loop-code.json"
SH
# The coder of a new issue waits until the harness releases that issue, then fails its turn, so the
# lane settles without a pull request.
cat > "$W/answers/verdict.coder.sh" <<'SH'
n=$(basename "$PWD" | grep -o '[0-9]*$')
gh turn coder "in $(basename "$PWD")"
: > "$SCENE_W/state/coding-$n"
i=0; while [ ! -e "$SCENE_W/state/release-$n" ] && [ $i -lt 2400 ]; do sleep 0.1; i=$((i + 1)); done
rm -f "${LOOP_RESULT_DIR:-.}/loop-code.json"; echo "fixture coder: this turn fails (issue $n)" >&2; exit 1
SH
echo '{"pr":9,"decision":"merge","adequacy":"the fixture reviewer accepts this head","confidence":"high","blocking":[],"touches":["code"]}' > "$W/answers2/review.json"
cat > "$W/answers2/review.reviewer.sh" <<'SH'
n=$(basename "$PWD" | grep -o '[0-9]*$')
gh turn reviewer "in $(basename "$PWD")"
sed -i "s/\"pr\":9/\"pr\":$((n + 2))/" "${LOOP_RESULT_DIR:-.}/loop-review.json"
SH

# The appraiser of a new issue says it has started, waits until the harness releases the sizing, and
# sizes the issue 2 points.
echo '{"issue":12,"verdict":"valid","points":2,"reason":"a small, well-bounded change","touches":[]}' > "$W/answers/verdict.appraiser.json"
cat > "$W/answers/verdict.appraiser.sh" <<'SH'
gh turn appraiser "of issue 12"
: > "$SCENE_W/state/sizing-12"
i=0; while [ ! -e "$SCENE_W/state/release-sizing-12" ] && [ $i -lt 2400 ]; do sleep 0.1; i=$((i + 1)); done
SH
echo 0 > "$S/seq"; echo 100 > "$S/next-id"; : > "$W/calls.log"
echo '{"login":"fixture-bot"}' > "$S/user.json"
echo '{"data":{"repository":{}}}' > "$S/blocker-states.json"
coded="<!-- loop-step coded run=earlier-run-1-1 branch=$BRANCH sha=$A gated=$A touches=code maker=fixture -->
**Coded** at \`${A:0:12}\` on \`$BRANCH\`; proving next."
claim='<!-- carve-claim kind=working run=earlier-run-1-1 at=2026-12-25T10:00:00.000Z expires=2026-12-25T10:30:00.000Z token=00000000-0000-4000-8000-000000000001 -->'
unclaim='<!-- carve-unclaim kind=working run=earlier-run-1-1 -->'
issue() { # issue <number> <title> [comments json]
  jq -n --argjson n "$1" --arg t "$2" --argjson comments "${3:-[]}" '
    {number: $n, title: $t, author: {login: "a-person"}, assignees: [],
     body: "the issue body", state: "OPEN", stateReason: null, labels: [{name: "size: 2"}],
     createdAt: "2026-12-2\($n - 6)T10:00:00Z", updatedAt: "2026-12-2\($n - 6)T10:00:00Z", closedAt: null, parent: null, subIssues: [],
     subIssuesSummary: {total: 0, completed: 0, percentCompleted: 0}, blockedBy: [], milestone: null,
     comments: $comments,
     url: "https://github.com/example-owner/lift-fixture/issues/\($n)"}' > "$S/issue-$1.json"
}
# Issue 7 has a pull request the driver's own earlier run opened and left with nobody driving it.
issue 7 'a change with a pull request' "$(jq -n --arg claim "$claim" --arg coded "$coded" --arg unclaim "$unclaim" '
  def c($n; $b): {id: "IC_\($n)", dbid: $n, author: {login: "fixture-bot"}, body: $b, createdAt: "2026-12-25T10:0\($n - 90):00Z"};
  [c(91; $claim), c(92; $coded), c(93; $unclaim)]')"
jq '.labels += [{name: "loop/coded-by: fixture"}]' "$S/issue-7.json" > "$S/i.tmp" && mv "$S/i.tmp" "$S/issue-7.json"
jq -n --arg b "$BRANCH" '{number: 9, isDraft: false, mergedAt: null, merged: false, headRefName: $b,
  baseRefName: "main", body: "Refs #7", title: "fix: a proved change", state: "OPEN", createdAt: "2026-12-25T10:01:30Z",
  author: {login: "fixture-bot"}, isCrossRepository: false, mergeCommit: null, labels: [], prComments: [], files: [],
  url: "https://github.com/example-owner/lift-fixture/pull/9"}' > "$S/pr-9.json"
second_pull() { # issue 11 with pull request 13, in the same condition as issue 7 with pull request 9
  local b=fix/another-proved-change-11 a
  g -C "$W/seed" checkout -q -b "$b" main; echo 'export const closing = "bye";' > "$W/seed/src/closing.ts"
  g -C "$W/seed" add -A; g -C "$W/seed" commit -q -m 'fix: say goodbye'; g -C "$W/seed" push -q origin "$b"
  a=$(g -C "$W/seed" rev-parse HEAD); g -C "$W/seed" checkout -q main
  jq --arg from "$BRANCH" --arg to "$b" --arg A "$A" --arg a "$a" '.number = 11 | .title = "another change with a pull request"
    | .url |= sub("/7$"; "/11") | .comments |= map(.dbid += 10 | .id = "IC_\(.dbid)" | .body |= (gsub($from; $to) | gsub($A; $a) | gsub($A[0:12]; $a[0:12])))' "$S/issue-7.json" > "$S/issue-11.json"
  jq --arg b "$b" '.number = 13 | .headRefName = $b | .body = "Refs #11" | .title = "fix: another proved change" | .url |= sub("/9$"; "/13")' "$S/pr-9.json" > "$S/pr-13.json"
}
echo '[{"__typename":"CheckRun","workflowName":"CI","detailsUrl":"https://example.invalid/run","startedAt":"2026-12-25T09:30:00Z","completedAt":"2026-12-25T09:40:00Z","name":"build","status":"COMPLETED","conclusion":"SUCCESS"}]' > "$S/checks.json"
echo '[{"total_count":1,"check_suites":[{"id":1,"status":"completed","conclusion":"success","latest_check_runs_count":1,"app":{"slug":"github-actions"}}]}]' > "$S/suites.json"
(cd "$W/seed" && PATH="$W/bin:$PATH" bun -e "
  const { loopLabels } = await import('$SKILLS/fix-github-issue/lib/labels.ts');
  console.log(JSON.stringify(loopLabels().map(([name]) => ({ name }))));") > "$S/labels.json"

names() {
  sed -E -e "s/$A/<A>/g" -e "s/${A:0:12}/<A>/g" -e "s/${A:0:10}/<A>/g" -e "s/${A:0:9}/<A>/g" -e "s/${A:0:7}/<A>/g" \
    -e "s#$W#<W>#g" -e "s#$SKILLS#<skills>#g" -e 's/\x1b\[[0-9;]*m//g' -e 's/^[0-9]{2}:[0-9]{2}:[0-9]{2}  //' \
    -e 's/20[0-9]{2}-[0-9]{2}-[0-9]{2}T[0-9:.]+Z/<time>/g' -e 's/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/<token>/g' \
    -e 's/run=[A-Za-z0-9._-]+-[0-9]+-[0-9]+/run=<run>/g' -e 's/-(prover|reviewer|appraiser|coder[a-z-]*)-[0-9]+\.log/-\1-<n>.log/g' -e 's/in [0-9.]+ ?(ms|s)\b/in <time>/g' \
    -e 's/\b[0-9]+(\.[0-9]+)? ?(ms|s|seconds?|minutes?)\b/<duration>/g' -e 's/\b[0-9a-f]{40}\b/<B>/g' -e 's/coded at [0-9a-f]{12}/coded at <B>/' -e 's/scope [a-z0-9_-]+\.scope/scope <scope>/g' -e 's/in loop-[a-z0-9_-]+\.scope/in <scope>/g'
}
state() {
  echo "  issue $1: $(jq -r .state "$S/issue-$1.json"), labels $(jq -c '[.labels[].name]' "$S/issue-$1.json")"
}
pull_state() {
  local head; head=$(g --git-dir="$W/origin.git" rev-parse -q --verify "refs/heads/$BRANCH" 2>/dev/null) || head='(branch deleted)'
  echo "  pull request 9: $(jq -r .state "$S/pr-9.json"), draft $(jq -r .isDraft "$S/pr-9.json"), labels $(jq -c '[.labels[].name]' "$S/pr-9.json"), head $head" | names
  echo "  main on the remote: $(g --git-dir="$W/origin.git" log -1 --format='%s' refs/heads/main), $(g --git-dir="$W/origin.git" rev-list --count --merges refs/heads/main) merge commit(s)"
}
turns() { echo "  seat turns so far: appraiser $(grep -c 'TURN  appraiser' "$W/calls.log"), prover $(grep -c 'TURN  prover' "$W/calls.log"), reviewer $(grep -c 'TURN  reviewer' "$W/calls.log"), coder $(grep -c 'TURN  coder ' "$W/calls.log"), coder-revise $(grep -c 'TURN  coder-revise' "$W/calls.log"); calls the stand-in did not know: $(grep -c UNHANDLED "$W/calls.log")"; }
wait_file() { local i=0; while [ ! -e "$1" ] && [ $i -lt ${2:-900} ]; do sleep 0.1; i=$((i + 1)); done; [ -e "$1" ]; }
wait_log() { # wait_log <pattern>: until the driver's output holds a line matching it
  local i=0; while ! grep -qE "$1" "$W/out.txt" 2>/dev/null && [ $i -lt ${2:-900} ]; do sleep 0.1; i=$((i + 1)); done; grep -qE "$1" "$W/out.txt"
}
wait_count() { # wait_count <pattern> <n>: until the driver's output holds n lines matching it
  local i=0; while [ "$(grep -cE "$1" "$W/out.txt" 2>/dev/null)" -lt "$2" ] && [ $i -lt ${3:-900} ]; do sleep 0.1; i=$((i + 1)); done; [ "$(grep -cE "$1" "$W/out.txt")" -ge "$2" ]
}
drive() { # drive <limit>: starts the driver in the background; its output goes to out.txt
  ( cd "$W/seed" && exec env SCENE_W="$W" PATH="$W/bin:$PATH" NO_COLOR=1 \
      GIT_AUTHOR_NAME=fixture GIT_AUTHOR_EMAIL=fixture@example.invalid GIT_COMMITTER_NAME=fixture GIT_COMMITTER_EMAIL=fixture@example.invalid \
      bun "$SKILLS/burn-down-github-issues/loop.ts" ${2---no-appraise} --limit "$1" --silent ) >> "$W/out.txt" 2>&1 &
  JOB=$!
  echo "\$ bun <skills>/burn-down-github-issues/loop.ts ${2---no-appraise} --limit $1 --silent   # started in the fixture repository" | sed 's/  */ /g; s/ # started/   # started/'
}
finish() {
  local i=0; while kill -0 "$JOB" 2>/dev/null && [ $i -lt 1800 ]; do sleep 0.1; i=$((i + 1)); done
  if kill -0 "$JOB" 2>/dev/null; then echo "  (the driver is still running after 180 s; stopping the process this script started)"; kill -9 "$JOB"; fi
  wait "$JOB" 2>/dev/null; echo "  the driver exited with status $?"
}
lines_since() { # the driver's lines about issue 7 and the work phase, from line $1 of its output
  tail -n +"$1" "$W/out.txt" | names | grep -E '#7|#8|#10|#11|#12|#14|PR #9|PR #13|Working|idle|Nothing|limit|resum|Resum|dead|Apprais|apprais|leaving|line is|stopp' | sed 's/^/    | /'
}
brief() { grep -vE '^    \|   (claim|label|mark|comment|unclaim|unlabel|clear|return|running)'; }
lift() { # lift [issue]
  local n=${1:-7} phase; phase=$(jq -r '[.labels[].name | select(startswith("loop/dlq: "))][0] // ""' "$S/issue-$n.json")
  if [ -z "$phase" ]; then echo "  (issue $n carries no dead-letter label to lift)"; return 1; fi
  echo "\$ gh issue edit $n --remove-label '$phase'   # a person lifts the letter (through the same stand-in tracker)"
  PATH="$W/bin:$PATH" gh issue edit "$n" --remove-label "$phase"
  : > "$W/prover-may-pass"
}
quiet() { # until the tracker has seen no call for two seconds: the refill after a settle has finished
  local a b=-1; while :; do a=$(wc -l < "$W/calls.log"); [ "$a" = "$b" ] && break; b=$a; sleep 2; done
}
release() { echo "(the harness lets the coder of issue $1 finish its turn)"; : > "$S/release-$1"; }

echo "scene $SCENE at $(g -C "$CHECKOUT" rev-parse HEAD)"
echo
case "$SCENE" in
W|N|Q|L)
  issue 8 'a new piece of work'; issue 10 'another new piece of work'
  echo "start: issue 7 has pull request 9 (ready, the driver's own, nobody driving it); issues 8 and 10 are Ready; concurrency 2"
  state 7; pull_state
  if [ "$SCENE" = L ]; then drive 3; else drive 6; fi
  wait_file "$S/coding-8" && wait_file "$S/coding-10" || echo "  (the coders of 8 and 10 never both started)"
  echo; echo "the driver's lines up to the point where the lanes of 8 and 10 are both busy:"; lines_since 1; mark=$(( $(wc -l < "$W/out.txt") + 1 ))
  state 7; pull_state; turns
  if [ "$SCENE" = Q ]; then echo; lift; state 7; fi
  echo; release 8
  wait_log 'unlabel #8 loop/working' 300 || echo "  (the lane of 8 never settled)"; quiet
  echo "the driver's lines after the lane of 8 settles (the lane of 10 is still busy):"; lines_since "$mark"; mark=$(( $(wc -l < "$W/out.txt") + 1 ))
  if [ "$SCENE" = W ] || [ "$SCENE" = L ]; then echo; lift; state 7; fi
  echo; release 10; finish
  echo "the driver's lines after the lane of 10 settles, to the end of the run:"; lines_since "$mark"
  ;;
S)
  echo "start: issue 7 has pull request 9 (ready, the driver's own, nobody driving it); no other issue"
  state 7; pull_state
  drive 6; finish
  echo "the first run's lines:"; lines_since 1; mark=$(( $(wc -l < "$W/out.txt") + 1 ))
  state 7; pull_state; turns
  echo; echo "a second run of the same driver starts; issue 8 is now Ready"
  issue 8 'a new piece of work'
  drive 6
  wait_file "$S/coding-8" || echo "  (the coder of 8 never started)"
  echo "the second run's lines up to the point where the lane of 8 is busy:"; lines_since "$mark"; mark=$(( $(wc -l < "$W/out.txt") + 1 ))
  echo; lift; state 7
  echo; release 8; finish
  echo "the second run's lines after the lane of 8 settles, to the end of the run:"; lines_since "$mark"
  ;;
P)
  second_pull; issue 8 'a new piece of work'; issue 10 'another new piece of work'
  echo "start: issues 7 and 11 each have a pull request (9 and 13: ready, the driver's own, nobody driving them); issues 8 and 10 are Ready; concurrency 2; --limit 5"
  state 7; state 11
  drive 5
  wait_file "$S/coding-8" && wait_file "$S/coding-10" || echo "  (the coders of 8 and 10 never both started)"
  echo; echo "the driver's lines up to the point where the lanes of 8 and 10 are both busy (seat detail left out):"; lines_since 1 | brief; mark=$(( $(wc -l < "$W/out.txt") + 1 ))
  state 7; state 11
  echo; release 8
  wait_log 'unlabel #8 loop/working' 300 || echo "  (the lane of 8 never settled)"; quiet
  echo "the driver's lines after the lane of 8 settles:"; lines_since "$mark" | brief; mark=$(( $(wc -l < "$W/out.txt") + 1 ))
  echo; lift 7; lift 11; state 7; state 11
  echo; release 10; finish
  echo "the driver's lines after the lane of 10 settles, to the end of the run:"; lines_since "$mark"
  echo; echo "end:"; state 11
  echo "  pull request 13: $(jq -r .state "$S/pr-13.json"), draft $(jq -r .isDraft "$S/pr-13.json"), labels $(jq -c '[.labels[].name]' "$S/pr-13.json")"
  ;;
R)
  echo "start: issue 7 has pull request 9 (ready, the driver's own, nobody driving it); no other issue"
  state 7
  drive 6; finish
  echo "the first run's lines (seat detail left out):"; lines_since 1 | brief; mark=$(( $(wc -l < "$W/out.txt") + 1 ))
  state 7; pull_state
  echo; echo "a second run of the same driver starts; issues 8 and 10 are Ready; concurrency 2"
  echo "(scene control: the coder's revision turn fails until the harness says otherwise)"
  issue 8 'a new piece of work'; issue 10 'another new piece of work'
  : > "$W/revise-fails"
  drive 6
  wait_file "$S/coding-8" && wait_file "$S/coding-10" || echo "  (the coders of 8 and 10 never both started)"
  echo "the second run's lines up to the point where the lanes of 8 and 10 are both busy (seat detail left out):"; lines_since "$mark" | brief; mark=$(( $(wc -l < "$W/out.txt") + 1 ))
  echo; lift 7; state 7
  echo; release 10
  wait_log 'unlabel #10 loop/working' 300 || echo "  (the lane of 10 never settled)"
  wait_count 'unlabel #7 loop/working' 2 300 || echo "  (the lane of issue 7 did not run a second time in this run)"; quiet
  echo "the second run's lines after the lane of 10 settles (the lane of 8 is still busy):"; lines_since "$mark" | grep -vE '#8 |#8$'; mark=$(( $(wc -l < "$W/out.txt") + 1 ))
  state 7; pull_state; turns
  echo; echo "(scene control: the coder's revision turn now succeeds)"; rm -f "$W/revise-fails"
  lift 7; state 7
  echo; release 8; finish
  echo "the second run's lines after the lane of 8 settles, to the end of the run:"; lines_since "$mark"
  ;;
C|D)
  issue 8 'a new piece of work'; issue 10 'another new piece of work'
  echo "start: issue 7 has pull request 9 (ready, the driver's own, nobody driving it); issues 8 and 10 are Ready; concurrency 2"
  state 7
  drive 6
  wait_file "$S/coding-8" && wait_file "$S/coding-10" || echo "  (the coders of 8 and 10 never both started)"
  echo; echo "the driver's lines up to the point where the lanes of 8 and 10 are both busy (seat detail left out):"; lines_since 1 | brief; mark=$(( $(wc -l < "$W/out.txt") + 1 ))
  echo; release 8
  wait_log 'unlabel #8 loop/working' 300 || echo "  (the lane of 8 never settled)"; quiet
  mark=$(( $(wc -l < "$W/out.txt") + 1 ))
  echo; lift 7
  echo "\$ gh issue comment 7 --body '<!-- carve-claim kind=working run=otherhost-4242-<ms> ... expires=<one hour from now> ... -->'   # another run, on another host, takes the issue"
  PATH="$W/bin:$PATH" gh issue comment 7 --body "<!-- carve-claim kind=working run=otherhost-4242-1798200000000 at=$(date -u +%Y-%m-%dT%H:%M:%S.000Z) expires=$(date -u -d '+1 hour' +%Y-%m-%dT%H:%M:%S.000Z) token=00000000-0000-4000-8000-000000000002 -->" > /dev/null
  if [ "$SCENE" = C ]; then
    echo "\$ gh issue edit 7 --add-label loop/working   # and labels it, as a run does after its claim"
    PATH="$W/bin:$PATH" gh issue edit 7 --add-label loop/working
  fi
  state 7
  echo; release 10; finish
  echo "the driver's lines after the lane of 10 settles, to the end of the run:"; lines_since "$mark"
  ;;
A)
  issue 8 'a new piece of work'; issue 10 'another new piece of work'
  echo "start: issue 7 has pull request 9 (ready, the driver's own, nobody driving it); issues 8 and 10 are Ready; concurrency 2; sizing is on"
  state 7; pull_state
  drive 8 ''
  wait_file "$S/coding-8" && wait_file "$S/coding-10" || echo "  (the coders of 8 and 10 never both started)"
  echo; echo "the driver's lines up to the point where the lanes of 8 and 10 are both busy:"; lines_since 1; mark=$(( $(wc -l < "$W/out.txt") + 1 ))
  state 7; pull_state; turns
  echo "  tracker reads of the open issues so far (one per placement): $(grep -c 'READ  gh issue list' "$W/calls.log")"
  echo; echo "(a person files issue 12, with no size label)"
  issue 12 'a newly filed piece of work'
  jq '.labels = [] | .createdAt = "2026-12-25T12:00:00Z" | .updatedAt = "2026-12-25T12:00:00Z"' "$S/issue-12.json" > "$S/i.tmp" && mv "$S/i.tmp" "$S/issue-12.json"
  state 12
  echo; release 8
  wait_file "$S/sizing-12" 600 || echo "  (the sizing of issue 12 never started)"
  echo "the driver's lines after the lane of 8 settles, up to the point where the refill's sizing turn for issue 12 is running:"; lines_since "$mark"; mark=$(( $(wc -l < "$W/out.txt") + 1 ))
  echo "  tracker reads of the open issues so far: $(grep -c 'READ  gh issue list' "$W/calls.log")"
  state 7
  echo; lift; state 7
  echo "(the harness lets the sizing turn for issue 12 finish)"; : > "$S/release-sizing-12"
  wait_file "$S/coding-12" 600 || echo "  (the coder of 12 never started)"; quiet
  echo "the driver's lines from the end of that sizing turn, up to the point where the lane of 12 is busy:"; lines_since "$mark"; mark=$(( $(wc -l < "$W/out.txt") + 1 ))
  state 7; state 12; pull_state; turns
  echo; release 12; release 10; finish
  echo "the driver's lines after that, to the end of the run:"; lines_since "$mark"
  ;;
B|H|U|X|Z|O|M|K|Y|F|T)
  issue 8 'a new piece of work'; issue 10 'another new piece of work'
  echo "start: issue 7 has pull request 9 (ready, the driver's own, nobody driving it); issues 8 and 10 are Ready; concurrency 2"
  state 7
  drive 6
  wait_file "$S/coding-8" && wait_file "$S/coding-10" || echo "  (the coders of 8 and 10 never both started)"
  echo; echo "the driver's lines up to the point where the lanes of 8 and 10 are both busy (seat detail left out):"; lines_since 1 | brief; mark=$(( $(wc -l < "$W/out.txt") + 1 ))
  echo; release 8
  wait_log 'unlabel #8 loop/working' 300 || echo "  (the lane of 8 never settled)"; quiet
  mark=$(( $(wc -l < "$W/out.txt") + 1 ))
  phase=$(jq -r '[.labels[].name | select(startswith("loop/dlq: "))][0] // ""' "$S/issue-7.json")
  echo "  the lane directory of issue 7 exists: $([ -d "$W/lanes/issue-7" ] && echo yes || echo no)"
  echo; lift 7
  person() { # prints the command as a person would type it, then runs it against the same tracker
    local shown='' w
    for w in "$@"; do case "$w" in *' '*) shown="$shown '$w'" ;; *) shown="$shown $w" ;; esac; done
    echo "\$${shown}   # the same person, before the next refill"; PATH="$W/bin:$PATH" "$@"
  }
  case "$SCENE" in
    B) person gh issue edit 7 --add-label "$phase" ;;
    H) person gh issue edit 7 --add-label needs-human ;;
    U) person gh issue edit 7 --add-label loop/paused ;;
    X) person gh pr close 9 ;;
    Z) person gh issue close 7 ;;
    O) person gh issue edit 7 --remove-label 'size: 2'; person gh issue edit 7 --add-label 'size: 8' ;;
    M) echo "(scene control: the tracker now shows pull request 9 as opened by the login a-person)"
       jq '.author.login = "a-person"' "$S/pr-9.json" > "$S/p.tmp" && mv "$S/p.tmp" "$S/pr-9.json" ;;
    K) echo "\$ git worktree add <W>/lanes/issue-7 $BRANCH && git worktree lock --reason 'a person is reading it' <W>/lanes/issue-7   # a person, in the fixture repository"
       g -C "$W/seed" fetch -q origin "$BRANCH" 2>/dev/null
       g -C "$W/seed" worktree add -q "$W/lanes/issue-7" "$BRANCH" 2>&1 | names | sed 's/^/    /'
       g -C "$W/seed" worktree lock --reason 'a person is reading it' "$W/lanes/issue-7" 2>&1 | names | sed 's/^/    /' ;;
    Y) echo "\$ git worktree add <W>/lanes/issue-7 $BRANCH && echo notes > <W>/lanes/issue-7/notes.txt   # a person, in the fixture repository"
       g -C "$W/seed" fetch -q origin "$BRANCH" 2>/dev/null
       g -C "$W/seed" worktree add -q "$W/lanes/issue-7" "$BRANCH" 2>&1 | names | sed 's/^/    /'
       echo notes > "$W/lanes/issue-7/notes.txt" ;;
    F) echo "\$ echo finish > <W>/lanes/runs/line-switch   # a person asks the line to finish"
       echo finish > "$W/lanes/runs/line-switch" ;;
    T) echo "\$ kill -INT <the driver's process>   # a person stops the run"
       kill -INT "$JOB" ;;
  esac
  state 7
  echo; release 10; finish
  echo "the driver's lines after the lane of 10 settles, to the end of the run:"; lines_since "$mark"
  if [ "$SCENE" = K ] || [ "$SCENE" = Y ]; then
    echo "  worktrees of the fixture repository at the end:"; g -C "$W/seed" worktree list --porcelain | grep -E '^(worktree|locked)' | names | sed 's/^/    /'
  fi
  ;;
esac
echo
echo "end:"
state 7; pull_state; turns
echo "  driver lines naming 'resumed mid-run': $(grep -c 'resumed mid-run' "$W/out.txt"); naming 'not resumed: its dead letter was lifted': $(grep -c 'not resumed: its dead letter was lifted' "$W/out.txt")"
echo "  tracker reads of the open issues (one per placement) after the lift: $(awk '/issue edit 7 --remove-label loop.dlq/ {on = 1} on && /READ  gh issue list/' "$W/calls.log" | wc -l)"
echo "  tracker writes for issue 7 and pull request 9 after the lift, in order:"
awk '/issue edit 7 --remove-label loop.dlq/ {on = 1} on && /WRITE|MERGE|TURN/' "$W/calls.log" | grep -E 'issue [a-z]+ 7|pr [a-z]+ 9|MERGE|TURN  (prover|reviewer|coder-revise)' | names \
  | sed -E 's/--body .*/--body <text>/; s/ -R example-owner\/lift-fixture//; s/^/    /'
