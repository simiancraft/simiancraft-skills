#!/usr/bin/env bash
# Runs the burn-down driver (skills/burn-down-github-issues/loop.ts) of one checkout, unmodified, in
# a throwaway fixture repository against a stand-in gh, on a pull request whose change passes the
# project's check in the checkout's own environment and fails it where the CI job's variable is set.
# No model runs and nothing reaches GitHub: the seats are the collection's own fixture engine (a
# script per role), and the tracker is files in a temporary directory.
#
#   00314-2026-12-25-ci-environment-e2e.sh <checkout> <scene>
#
# Needs 00307-2026-12-25-lift-e2e-stand-in-gh-v2.sh (from the evidence branch) beside it, and bun,
# git, jq, and flock on PATH. Each run makes one new directory under ${TMPDIR:-/tmp}/ci-env-e2e-worlds
# (TOP names another place) and leaves it there. In the output the fixture directory prints as <W>,
# the checkout's skills folder as <skills>, the pull request's first commit as <A>, any later commit
# as <B>; times, run ids, tokens, and durations are replaced by names so two runs compare line by line.
#
# The fixture project:
#   src/stage.sh   prints the stage the template deploys to. On main: the APP_STAGE variable, else
#                  "local". On the pull request's commit <A>: the stage in the platform's resource
#                  link APP_STAGE_LINK first, then APP_STAGE, then "local".
#   check.sh       the project's check and CI command. It sets APP_STAGE=dev itself and expects
#                  src/stage.sh to print "dev". So <A> passes where APP_STAGE_LINK is unset and fails
#                  where it is set (the CI job's link resolves to the stage "test").
#   config         checkCommand and ciCommand are both `sh check.sh`; in scenes I, E, and F
#                  project.ciEnvironment names APP_STAGE_LINK ({"stage":"test"}) and APP_REGION
#                  (ci-region). The driver itself is started with APP_REGION=lane-region and no
#                  APP_STAGE_LINK.
#   the tracker    shows the check `build` failed on <A>, as a CI job holding the link would report.
# The seats (scripts; they do not read the prompt, so each does what its prompt's gate asks):
#   prover         runs `sh check.sh`; on a failure answers unprovable with the output as the brief;
#                  on a pass answers proved with a gateRun record that lists in `environment` the two
#                  variables it finds set to the configured values (none set: no `environment`).
#   reviewer       runs `sh check.sh`; decides merge on a pass and block on a failure.
#   coder          (a revision turn) makes check.sh hold in both environments, pushes <B>; the
#                  tracker then shows `build` passing, as the CI job would on <B>.
# Every seat turn appends one line to turns.log saying what it found in its own shell.
#
# Scenes:
#   I  project.ciEnvironment is configured
#   O  the same world with project.ciEnvironment left out of the config
#   E  as I, but the prover's record never lists `environment`
#   F  the config's ciEnvironment is unusable (four variants); the driver is started once for each
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
CHECKOUT=$(cd "$1" && pwd); SCENE=$2
SKILLS=$CHECKOUT/skills
TOP=${TOP:-${TMPDIR:-/tmp}/ci-env-e2e-worlds}; mkdir -p "$TOP"
REAL_GIT=$(command -v git)
g() { "$REAL_GIT" -c user.name=fixture -c user.email=fixture@example.invalid -c commit.gpgsign=false "$@"; }
BRANCH=fix/read-stage-from-link-7
CI_ENVIRONMENT="ciEnvironment: { APP_STAGE_LINK: '{\"stage\":\"test\"}', APP_REGION: 'ci-region' },"

