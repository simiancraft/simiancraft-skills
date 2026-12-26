#!/usr/bin/env bash
# Runs the burn-down driver (skills/burn-down-github-issues/loop.ts) of one checkout, unmodified, in
# a throwaway fixture repository against a stand-in gh, on a pull request the driver proves, reviews,
# and lands, and writes down where each seat's temporary files went and what is left of the issue's
# scratch folder at the end. No model runs and nothing reaches GitHub: the seats are the collection's
# own fixture engine (a script per role), and the tracker is files in a temporary directory.
#
#   00320-2026-12-26-scratch-e2e.sh <checkout> <scene>
#
# Needs 00307-2026-12-25-lift-e2e-stand-in-gh-v2.sh (from the evidence branch) beside it, and bun,
# git, jq, flock, and python3 on PATH. Each run makes one new directory under
# ${TOP:-${TMPDIR:-/tmp}/scratch-e2e-worlds} and leaves it there. In the output the fixture directory
# prints as <W>, the checkout's skills folder as <skills>, the pull request's first commit as <A>,
# any later commit as <B>; times, run ids, tokens, and durations are replaced by names so two runs
# compare line by line.
#
# The fixture project: check.sh passes when src/fixed exists. The config's worktreeRoot is ../lanes,
# so the issue's lane is <W>/lanes/issue-7 and the folder this change gives issue 7 is
# <W>/lanes/tmp/issue-7. The driver itself is started with TMPDIR=<W>/driver-tmp, a directory of its
# own, so "the temporary directory the driver inherited" is told apart from "/tmp" in the output.
#
# The seats (scripts; they do not read the prompt). Every turn first writes one block to turns.log:
# what $TMPDIR is, whether that directory existed when the turn started, where `mktemp -d`, bun's
# os.tmpdir(), and python3's tempfile.gettempdir() put temporary files, and which files earlier
# turns on the issue left in $TMPDIR. Then it leaves a file of its own there (left-by-<role>).
#   prover         runs `sh check.sh`; answers unprovable on a failure, proved on a pass
#   reviewer       decides merge
#   coder          (a revision turn) adds src/fixed and pushes <B>; the tracker then shows the check
#                  `build` passing, as a CI job would on <B>
# The stand-in gh is wrapped: before each call the wrapper notes whether <W>/lanes/tmp/issue-7
# exists, so the output can show the folder around the merge and the close.
#
# Scenes:
#   M  the change passes and its check is green: the driver proves, reviews, merges, and closes
#   D  the change passes but the tracker shows its check failed: the landing dead-letters, issue open
#   R  the change fails at <A>: unprovable, a revision turn, then proved, reviewed, merged, closed;
#      project.ciEnvironment names APP_REGION here, so the prover's and reviewer's turns carry it
#   F  the config's ciEnvironment names TMPDIR; the driver is started once
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
CHECKOUT=$(cd "$1" && pwd); SCENE=$2
SKILLS=$CHECKOUT/skills
TOP=${TOP:-${TMPDIR:-/tmp}/scratch-e2e-worlds}; mkdir -p "$TOP"
REAL_GIT=$(command -v git)
g() { "$REAL_GIT" -c user.name=fixture -c user.email=fixture@example.invalid -c commit.gpgsign=false "$@"; }
BRANCH=fix/add-the-fixed-file-7

W=$(mktemp -d "$TOP/world-XXXXXX"); S=$W/state
mkdir -p "$W/bin" "$S" "$W/answers" "$W/answers2" "$W/seed" "$W/driver-tmp"
cp "$HERE/00307-2026-12-25-lift-e2e-stand-in-gh-v2.sh" "$W/bin/gh-stand-in"; chmod +x "$W/bin/gh-stand-in"
cat > "$W/bin/gh" <<'SH'
#!/usr/bin/env bash
# Notes whether the issue's scratch folder exists as the call is made, then hands the call on.
[ -d "$SCENE_W/lanes/tmp/issue-7" ] && there=present || there=absent
printf '%s\t%s\n' "$there" "$(printf '%s ' "${@:1:4}" | cut -c1-70)" >> "$SCENE_W/folder.log"
exec "$SCENE_W/bin/gh-stand-in" "$@"
SH
chmod +x "$W/bin/gh"
export SCENE_W=$W
g init -q --bare -b main "$W/origin.git"
g -C "$W/seed" init -q -b main
config() { # config <a ciEnvironment line, or nothing>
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
    name: 'scratch-fixture',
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
    portBase: 46308,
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
case "$SCENE" in
  R) config "ciEnvironment: { APP_REGION: 'ci-region' }," ;;
  F) config "ciEnvironment: { APP_REGION: 'ci-region', TMPDIR: '$W/elsewhere' }," ;;
  *) config '' ;;