W=$(mktemp -d "$TOP/world-XXXXXX"); S=$W/state
mkdir -p "$W/bin" "$S" "$W/answers" "$W/answers2" "$W/seed"
cp "$HERE/00307-2026-12-25-lift-e2e-stand-in-gh-v2.sh" "$W/bin/gh"; chmod +x "$W/bin/gh"
export SCENE_W=$W
g init -q --bare -b main "$W/origin.git"
g -C "$W/seed" init -q -b main
config() { # config <the ciEnvironment line, or nothing>
  cat > "$W/seed/burn-down-github-issues.config.ts" <<CONFIG
export default {
  maxPoints: 5,
  checksTimeoutMinutes: 1,
  requiredChecks: ['build'],
  agentTimeoutMinutes: 5,
  maxWorkerAttempts: 2,
  concurrency: 1,
  seats: {
    appraiser: 'fixture:$W/answers/verdict.json', confirmer: 'fixture2:$W/answers2/review.json',
    callback: 'fixture:$W/answers/verdict.json', walker: 'fixture:$W/answers/verdict.json',
    worker: 'fixture:$W/answers/verdict.json', reviewer: 'fixture2:$W/answers2/review.json',
  },
  project: {
    name: 'stage-fixture',
    repo: 'example-owner/lift-fixture',
    remote: 'origin',
    baseBranch: 'main',
    evidenceBranch: '__evidence_locker__',
    checkCommand: 'sh check.sh',
    ciCommand: 'sh check.sh',
    $1
    installCommand: 'true',
    conventionDocs: [],
    sizingScale: 'the Fibonacci point scale',
    sharedServices: [],
    portBase: 46299,
    portSpan: 100,
    pathAliases: [],
    sourceExtensions: ['.sh'],
    alwaysInvalidates: [],
    touchPaths: { migration: [], ci: [] },
    worktreeRoot: '../lanes',
  },
};
CONFIG
}
case "$SCENE" in O) config '' ;; *) config "$CI_ENVIRONMENT" ;; esac
mkdir -p "$W/seed/src"
cat > "$W/seed/src/stage.sh" <<'SH'
# Prints the stage the template deploys to.
echo "${APP_STAGE:-local}"
SH
cat > "$W/seed/check.sh" <<'SH'
# The project's tests. They set the stage variable themselves and expect the template to use it.
out=$(APP_STAGE=dev sh src/stage.sh)
[ "$out" = dev ] || { echo "FAIL: expected the stage dev, got $out"; exit 1; }
echo "ok: the stage is dev"
SH
g -C "$W/seed" add -A; g -C "$W/seed" commit -q -m 'chore: start'
g -C "$W/seed" remote add origin "$W/origin.git"; g -C "$W/seed" push -q origin main
g -C "$W/seed" checkout -q -b "$BRANCH"
cat > "$W/seed/src/stage.sh" <<'SH'
# Prints the stage the template deploys to: the platform's resource link first, then the variable.
link_stage=$(printf '%s' "${APP_STAGE_LINK:-}" | sed -n 's/.*"stage":"\([^"]*\)".*/\1/p')
echo "${link_stage:-${APP_STAGE:-local}}"
SH
g -C "$W/seed" commit -q -am 'fix: read the stage from the resource link first'; g -C "$W/seed" push -q origin "$BRANCH"
A=$(g -C "$W/seed" rev-parse HEAD)
g -C "$W/seed" checkout -q main

# What a seat's own shell holds, in words; the values never print.
cat > "$W/saw.sh" <<'SH'
case "${APP_STAGE_LINK-<unset>}" in '<unset>') a='APP_STAGE_LINK unset' ;; '{"stage":"test"}') a='APP_STAGE_LINK set to the configured value' ;; *) a='APP_STAGE_LINK set to another value' ;; esac
case "${APP_REGION-<unset>}" in '<unset>') b='APP_REGION unset' ;; ci-region) b='APP_REGION set to the configured value' ;; lane-region) b="APP_REGION set to the driver's own value" ;; *) b='APP_REGION set to another value' ;; esac
echo "$a; $b"
SH
echo '{}' > "$W/answers/verdict.json"
cat > "$W/answers/verdict.prover.sh" <<'SH'
gh turn prover "in $(basename "$PWD")"
out="${LOOP_RESULT_DIR:-.}/loop-proof.json"; head=$(git rev-parse HEAD)
sh check.sh > "$SCENE_W/state/check.out" 2>&1; rc=$?
echo "prover turn at $head: $(sh "$SCENE_W/saw.sh"); \`sh check.sh\` exited $rc ($(tail -1 "$SCENE_W/state/check.out"))" >> "$SCENE_W/turns.log"
if [ $rc -ne 0 ]; then
  jq -n --arg sha "$head" --arg why "$(cat "$SCENE_W/state/check.out")" '{issue: 7, verdict: "unprovable", reason: "the deciding command fails at the head",
    brief: ("`sh check.sh` fails at the head: " + $why), gateRun: {command: "sh check.sh", sha: $sha, exitCode: 1}, touches: ["code"]}' > "$out"
  exit 0
fi
names='[]'
[ "${APP_STAGE_LINK-}" = '{"stage":"test"}' ] && names=$(echo "$names" | jq -c '. + ["APP_STAGE_LINK"]')
[ "${APP_REGION-}" = ci-region ] && names=$(echo "$names" | jq -c '. + ["APP_REGION"]')
[ -e "$SCENE_W/omit-environment" ] && names='[]'
jq -n --arg sha "$head" --argjson names "$names" '{issue: 7, verdict: "proved", reason: "the change holds on this head", pr: 9, sha: $sha, touches: ["code"],
  gateRun: ({command: "sh check.sh", sha: $sha, exitCode: 0} + (if ($names | length) > 0 then {environment: $names} else {} end))}' > "$out"
echo "  the prover's record: $(jq -c .gateRun "$out")" >> "$SCENE_W/turns.log"
gh pr ready 9
SH
echo '{"issue":7,"verdict":"coded","reason":"the check now holds with and without the link","branch":"BRANCH","sha":"SHA","gated":"SHA","handoff":"check.sh clears the link for the fallback case and asserts the link case","touches":["code"]}' > "$W/answers/verdict.coder-revise.json"
sed -i "s#BRANCH#$BRANCH#" "$W/answers/verdict.coder-revise.json"
cat > "$W/answers/verdict.coder-revise.sh" <<'SH'
set -e
gh turn coder-revise "in $(basename "$PWD")"
cat > check.sh <<'CHECK'
# The project's tests. Without the resource link the stage variable decides; with it the link does.
out=$(APP_STAGE_LINK= APP_STAGE=dev sh src/stage.sh)
[ "$out" = dev ] || { echo "FAIL: expected the stage dev with no link, got $out"; exit 1; }
out=$(APP_STAGE_LINK='{"stage":"test"}' APP_STAGE=dev sh src/stage.sh)
[ "$out" = test ] || { echo "FAIL: expected the stage test with the link, got $out"; exit 1; }
echo "ok: the stage is dev with no link and test with it"
CHECK
set +e; sh check.sh > "$SCENE_W/state/check.out" 2>&1; rc=$?; set -e
git -c user.name=fixture -c user.email=fixture@example.invalid -c commit.gpgsign=false commit -q -am 'fix: hold the check with and without the link'
git push -q origin HEAD
echo "coder turn (a revision), now at $(git rev-parse HEAD): $(sh "$SCENE_W/saw.sh"); \`sh check.sh\` exited $rc ($(tail -1 "$SCENE_W/state/check.out"))" >> "$SCENE_W/turns.log"
sed -i "s/SHA/$(git rev-parse HEAD)/g" "${LOOP_RESULT_DIR:-.}/loop-code.json"
# The CI job, which holds the link, passes on this commit.
sed -i 's/"conclusion":"FAILURE"/"conclusion":"SUCCESS"/' "$SCENE_W/state/checks.json"
sed -i 's/"conclusion":"failure"/"conclusion":"success"/' "$SCENE_W/state/suites.json"
SH
echo '{"pr":9,"decision":"merge","adequacy":"the fixture reviewer accepts this head","confidence":"high","blocking":[],"touches":["code"]}' > "$W/answers2/review.json"
cat > "$W/answers2/review.reviewer.sh" <<'SH'
gh turn reviewer "in $(basename "$PWD")"
out="${LOOP_RESULT_DIR:-.}/loop-review.json"
sh check.sh > "$SCENE_W/state/check.out" 2>&1; rc=$?
echo "reviewer turn at $(git rev-parse HEAD): $(sh "$SCENE_W/saw.sh"); \`sh check.sh\` exited $rc ($(tail -1 "$SCENE_W/state/check.out"))" >> "$SCENE_W/turns.log"
if [ $rc -ne 0 ]; then
  jq --arg why "$(cat "$SCENE_W/state/check.out")" '.decision = "block" | .adequacy = "the check command fails" | .blocking = ["`sh check.sh` fails at the head: " + $why]' "$out" > "$out.tmp" && mv "$out.tmp" "$out"