esac
mkdir -p "$W/seed/src"
echo 'the fixture project' > "$W/seed/src/readme.txt"
cat > "$W/seed/check.sh" <<'SH'
# The project's check: the change is in once src/fixed exists.
[ -f src/fixed ] || { echo "FAIL: src/fixed is missing"; exit 1; }
echo "ok: src/fixed is there"
SH
g -C "$W/seed" add -A; g -C "$W/seed" commit -q -m 'chore: start'
g -C "$W/seed" remote add origin "$W/origin.git"; g -C "$W/seed" push -q origin main
g -C "$W/seed" checkout -q -b "$BRANCH"
case "$SCENE" in
  R) echo 'a first try' > "$W/seed/src/first-try" ;;
  *) echo fixed > "$W/seed/src/fixed" ;;
esac
g -C "$W/seed" add -A; g -C "$W/seed" commit -q -m 'fix: add the fixed file'; g -C "$W/seed" push -q origin "$BRANCH"
A=$(g -C "$W/seed" rev-parse HEAD)
g -C "$W/seed" checkout -q main

# What a seat's own shell finds, written to turns.log; then the seat leaves a file of its own.
cat > "$W/saw.sh" <<'SH'
role=$1; folder=$SCENE_W/lanes/tmp/issue-7
where() { case "$1" in "$folder") echo "the issue's folder <W>/lanes/tmp/issue-7" ;; "$folder"/*) echo "inside the issue's folder" ;;
  "$SCENE_W/driver-tmp") echo "the driver's own temporary directory <W>/driver-tmp" ;; "$SCENE_W/driver-tmp"/*) echo "inside the driver's own temporary directory" ;;
  '') echo '(unset)' ;; *) echo "another place: $1" ;; esac; }
[ -d "${TMPDIR-}" ] && existed=yes || existed=no
found=$(cd "${TMPDIR:-/nonexistent}" 2>/dev/null && ls -1 | grep '^left-by-' | tr '\n' ' ')
made=$(mktemp -d)
{
  echo "$role turn on $(git rev-parse HEAD) in $(basename "$PWD"):"
  echo "    \$TMPDIR is $(where "${TMPDIR-}"); it existed when the turn started: $existed"
  echo "    mktemp -d made a directory $(where "$made")"
  echo "    bun's os.tmpdir() is $(where "$(bun -e 'process.stdout.write(require("node:os").tmpdir())')")"
  echo "    python3's tempfile.gettempdir() is $(where "$(python3 -c 'import tempfile; print(tempfile.gettempdir())')")"
  echo "    files earlier turns left in \$TMPDIR: ${found:-none}"
  [ -n "${APP_REGION-}" ] && echo "    APP_REGION is ${APP_REGION}"
} >> "$SCENE_W/turns.log"
n=$(ls -1 "$TMPDIR" 2>/dev/null | grep -c "^left-by-$role")
echo "scratch of the $role" > "$TMPDIR/left-by-$role-$((n + 1))"
SH
echo '{}' > "$W/answers/verdict.json"
cat > "$W/answers/verdict.prover.sh" <<'SH'
gh turn prover "in $(basename "$PWD")"
sh "$SCENE_W/saw.sh" prover
out="${LOOP_RESULT_DIR:-.}/loop-proof.json"; head=$(git rev-parse HEAD)
sh check.sh > "$SCENE_W/state/check.out" 2>&1; rc=$?
names='[]'; [ "${APP_REGION-}" = ci-region ] && names='["APP_REGION"]'
if [ $rc -ne 0 ]; then
  jq -n --arg sha "$head" --argjson names "$names" --arg why "$(cat "$SCENE_W/state/check.out")" '{issue: 7, verdict: "unprovable", reason: "the deciding command fails at the head",
    brief: ("`sh check.sh` fails at the head: " + $why), touches: ["code"],
    gateRun: ({command: "sh check.sh", sha: $sha, exitCode: 1} + (if ($names | length) > 0 then {environment: $names} else {} end))}' > "$out"
  exit 0
fi
jq -n --arg sha "$head" --argjson names "$names" '{issue: 7, verdict: "proved", reason: "the change holds on this head", pr: 9, sha: $sha, touches: ["code"],
  gateRun: ({command: "sh check.sh", sha: $sha, exitCode: 0} + (if ($names | length) > 0 then {environment: $names} else {} end))}' > "$out"
gh pr ready 9
SH
echo '{"issue":7,"verdict":"coded","reason":"the fixed file is in","branch":"BRANCH","sha":"SHA","gated":"SHA","handoff":"src/fixed added","touches":["code"]}' > "$W/answers/verdict.coder-revise.json"
sed -i "s#BRANCH#$BRANCH#" "$W/answers/verdict.coder-revise.json"
cat > "$W/answers/verdict.coder-revise.sh" <<'SH'
set -e
gh turn coder-revise "in $(basename "$PWD")"
sh "$SCENE_W/saw.sh" coder
echo fixed > src/fixed
git add src/fixed
git -c user.name=fixture -c user.email=fixture@example.invalid -c commit.gpgsign=false commit -q -m 'fix: add the fixed file itself'
git push -q origin HEAD
sed -i "s/SHA/$(git rev-parse HEAD)/g" "${LOOP_RESULT_DIR:-.}/loop-code.json"
# The CI job passes on this commit.
sed -i 's/"conclusion":"FAILURE"/"conclusion":"SUCCESS"/' "$SCENE_W/state/checks.json"
sed -i 's/"conclusion":"failure"/"conclusion":"success"/' "$SCENE_W/state/suites.json"
SH
echo '{"pr":9,"decision":"merge","adequacy":"the fixture reviewer accepts this head","confidence":"high","blocking":[],"touches":["code"]}' > "$W/answers2/review.json"
cat > "$W/answers2/review.reviewer.sh" <<'SH'
gh turn reviewer "in $(basename "$PWD")"
sh "$SCENE_W/saw.sh" reviewer
SH
echo 0 > "$S/seq"; echo 100 > "$S/next-id"; : > "$W/calls.log"; : > "$W/turns.log"; : > "$W/folder.log"
echo '{"login":"fixture-bot"}' > "$S/user.json"
echo '{"data":{"repository":{}}}' > "$S/blocker-states.json"
coded="<!-- loop-step coded run=earlier-run-1-1 branch=$BRANCH sha=$A gated=$A touches=code maker=fixture -->
**Coded** at \`${A:0:12}\` on \`$BRANCH\`; proving next."
claim='<!-- carve-claim kind=working run=earlier-run-1-1 at=2026-12-25T10:00:00.000Z expires=2026-12-25T10:30:00.000Z token=00000000-0000-4000-8000-000000000001 -->'
unclaim='<!-- carve-unclaim kind=working run=earlier-run-1-1 -->'
jq -n --arg claim "$claim" --arg coded "$coded" --arg unclaim "$unclaim" '
  def c($n; $b): {id: "IC_\($n)", dbid: $n, author: {login: "fixture-bot"}, body: $b, createdAt: "2026-12-25T10:0\($n - 90):00Z"};
  {number: 7, title: "add the fixed file", author: {login: "a-person"}, assignees: [],
   body: "the issue body", state: "OPEN", stateReason: null, labels: [{name: "size: 2"}, {name: "loop/coded-by: fixture"}],
   createdAt: "2026-12-21T10:00:00Z", updatedAt: "2026-12-21T10:00:00Z", closedAt: null, parent: null, subIssues: [],
   subIssuesSummary: {total: 0, completed: 0, percentCompleted: 0}, blockedBy: [], milestone: null,
   comments: [c(91; $claim), c(92; $coded), c(93; $unclaim)],
   url: "https://github.com/example-owner/lift-fixture/issues/7"}' > "$S/issue-7.json"
jq -n --arg b "$BRANCH" '{number: 9, isDraft: true, mergedAt: null, merged: false, headRefName: $b,
  baseRefName: "main", body: "Refs #7", title: "fix: add the fixed file", state: "OPEN", createdAt: "2026-12-25T10:01:30Z",
  author: {login: "fixture-bot"}, isCrossRepository: false, mergeCommit: null, labels: [], prComments: [], files: [],
  url: "https://github.com/example-owner/lift-fixture/pull/9"}' > "$S/pr-9.json"
case "$SCENE" in M) concl=SUCCESS ;; *) concl=FAILURE ;; esac
echo "[{\"__typename\":\"CheckRun\",\"workflowName\":\"CI\",\"detailsUrl\":\"https://example.invalid/run\",\"startedAt\":\"2026-12-25T09:30:00Z\",\"completedAt\":\"2026-12-25T09:40:00Z\",\"name\":\"build\",\"status\":\"COMPLETED\",\"conclusion\":\"$concl\"}]" > "$S/checks.json"
echo "[{\"total_count\":1,\"check_suites\":[{\"id\":1,\"status\":\"completed\",\"conclusion\":\"$(echo $concl | tr A-Z a-z)\",\"latest_check_runs_count\":1,\"app\":{\"slug\":\"github-actions\"}}]}]" > "$S/suites.json"
(cd "$W/seed" && PATH="$W/bin:$PATH" bun -e "
  const { loopLabels } = await import('$SKILLS/fix-github-issue/lib/labels.ts');
  console.log(JSON.stringify(loopLabels().map(([name]) => ({ name }))));") > "$S/labels.json"
: > "$W/folder.log"

names() {
  sed -E -e "s/$A/<A>/g" -e "s/${A:0:12}/<A>/g" -e "s/${A:0:10}/<A>/g" -e "s/${A:0:9}/<A>/g" -e "s/${A:0:7}/<A>/g" \
    -e "s#$W#<W>#g" -e "s#$SKILLS#<skills>#g" -e 's/\x1b\[[0-9;]*m//g' -e 's/^[0-9]{2}:[0-9]{2}:[0-9]{2}  //' \
    -e 's/20[0-9]{2}-[0-9]{2}-[0-9]{2}T[0-9:.]+Z/<time>/g' -e 's/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/<token>/g' \
    -e 's/run=[A-Za-z0-9._-]+-[0-9]+-[0-9]+/run=<run>/g' -e 's/-(prover|reviewer|appraiser|coder[a-z-]*)-[0-9]+\.log/-\1-<n>.log/g' -e 's/in [0-9.]+ ?(ms|s)\b/in <time>/g' \
    -e 's/\b[0-9]+(\.[0-9]+)? ?(ms|s|seconds?|minutes?)\b/<duration>/g' -e 's/\b[0-9a-f]{40}\b/<B>/g' -e 's/\b[0-9a-f]{12}\b/<B>/g' -e 's/scope [a-z0-9_-]+\.scope/scope <scope>/g' -e 's/in loop-[a-z0-9_-]+\.scope/in <scope>/g' \
    -e 's/tmp\.[A-Za-z0-9]{6,}/tmp.<random>/g'
}
drive() { # starts the driver and waits for it; its output goes to out.txt
  ( cd "$W/seed" && exec env SCENE_W="$W" PATH="$W/bin:$PATH" NO_COLOR=1 APP_REGION=lane-region TMPDIR="$W/driver-tmp" \
      GIT_AUTHOR_NAME=fixture GIT_AUTHOR_EMAIL=fixture@example.invalid GIT_COMMITTER_NAME=fixture GIT_COMMITTER_EMAIL=fixture@example.invalid \
      bun "$SKILLS/burn-down-github-issues/loop.ts" --no-appraise --limit 4 --silent ) >> "$W/out.txt" 2>&1 &
  JOB=$!
  echo "\$ TMPDIR=<W>/driver-tmp bun <skills>/burn-down-github-issues/loop.ts --no-appraise --limit 4 --silent   # started in the fixture repository"
  local i=0; while kill -0 "$JOB" 2>/dev/null && [ $i -lt 2400 ]; do sleep 0.1; i=$((i + 1)); done
  if kill -0 "$JOB" 2>/dev/null; then echo "  (the driver is still running after 240 s; stopping the process this script started)"; kill -9 "$JOB"; fi
  wait "$JOB" 2>/dev/null; echo "  the driver exited with status $?"
}
listing() { # listing <directory>: its entries by kind, or that it is not there
  if [ -d "$1" ]; then
    local e; e=$(cd "$1" && find . -mindepth 1 -maxdepth 1 | sed 's#^\./##' | sort | tr '\n' ' ')
    echo "there, holding: ${e:-nothing}" | names
  else echo "not there"; fi
}
end_state() {
  local head; head=$(g --git-dir="$W/origin.git" rev-parse -q --verify "refs/heads/$BRANCH" 2>/dev/null) || head='(branch deleted)'
  echo "  issue 7: $(jq -r .state "$S/issue-7.json"), labels $(jq -c '[.labels[].name]' "$S/issue-7.json")"
  echo "  pull request 9: $(jq -r .state "$S/pr-9.json"), draft $(jq -r .isDraft "$S/pr-9.json"), head $head" | names
  echo "  main on the remote: $(g --git-dir="$W/origin.git" log -1 --format='%s' refs/heads/main), $(g --git-dir="$W/origin.git" rev-list --count --merges refs/heads/main) merge commit(s)"
  echo "  seat turns: prover $(grep -c 'TURN  prover' "$W/calls.log"), reviewer $(grep -c 'TURN  reviewer' "$W/calls.log"), coder (revision) $(grep -c 'TURN  coder-revise' "$W/calls.log"); calls the stand-in did not know: $(grep -c UNHANDLED "$W/calls.log")"
  echo "  the issue's lane <W>/lanes/issue-7: $([ -d "$W/lanes/issue-7" ] && echo there || echo 'not there')"
  echo "  the issue's scratch folder <W>/lanes/tmp/issue-7: $(listing "$W/lanes/tmp/issue-7")"
  echo "  <W>/lanes/tmp: $(listing "$W/lanes/tmp")"
  echo "  the driver's own temporary directory <W>/driver-tmp: $(listing "$W/driver-tmp")"
}

echo "scene $SCENE at $(g -C "$CHECKOUT" rev-parse HEAD)"
echo
case "$SCENE" in
M|D|R)
  case "$SCENE" in
    M) echo "start: issue 7 has pull request 9 (a draft, the driver's own, nobody driving it) at <A>, coded and gated at <A>; \`sh check.sh\` passes at <A>; the tracker shows the check build passed on <A>" ;;
    D) echo "start: issue 7 has pull request 9 (a draft, the driver's own, nobody driving it) at <A>, coded and gated at <A>; \`sh check.sh\` passes at <A>; the tracker shows the check build failed on <A>" ;;
    R) echo "start: issue 7 has pull request 9 (a draft, the driver's own, nobody driving it) at <A>, coded and gated at <A>; \`sh check.sh\` fails at <A>; the tracker shows the check build failed on <A>; the config holds ciEnvironment: { APP_REGION: 'ci-region' }" ;;
  esac
  echo "  the issue's scratch folder <W>/lanes/tmp/issue-7 before the driver starts: $(listing "$W/lanes/tmp/issue-7")"
  drive
  echo; echo "what each seat turn found in its own shell, in order:"; names < "$W/turns.log" | sed 's/^/    /'
  echo; echo "the first line of each seat turn's log, in order:"
  for f in $(ls -1tr "$W"/lanes/runs/7-*.log 2>/dev/null); do head -1 "$f" | names | sed -E 's/^<time> //; s/^/    /'; done
  echo; echo "the driver's lines about the proof, the review, the landing, and the close:"
  names < "$W/out.txt" | grep -E 'prov|Prov|review|Review|unprovable|block|merge|Merge|dead|DLQ|refus|coder|revis|land|Land|close|Close|scratch' | grep -vE '^ *(claim|label|unlabel|renew|unclaim) |skill commit|^seats:|^base ' | cut -c1-300 | sed 's/^/    | /'
  echo; echo "the issue's scratch folder as each tracker write was made (and the first read after a close), from the last seat turn on:"
  awk -F'\t' '
    /turn / { start = NR }
    { there[NR] = $1; call[NR] = $2 }
    END { for (i = start + 1; i <= NR; i++) {
            w = (call[i] ~ /^(pr (merge|ready|comment|edit|close)|issue (close|comment|edit)|api .*-X|api .*--method|label )/)
            if (w || afterclose) printf "    %-8s gh %s\n", there[i], call[i]
            afterclose = (call[i] ~ /^issue close/)
          } }' "$W/folder.log" | names | cut -c1-110
  echo; echo "end:"; end_state
  ;;
F)
  echo "the config holds:    ciEnvironment: { APP_REGION: 'ci-region', TMPDIR: '<W>/elsewhere' },"
  drive
  if grep -qE 'invalid|ciEnvironment' "$W/out.txt"; then names < "$W/out.txt" | grep -E 'invalid|^ +- ' | cut -c1-400 | sed 's/^/    | /'
  else echo "    (the driver printed no line about the config or about ciEnvironment)"; fi
  echo "  tracker calls made by this start: $(wc -l < "$W/calls.log"); seat turns started by it: $(grep -c TURN "$W/calls.log")"
  if [ -s "$W/turns.log" ]; then echo; echo "what each seat turn found in its own shell, in order:"; sed "s#$W/elsewhere#<W>/elsewhere#g" "$W/turns.log" | names | sed 's/^/    /'; fi
  ;;
esac