fi
SH
echo 0 > "$S/seq"; echo 100 > "$S/next-id"; : > "$W/calls.log"; : > "$W/turns.log"
echo '{"login":"fixture-bot"}' > "$S/user.json"
echo '{"data":{"repository":{}}}' > "$S/blocker-states.json"
coded="<!-- loop-step coded run=earlier-run-1-1 branch=$BRANCH sha=$A gated=$A touches=code maker=fixture -->
**Coded** at \`${A:0:12}\` on \`$BRANCH\`; proving next."
claim='<!-- carve-claim kind=working run=earlier-run-1-1 at=2026-12-25T10:00:00.000Z expires=2026-12-25T10:30:00.000Z token=00000000-0000-4000-8000-000000000001 -->'
unclaim='<!-- carve-unclaim kind=working run=earlier-run-1-1 -->'
jq -n --arg claim "$claim" --arg coded "$coded" --arg unclaim "$unclaim" '
  def c($n; $b): {id: "IC_\($n)", dbid: $n, author: {login: "fixture-bot"}, body: $b, createdAt: "2026-12-25T10:0\($n - 90):00Z"};
  {number: 7, title: "read the stage from the resource link", author: {login: "a-person"}, assignees: [],
   body: "the issue body", state: "OPEN", stateReason: null, labels: [{name: "size: 2"}, {name: "loop/coded-by: fixture"}],
   createdAt: "2026-12-21T10:00:00Z", updatedAt: "2026-12-21T10:00:00Z", closedAt: null, parent: null, subIssues: [],
   subIssuesSummary: {total: 0, completed: 0, percentCompleted: 0}, blockedBy: [], milestone: null,
   comments: [c(91; $claim), c(92; $coded), c(93; $unclaim)],
   url: "https://github.com/example-owner/lift-fixture/issues/7"}' > "$S/issue-7.json"
jq -n --arg b "$BRANCH" '{number: 9, isDraft: true, mergedAt: null, merged: false, headRefName: $b,
  baseRefName: "main", body: "Refs #7", title: "fix: read the stage from the resource link first", state: "OPEN", createdAt: "2026-12-25T10:01:30Z",
  author: {login: "fixture-bot"}, isCrossRepository: false, mergeCommit: null, labels: [], prComments: [], files: [],
  url: "https://github.com/example-owner/lift-fixture/pull/9"}' > "$S/pr-9.json"
echo '[{"__typename":"CheckRun","workflowName":"CI","detailsUrl":"https://example.invalid/run","startedAt":"2026-12-25T09:30:00Z","completedAt":"2026-12-25T09:40:00Z","name":"build","status":"COMPLETED","conclusion":"FAILURE"}]' > "$S/checks.json"
echo '[{"total_count":1,"check_suites":[{"id":1,"status":"completed","conclusion":"failure","latest_check_runs_count":1,"app":{"slug":"github-actions"}}]}]' > "$S/suites.json"
(cd "$W/seed" && PATH="$W/bin:$PATH" bun -e "
  const { loopLabels } = await import('$SKILLS/fix-github-issue/lib/labels.ts');
  console.log(JSON.stringify(loopLabels().map(([name]) => ({ name }))));") > "$S/labels.json"

names() {
  sed -E -e "s/$A/<A>/g" -e "s/${A:0:12}/<A>/g" -e "s/${A:0:10}/<A>/g" -e "s/${A:0:9}/<A>/g" -e "s/${A:0:7}/<A>/g" \
    -e "s#$W#<W>#g" -e "s#$SKILLS#<skills>#g" -e 's/\x1b\[[0-9;]*m//g' -e 's/^[0-9]{2}:[0-9]{2}:[0-9]{2}  //' \
    -e 's/20[0-9]{2}-[0-9]{2}-[0-9]{2}T[0-9:.]+Z/<time>/g' -e 's/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/<token>/g' \
    -e 's/run=[A-Za-z0-9._-]+-[0-9]+-[0-9]+/run=<run>/g' -e 's/-(prover|reviewer|appraiser|coder[a-z-]*)-[0-9]+\.log/-\1-<n>.log/g' -e 's/in [0-9.]+ ?(ms|s)\b/in <time>/g' \
    -e 's/\b[0-9]+(\.[0-9]+)? ?(ms|s|seconds?|minutes?)\b/<duration>/g' -e 's/\b[0-9a-f]{40}\b/<B>/g' -e 's/\b[0-9a-f]{12}\b/<B>/g' -e 's/scope [a-z0-9_-]+\.scope/scope <scope>/g' -e 's/in loop-[a-z0-9_-]+\.scope/in <scope>/g'
}
drive() { # starts the driver and waits for it; its output goes to out.txt
  ( cd "$W/seed" && exec env SCENE_W="$W" PATH="$W/bin:$PATH" NO_COLOR=1 APP_REGION=lane-region \
      GIT_AUTHOR_NAME=fixture GIT_AUTHOR_EMAIL=fixture@example.invalid GIT_COMMITTER_NAME=fixture GIT_COMMITTER_EMAIL=fixture@example.invalid \
      bun "$SKILLS/burn-down-github-issues/loop.ts" --no-appraise --limit 4 --silent ) >> "$W/out.txt" 2>&1 &
  JOB=$!
  echo "\$ APP_REGION=lane-region bun <skills>/burn-down-github-issues/loop.ts --no-appraise --limit 4 --silent   # started in the fixture repository, APP_STAGE_LINK unset"
  local i=0; while kill -0 "$JOB" 2>/dev/null && [ $i -lt 2400 ]; do sleep 0.1; i=$((i + 1)); done
  if kill -0 "$JOB" 2>/dev/null; then echo "  (the driver is still running after 240 s; stopping the process this script started)"; kill -9 "$JOB"; fi
  wait "$JOB" 2>/dev/null; echo "  the driver exited with status $?"
}
end_state() {
  local head; head=$(g --git-dir="$W/origin.git" rev-parse -q --verify "refs/heads/$BRANCH" 2>/dev/null) || head='(branch deleted)'
  echo "  issue 7: $(jq -r .state "$S/issue-7.json"), labels $(jq -c '[.labels[].name]' "$S/issue-7.json")"
  echo "  pull request 9: $(jq -r .state "$S/pr-9.json"), draft $(jq -r .isDraft "$S/pr-9.json"), head $head" | names
  echo "  main on the remote: $(g --git-dir="$W/origin.git" log -1 --format='%s' refs/heads/main), $(g --git-dir="$W/origin.git" rev-list --count --merges refs/heads/main) merge commit(s)"
  echo "  seat turns: prover $(grep -c 'TURN  prover' "$W/calls.log"), reviewer $(grep -c 'TURN  reviewer' "$W/calls.log"), coder (revision) $(grep -c 'TURN  coder-revise' "$W/calls.log"); calls the stand-in did not know: $(grep -c UNHANDLED "$W/calls.log")"
}

echo "scene $SCENE at $(g -C "$CHECKOUT" rev-parse HEAD)"
echo
case "$SCENE" in
I|O|E)
  [ "$SCENE" = E ] && : > "$W/omit-environment"
  echo "the config's project entries for the gate:"; grep -E 'checkCommand|ciCommand|ciEnvironment' "$W/seed/burn-down-github-issues.config.ts" | sed 's/^ */    /'
  [ "$SCENE" = O ] && echo "    (no ciEnvironment entry)"
  echo "start: issue 7 has pull request 9 (a draft, the driver's own, nobody driving it) at <A>, coded and gated at <A>; the tracker shows the check build failed on <A>"
  drive
  echo; echo "what each seat turn found in its own shell, in order:"; names < "$W/turns.log" | sed 's/^/    /'
  echo; echo "the first line of each seat turn's log, in order:"
  for f in $(ls -1tr "$W"/lanes/runs/7-*.log 2>/dev/null); do head -1 "$f" | names | sed -E 's/^<time> //; s/^/    /'; done
  echo; echo "the driver's lines about the proof, the review, and the landing:"
  names < "$W/out.txt" | grep -E 'prov|Prov|review|Review|unprovable|block|merge|Merge|check|dead|DLQ|refus|coder|revis|environment|land|Land' | grep -vE '^ *(claim|label|unlabel|renew|unclaim) |skill commit|^seats:|^base ' | cut -c1-400 | sed 's/^/    | /'
  echo; echo "end:"; end_state
  ;;
F)
  n=0
  for entry in "ciEnvironment: {}," "ciEnvironment: { APP_STAGE_LINK: 'x', LOOP_ROLE: 'reviewer' }," "ciEnvironment: { 'APP-STAGE-LINK': 'x' }," "ciEnvironment: { APP_STAGE_LINK: 1 } as never," "ciEnvironment: { ANTHROPIC_API_KEY: 'x' },"; do
    n=$((n + 1)); config "$entry"; : > "$W/out.txt"; before=$(wc -l < "$W/calls.log"); turns=$(grep -c TURN "$W/calls.log")
    echo "variant $n, the config holds:    $entry"
    drive
    if grep -qE 'invalid|ciEnvironment' "$W/out.txt"; then names < "$W/out.txt" | grep -E 'invalid|^ +- ' | cut -c1-400 | sed 's/^/    | /'
    else echo "    (the driver printed no line about the config or about ciEnvironment)"; fi
    echo "  tracker calls made by this start: $(( $(wc -l < "$W/calls.log") - before )); seat turns started by it: $(( $(grep -c TURN "$W/calls.log") - turns ))"
    echo
  done
  ;;
esac
