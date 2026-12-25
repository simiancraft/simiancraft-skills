#!/usr/bin/env bash
# land-on-approval-e2e-v3.sh <checkout> [scenario letters, default all]
#
# Version 3 of land-on-approval-e2e.sh. Scenes A to M are as they were in version 2. New: scenes N
# and O, where a check run sits QUEUED while the landing waits and the fixture's config sets
# stuckCheckMinutes to 0.25 (15 seconds); and a tracker that can also change the head's checks and
# check suites a named number of seconds into the run (`later_after`), not only after its first
# read of the check suites. Either change logs a CHANGE line.
#
# Drives `fix.ts --issue 7 --land` as a process, unmodified, from the checkout named, against a
# stand-in tracker and a local git remote. Nothing here reaches GitHub: a recording `gh` is first
# on PATH; it answers reads from files in a temporary directory, applies writes to those files (so
# a later read sees them), logs every call as READ or WRITE, and exits 97 on a call it does not
# know. `codex`, `claude`, and `agy` are stand-ins that log `AGENT <name>` and exit 99, so a run
# that starts a prover or a reviewer shows it and no model runs.
#
# The target is a new repository with a bare `origin`: `main`, and the branch of open pull request
# 9 one commit ahead of it. Issue 7 is parked by the merge boundary. Each scenario starts from a new
# copy and differs in one thing. The stand-in answers the pull request's head from the bare remote,
# so a push by the run is seen by the next read; its checks are the nodes the scenario names, for
# whatever commit the branch holds.
#
# Needs bash, git, jq, and bun on PATH. Output is normalized: clock times read HH:MM:SS, the
# checkout prints as <checkout>, the temporary directory as <work>, and commits by name.
set -u
[ $# -ge 1 ] || { echo "usage: land-on-approval-e2e-v3.sh <checkout> [letters]" >&2; exit 2; }
CHECKOUT=$(cd "$1" && pwd -P)
ONLY=${2:-ABCDEFGHIJKLMNO}
REAL_GIT=$(command -v git)
TOP=$(mktemp -d)
export GIT_AUTHOR_NAME=fixture GIT_AUTHOR_EMAIL=fixture@example.invalid
export GIT_COMMITTER_NAME=fixture GIT_COMMITTER_EMAIL=fixture@example.invalid
export GIT_AUTHOR_DATE='2026-12-01T10:00:00Z' GIT_COMMITTER_DATE='2026-12-01T10:00:00Z'

write_gh() { # the stand-in gh
cat > "$1" <<'GH'
#!/usr/bin/env bash
set -u
line=$(printf ' %q' "$@")
args=(); jqexpr=''
while [ $# -gt 0 ]; do
  case "$1" in
    -R) shift 2 ;;
    --jq) jqexpr=$2; shift 2 ;;
    --paginate|--slurp) shift ;;
    *) args+=("$1"); shift ;;
  esac
done
S=$FAKE_STATE
emit() { if [ -n "$jqexpr" ]; then jq -rc "$jqexpr" "$1"; else cat "$1"; fi; }
emits() { if [ -n "$jqexpr" ]; then jq -rc "$jqexpr"; else cat; fi; }
read_() { echo "READ  gh$line" >> "$FAKE_LOG"; }
write_() { echo "WRITE gh$line" >> "$FAKE_LOG"; }
unhandled() { echo "UNHANDLED gh$line" >> "$FAKE_LOG"; echo "stand-in gh: unhandled:$line" >&2; exit 97; }
head_now() { # the branch on the bare remote; once a merge deleted it, the head it had
  git --git-dir="$FAKE_ORIGIN" rev-parse -q --verify "refs/heads/$(jq -r .headRefName "$S/pr-9.json")" 2>/dev/null && return
  cat "$S/last-head"
}
after() { # the value following a flag
  local want=$1 i
  for ((i = 0; i < ${#args[@]}; i++)); do [ "${args[$i]}" = "$want" ] && { echo "${args[$((i + 1))]}"; return; }; done
}
has() { local w; for w in "${args[@]}"; do [ "$w" = "$1" ] && return 0; done; return 1; }
edit_labels() { # edit_labels <file> <jq path to the labels array>
  local f=$1 add remove
  add=$(after --add-label); remove=$(after --remove-label)
  [ -n "$add$remove" ] || unhandled
  jq --arg add "$add" --arg remove "$remove" '
    .labels |= (map(select(.name != $remove)) | if $add != "" and (map(.name) | index($add) | not) then . + [{name: $add}] else . end)
  ' "$f" > "$f.tmp" && mv "$f.tmp" "$f"
}
change_() { # put the scene's later checks and suites in place, and say so
  mv "$S/later-checks.json" "$S/checks.json"; mv "$S/later-suites.json" "$S/suites.json"
  echo "CHANGE the head's checks are now: $(jq -r '[.[] | "\(.name) (\(.status)/\(.conclusion // ""))"] | join(", ")' "$S/checks.json"); its suites: $(jq -r '[.[0].check_suites[] | "\(.app.slug) \(.status)"] | join(", ")' "$S/suites.json")" >> "$FAKE_LOG"
}
# A scene whose change is timed: once the run is that many seconds old, the next read sees it.
if [ -f "$S/later-after" ] && [ -f "$S/run-started" ] && [ -f "$S/later-checks.json" ] \
  && [ $(( $(date +%s) - $(cat "$S/run-started") )) -ge "$(cat "$S/later-after")" ]; then change_; fi
case "${args[0]:-} ${args[1]:-}" in
  'api user') read_; emit "$S/user.json" ;;
  'issue view')
    read_
    f="$S/issue-${args[2]}.json"
    [ -f "$f" ] || { echo "GraphQL: Could not resolve to an Issue with the number of ${args[2]}." >&2; exit 1; }
    emit "$f" ;;
  'issue comment')
    write_
    f="$S/issue-${args[2]}.json"; body=$(after --body); n=$(jq '.comments | length' "$f")
    jq --arg body "$body" --arg id "IC_$n" --arg at "2026-12-03T09:00:$(printf '%02d' "$n")Z" \
      '.comments += [{id: $id, author: {login: "fixture-bot"}, body: $body, createdAt: $at}]' "$f" > "$f.tmp" && mv "$f.tmp" "$f"
    echo "https://github.com/example-owner/land-fixture/issues/${args[2]}#issuecomment-$((2000 + n))" ;;
  'issue edit') write_; edit_labels "$S/issue-${args[2]}.json" ;;
  'issue close') write_; f="$S/issue-${args[2]}.json"; jq '.state = "CLOSED" | .stateReason = "COMPLETED" | .closedAt = "2026-12-03T10:00:05Z"' "$f" > "$f.tmp" && mv "$f.tmp" "$f" ;;
  'pr list') read_; jq -s '[.[0] + {headRefOid: $head}] ' --arg head "$(head_now)" "$S/pr-9.json" | emits ;;
  'pr view')
    read_
    jq --arg head "$(head_now)" --slurpfile checks "$S/checks.json" \
      '. + {headRefOid: $head, statusCheckRollup: $checks[0]}' "$S/pr-9.json" | emits ;;
  'pr edit') write_; edit_labels "$S/pr-9.json" ;;
  'pr comment') write_ ;;
  'pr ready')
    write_
    if has --undo; then draft=true; else draft=false; fi
    jq --argjson d "$draft" '.isDraft = $d' "$S/pr-9.json" > "$S/pr-9.json.tmp" && mv "$S/pr-9.json.tmp" "$S/pr-9.json" ;;
  'pr merge')
    write_
    has --disable-auto && exit 0
    want=$(after --match-head-commit)
    head_now > "$S/last-head.tmp" && mv "$S/last-head.tmp" "$S/last-head"
    [ "$want" = "$(head_now)" ] || { echo "GraphQL: Head branch was modified. Review and try the merge again. (mergePullRequest)" >&2; exit 1; }
    # A real merge commit in the bare remote: main's tip first, the pull request's head second.
    g="git --git-dir=$FAKE_ORIGIN"; base=$($g rev-parse refs/heads/main)
    tree=$($g merge-tree --write-tree "$base" "$want") || { echo "GraphQL: Pull Request is not mergeable (mergePullRequest)" >&2; exit 1; }
    made=$($g commit-tree "$tree" -p "$base" -p "$want" -m "Merge pull request #9")
    $g update-ref refs/heads/main "$made"
    jq --arg oid "$made" '.mergedAt = "2026-12-03T10:00:00Z" | .state = "MERGED" | .merged = true | .mergeCommit = {oid: $oid}' "$S/pr-9.json" > "$S/pr-9.json.tmp" && mv "$S/pr-9.json.tmp" "$S/pr-9.json" ;;
  'label list') read_; emit "$S/labels.json" ;;
  'label create') write_; jq --arg n "${args[2]}" '. + [{name: $n}]' "$S/labels.json" > "$S/labels.json.tmp" && mv "$S/labels.json.tmp" "$S/labels.json" ;;
  'api graphql')
    case "${args[*]}" in *query=mutation*) unhandled ;; esac
    read_; emit "$S/blocker-states.json" ;;
  api\ repos/*)
    case "${args[1]}" in
      */issues/*/events) read_; emit "$S/events-$(basename "$(dirname "${args[1]}")").json" ;;
      */issues/*/comments*)
        n=$(echo "${args[1]}" | sed -E 's#.*/issues/([0-9]+)/comments.*#\1#')
        if has POST || [ -n "$(after -f)$(after -F)$(after --input)" ] && ! has GET; then
          write_
          f="$S/issue-$n.json"; body=$(after -f); body=${body#body=}; c=$(jq '.comments | length' "$f")
          jq --arg body "$body" --arg id "IC_$c" --arg at "2026-12-03T09:00:$(printf '%02d' "$c")Z" \
            '.comments += [{id: $id, author: {login: "fixture-bot"}, body: $body, createdAt: $at}]' "$f" > "$f.tmp" && mv "$f.tmp" "$f"
          jq -n --argjson id "$((2000 + c))" --arg body "$body" '{id: $id, node_id: "IC", body: $body, user: {login: "fixture-bot"}}' | emits
        else
          read_
          jq '[.comments | to_entries[] | {id: (2000 + .key), node_id: .value.id, user: {login: .value.author.login}, body: .value.body, created_at: .value.createdAt}]' "$S/issue-$n.json" | emits
        fi ;;
      */issues/comments/*)
        if has DELETE; then write_; exit 0; fi
        if has PATCH; then write_; echo '{}' | emits; exit 0; fi
        unhandled ;;
      */commits/*/check-runs*)
        read_
        jq '{check_runs: [.[] | {name, conclusion: (.conclusion | if . == "" or . == null then null else ascii_downcase end), status: (.status | ascii_downcase)}]}' "$S/checks.json" | emits ;;
      */commits/*/statuses*) read_; echo '[]' | emits ;;
      */commits/*/check-suites*)
        read_; emit "$S/suites.json"
        # A scene with later checks: once this first read of the suites is answered, the head's
        # checks and suites become the later ones, as when a run ends while the landing waits.
        if [ -f "$S/later-checks.json" ] && [ ! -f "$S/later-after" ]; then change_; fi ;;
      */commits/*)
        read_; c=$(basename "${args[1]}")
        git --git-dir="$FAKE_ORIGIN" cat-file -e "$c^{commit}" 2>/dev/null || { echo 'gh: No commit found for SHA (HTTP 422)' >&2; exit 1; }
        git --git-dir="$FAKE_ORIGIN" log -1 --format='%H %P' "$c" | jq -R 'split(" ") | {sha: .[0], parents: [.[1:][] | {sha: .}]}' | emits ;;
      */branches/*/protection/required_status_checks)
        read_; echo '{"message":"Branch not protected","status":"404"}'; echo 'gh: Branch not protected (HTTP 404)' >&2; exit 1 ;;
      */rules/branches/*) read_; echo '[]' | emits ;;
      *) unhandled ;;
    esac ;;
  *) unhandled ;;
esac
GH
chmod +x "$1"
}

# ---- one scenario's world --------------------------------------------------------------------
fresh() { # sets WORK, BIN, STATE, REPO, ORIGIN, FAKE_LOG; issue 7 parked, pull request 9 open and ready
  WORK=$(mktemp -d -p "$TOP")
  BIN=$WORK/bin; STATE=$WORK/state; REPO=$WORK/target-repo; ORIGIN=$WORK/origin.git
  mkdir -p "$BIN" "$STATE" "$REPO"
  export FAKE_STATE=$STATE FAKE_LOG=$WORK/calls.log FAKE_ORIGIN=$ORIGIN
  write_gh "$BIN/gh"
  for agent in codex claude agy; do
    printf '#!/usr/bin/env bash\necho "AGENT %s (LOOP_ROLE=${LOOP_ROLE:-unset})" >> "$FAKE_LOG"\nexit 99\n' "$agent" > "$BIN/$agent"
  done
  chmod +x "$BIN"/*
  "$REAL_GIT" init -q --bare -b main "$ORIGIN"
  "$REAL_GIT" -C "$REPO" init -q -b main
  cat > "$REPO/fix-github-issue.config.ts" <<'CONFIG'
export default {
  maxPoints: 5,
  checksTimeoutMinutes: 1,
  requiredChecks: ['build'],STUCK_KNOB
  agentTimeoutMinutes: 1,
  maxWorkerAttempts: 1,
  project: {
    name: 'land-fixture',
    repo: 'example-owner/land-fixture',
    remote: 'origin',
    baseBranch: 'main',
    evidenceBranch: '__evidence_locker__',
    checkCommand: 'true',
    installCommand: 'true',
    conventionDocs: [],
    sizingScale: 'the Fibonacci point scale',
    sharedServices: [],
    portBase: 46000,
    portSpan: 1000,
    pathAliases: [],
    sourceExtensions: ['.ts'],
    alwaysInvalidates: [],
    touchPaths: { migration: [], ci: [] },
    worktreeRoot: '../lanes',
  },
};
CONFIG
  # A scene that sets STUCK writes the knob into the config; the others leave it unset.
  if [ -n "${STUCK:-}" ]; then sed -i "s/STUCK_KNOB/\n  stuckCheckMinutes: $STUCK,/" "$REPO/fix-github-issue.config.ts"
  else sed -i 's/STUCK_KNOB//' "$REPO/fix-github-issue.config.ts"; fi
  mkdir -p "$REPO/src" "$REPO/docs"
  printf '%s\n' 'export const greeting = "hello";' '' '// one' '// two' '// three' '// four' '// five' '// six' '' 'export const closing = "bye";' > "$REPO/src/greeting.ts"
  echo 'notes' > "$REPO/docs/notes.md"
  "$REAL_GIT" -C "$REPO" add -A
  "$REAL_GIT" -C "$REPO" commit -q -m 'chore: start'
  "$REAL_GIT" -C "$REPO" remote add origin "$ORIGIN"
  "$REAL_GIT" -C "$REPO" push -q origin main
  "$REAL_GIT" -C "$REPO" checkout -q -b fix/a-parked-change-7
  sed -i 's/"hello"/"hello, world"/' "$REPO/src/greeting.ts"
  "$REAL_GIT" -C "$REPO" commit -q -am 'fix: greet the world'
  "$REAL_GIT" -C "$REPO" push -q origin fix/a-parked-change-7
  APPROVED=$("$REAL_GIT" -C "$REPO" rev-parse HEAD)
  "$REAL_GIT" -C "$REPO" checkout -q main
  "$REAL_GIT" -C "$REPO" fetch -q origin
  echo '{"login":"fixture-bot"}' > "$STATE/user.json"
  local note='<!-- loop-note -->
autoMerge is code-only and the change touches code, stored-string'
  local coded="<!-- loop-step coded run=fixture-1 branch=fix/a-parked-change-7 sha=$APPROVED gated=$APPROVED touches=code,stored-string maker=anthropic -->
**Coded** at \`${APPROVED:0:12}\` on \`fix/a-parked-change-7\`; proving next."
  # The record exactly as the change writes it (`approvedComment` in lib/land.ts); main has no such function, so it is spelled here.
  local approved="<!-- loop-step approved pr=9 sha=$APPROVED touches=code,stored-string -->
**Approved** at \`${APPROVED:0:12}\` on pull request #9; the merge boundary holds it for a person."
  jq -n --arg coded "$coded" --arg approved "$approved" --arg note "$note" '{
    number: 7, title: "a parked, approved change", author: {login: "a-person"}, assignees: [],
    body: "the issue body", state: "OPEN", stateReason: null,
    labels: [{name: "loop/parked"}, {name: "size: 2"}],
    createdAt: "2026-12-01T10:00:00Z", closedAt: null, parent: null, subIssues: [],
    subIssuesSummary: {total: 0, completed: 0, percentCompleted: 0}, blockedBy: [],
    comments: [
      {id: "IC_0", author: {login: "fixture-bot"}, body: $coded, createdAt: "2026-12-02T08:00:00Z"},
      {id: "IC_1", author: {login: "fixture-bot"}, body: $approved, createdAt: "2026-12-02T09:00:00Z"},
      {id: "IC_2", author: {login: "fixture-bot"}, body: $note, createdAt: "2026-12-02T09:00:01Z"}],
    url: "https://github.com/example-owner/land-fixture/issues/7"
  }' > "$STATE/issue-7.json"
  echo '[{"event":"labeled","label":{"name":"loop/parked"},"created_at":"2026-12-02T09:00:05Z"}]' > "$STATE/events-7.json"
  echo '{"data":{"repository":{}}}' > "$STATE/blocker-states.json"
  jq -n '{number: 9, isDraft: false, mergedAt: null, merged: false, headRefName: "fix/a-parked-change-7",
    baseRefName: "main", body: "Refs #7", title: "fix: a parked change", state: "OPEN",
    author: {login: "fixture-bot"}, isCrossRepository: false, mergeCommit: null,
    labels: [{name: "loop/parked"}], url: "https://github.com/example-owner/land-fixture/pull/9"}' > "$STATE/pr-9.json"
  checks '{"name":"build","status":"COMPLETED","conclusion":"SUCCESS"}'
  suites
  (cd "$REPO" && PATH="$BIN:$PATH" bun -e "
    const { loopLabels } = await import('$CHECKOUT/skills/fix-github-issue/lib/labels.ts');
    console.log(JSON.stringify(loopLabels().map(([name]) => ({ name }))));
  ") > "$STATE/labels.json"
  : > "$FAKE_LOG"
}
checks() { # checks <node json>...: the check runs on the pull request's head, oldest first
  printf '%s\n' "$@" | jq -s '[.[] | {__typename: "CheckRun", workflowName: "CI", detailsUrl: "https://example.invalid/run", startedAt: "2026-12-02T08:30:00Z", completedAt: "2026-12-02T08:40:00Z"} + .]' > "$STATE/checks.json"
}
suites() { # suites [<suite json>...]: the check suites on the head; none still open by default
  if [ $# -eq 0 ]; then echo '[{"total_count":1,"check_suites":[{"id":1,"status":"completed","conclusion":"success","latest_check_runs_count":1,"app":{"slug":"github-actions"}}]}]' > "$STATE/suites.json"
  else printf '%s\n' "$@" | jq -s '[{total_count: length, check_suites: .}]' > "$STATE/suites.json"; fi
}
later() { # later <n>: the next n node arguments are the later checks; the rest are the later suites
  local n=$1; shift
  printf '%s\n' "${@:1:$n}" | jq -s '[.[] | {__typename: "CheckRun", workflowName: "CI", detailsUrl: "https://example.invalid/run", startedAt: "2026-12-02T08:30:00Z", completedAt: "2026-12-02T08:40:00Z"} + .]' > "$STATE/later-checks.json"
  shift "$n"
  printf '%s\n' "$@" | jq -s '[{total_count: length, check_suites: .}]' > "$STATE/later-suites.json"
}
later_after() { echo "$1" > "$STATE/later-after"; } # later_after <seconds>: the later checks and suites arrive that far into the run
comment() { # comment <author> <body>: one more comment on issue 7, newest
  jq --arg who "$1" --arg body "$2" '.comments += [{id: "IC_extra", author: {login: $who}, body: $body, createdAt: "2026-12-02T09:30:00Z"}]' "$STATE/issue-7.json" > "$STATE/i.tmp" && mv "$STATE/i.tmp" "$STATE/issue-7.json"
}
drop_record() { jq '.comments |= map(select(.body | test("loop-step approved") | not))' "$STATE/issue-7.json" > "$STATE/i.tmp" && mv "$STATE/i.tmp" "$STATE/issue-7.json"; }
push_to() { # push_to <branch> <file> <text> <subject>: a commit pushed to the bare remote from a side clone
  local side=$WORK/side
  [ -d "$side" ] || "$REAL_GIT" clone -q "$ORIGIN" "$side"
  "$REAL_GIT" -C "$side" fetch -q origin
  "$REAL_GIT" -C "$side" checkout -q -B "$1" "origin/$1"
  mkdir -p "$(dirname "$side/$2")"
  case "$3" in s/*) sed -i "$3" "$side/$2" ;; *) echo "$3" > "$side/$2" ;; esac
  "$REAL_GIT" -C "$side" add -A && "$REAL_GIT" -C "$side" commit -q -m "$4" && "$REAL_GIT" -C "$side" push -q origin "$1"
}
state() {
  local head branch='on the remote'
  head=$("$REAL_GIT" --git-dir="$ORIGIN" rev-parse -q --verify refs/heads/fix/a-parked-change-7) || { head=$(cat "$STATE/last-head"); branch='deleted from the remote'; }
  echo "  issue 7: $(jq -r .state "$STATE/issue-7.json"), labels $(jq -c '[.labels[].name]' "$STATE/issue-7.json")"
  echo "  pull request 9: $(jq -r 'if .mergedAt then "MERGED" else .state end' "$STATE/pr-9.json"), draft $(jq -r .isDraft "$STATE/pr-9.json"), labels $(jq -c '[.labels[].name]' "$STATE/pr-9.json"), head $([ "$head" = "$APPROVED" ] && echo '<approved commit>' || echo "a commit after the approved one ($("$REAL_GIT" --git-dir="$ORIGIN" log -1 --format=%s "$head"))"), branch $branch"
  echo "  checks on the head: $(jq -r '[.[] | "\(.name) (\(.status)/\(.conclusion // ""))"] | join(", ")' "$STATE/checks.json")"
  echo "  main on the remote: $("$REAL_GIT" --git-dir="$ORIGIN" log -1 --format='%s (%p)' refs/heads/main | sed -E 's/\(([0-9a-f]+ [0-9a-f]+)\)/(a merge commit)/; s/\([0-9a-f]*\)/(not a merge)/')"
  echo "  bot loop-step comments on issue 7, oldest first: $(jq -r '[.comments[] | select(.body | test("loop-step")) | (.body | capture("loop-step (?<k>[a-z]+)").k) + " by " + .author.login] | join("; ")' "$STATE/issue-7.json")"
}
run() {
  : > "$FAKE_LOG"
  local started; started=$(date +%s)
  echo "$started" > "$STATE/run-started"
  echo "\$ bun run <checkout>/skills/fix-github-issue/fix.ts --issue 7 --land"
  (cd "$REPO" && PATH="$BIN:$PATH" NO_COLOR=1 timeout -k 5 "${RUN_TIMEOUT:-240}" bun run "$CHECKOUT/skills/fix-github-issue/fix.ts" --issue 7 --land 2>&1)
  local rc=$?
  echo "exit code: $rc"
  echo "tracker calls after the park was lifted (reads of one kind in a row are counted):"
  awk '/WRITE gh pr edit 9 --remove-label loop\/parked/ {on=1; next} on' "$FAKE_LOG" | sed -E 's/--body .*/--body <text>/; s/-f body=.*/-f body=<text>/; s/--jq .*/--jq <filter>/' | uniq -c | sed -E 's/^ +1 /     /; s/^ +([0-9]+) (.*)/     \2   [x\1]/'
  echo "summary: draft flips $(grep -c '^WRITE gh pr ready 9 --undo' "$FAKE_LOG"), ready flips $(grep -c '^WRITE gh pr ready 9$' "$FAKE_LOG"), proof or review turns started $(grep -c '^AGENT' "$FAKE_LOG")$(grep '^AGENT' "$FAKE_LOG" | sort | uniq -c | awk '{printf " [%s x%s %s]", $3, $1, $4}'), merge calls $(grep -c '^WRITE gh pr merge 9 --merge' "$FAKE_LOG"), unhandled $(grep -c '^UNHANDLED' "$FAKE_LOG")"
  echo "run time: $(( $(date +%s) - started )) seconds (rounded down)"
  echo "state after:"
  state
}
scenario() { case "$ONLY" in *"$1"*) ;; *) return 1 ;; esac; echo; echo "=== $1. $2"; fresh; }

{
echo "land-on-approval-e2e-v3: fix.ts --issue 7 --land against a stand-in tracker and a local remote"
echo "checkout commit: $("$REAL_GIT" -C "$CHECKOUT" rev-parse HEAD)"
echo "modified or untracked files under skills/ in the checkout: $("$REAL_GIT" -C "$CHECKOUT" status --porcelain -- skills | wc -l)"
echo "bun $(bun --version)"
echo "the approval record spelled in this script against the checkout's approvedComment: $(cd "$CHECKOUT" && bun -e "
  const land = await import('$CHECKOUT/skills/fix-github-issue/lib/land.ts');
  if (typeof land.approvedComment !== 'function') { console.log('the checkout has no approvedComment'); process.exit(0); }
  const sha = 'a'.repeat(40);
  const spelled = '<!-- loop-step approved pr=9 sha=' + sha + ' touches=code,stored-string -->\\n**Approved** at \\\`' + sha.slice(0, 12) + '\\\` on pull request #9; the merge boundary holds it for a person.';
  console.log(land.approvedComment({ pr: 9, sha, touches: ['code', 'stored-string'] }) === spelled ? 'the same text' : 'DIFFERENT');
")"

if scenario A "the approval is recorded at the head, the pull request is ready, one run passed"; then
  echo "state before:"; state; run; fi

if scenario B "as A, and a newer run under the same check name failed (the reported case)"; then
  checks '{"name":"build","status":"COMPLETED","conclusion":"SUCCESS"}' '{"name":"build","status":"COMPLETED","conclusion":"FAILURE","startedAt":"2026-12-02T09:10:00Z","completedAt":"2026-12-02T09:50:00Z"}'
  echo "state before:"; state; run; fi

if scenario C "as A, and a newer run under the same check name is unfinished, its suite closed"; then
  checks '{"name":"build","status":"COMPLETED","conclusion":"SUCCESS"}' '{"name":"build","status":"IN_PROGRESS","conclusion":"","startedAt":"2026-12-02T09:10:00Z","completedAt":null}'
  echo "state before:"; state; run; fi

if scenario D "as C, and the unfinished run's suite is still open on the head, and stays open for the whole run (the checks timeout of this fixture is 1 minute)"; then
  checks '{"name":"build","status":"COMPLETED","conclusion":"SUCCESS"}' '{"name":"build","status":"IN_PROGRESS","conclusion":"","startedAt":"2026-12-02T09:10:00Z","completedAt":null}'
  suites '{"id":1,"status":"completed","conclusion":"success","latest_check_runs_count":1,"app":{"slug":"github-actions"}}' '{"id":2,"status":"in_progress","conclusion":null,"latest_check_runs_count":1,"app":{"slug":"github-actions"}}'
  echo "state before:"; state; run; fi

if scenario E "no approval record on the issue (a park written before this change)"; then
  drop_record
  echo "state before:"; state; run; fi

if scenario F "the record is there, and the only run under the check name failed"; then
  checks '{"name":"build","status":"COMPLETED","conclusion":"FAILURE"}'
  echo "state before:"; state; run; fi

if scenario G "the record is there, and a commit was pushed to the branch after it"; then
  push_to fix/a-parked-change-7 src/greeting.ts 's/"hello, world"/"hello, everyone"/' 'fix: greet everyone'
  echo "state before:"; state; run; fi

if scenario H "the record is there, and the pull request is a draft"; then
  jq '.isDraft = true' "$STATE/pr-9.json" > "$STATE/p.tmp" && mv "$STATE/p.tmp" "$STATE/pr-9.json"
  echo "state before:"; state; run; fi

if scenario I "the record is there, and main moved outside the work (docs/notes.md)"; then
  push_to main docs/notes.md 'more notes' 'docs: more notes'
  echo "state before:"; state; run; fi

if scenario J "the record is there, and main moved into the work (another line of src/greeting.ts, no conflict)"; then
  push_to main src/greeting.ts 's/"bye"/"goodbye"/' 'fix: a longer closing'
  echo "state before:"; state; run; fi

PASSED='{"name":"build","status":"COMPLETED","conclusion":"SUCCESS"}'
RUNNING='{"name":"build","status":"IN_PROGRESS","conclusion":"","startedAt":"2026-12-02T09:10:00Z","completedAt":null}'
SUITE1='{"id":1,"status":"completed","conclusion":"success","latest_check_runs_count":1,"app":{"slug":"github-actions"}}'
SUITE2_OPEN='{"id":2,"status":"in_progress","conclusion":null,"latest_check_runs_count":1,"app":{"slug":"github-actions"}}'

if scenario K "as D, and after the first read of the suites the newer run ends in failure and its suite closes"; then
  checks "$PASSED" "$RUNNING"; suites "$SUITE1" "$SUITE2_OPEN"
  later 2 "$PASSED" '{"name":"build","status":"COMPLETED","conclusion":"FAILURE","startedAt":"2026-12-02T09:10:00Z","completedAt":"2026-12-02T09:50:00Z"}' \
    "$SUITE1" '{"id":2,"status":"completed","conclusion":"failure","latest_check_runs_count":1,"app":{"slug":"github-actions"}}'
  echo "state before:"; state; run; fi

if scenario L "as D, and after the first read of the suites the newer run passes, its suite closes, and a check named lint, first seen then, has failed"; then
  checks "$PASSED" "$RUNNING"; suites "$SUITE1" "$SUITE2_OPEN"
  later 3 "$PASSED" '{"name":"build","status":"COMPLETED","conclusion":"SUCCESS","startedAt":"2026-12-02T09:10:00Z","completedAt":"2026-12-02T09:50:00Z"}' \
    '{"name":"lint","status":"COMPLETED","conclusion":"FAILURE","startedAt":"2026-12-02T09:10:00Z","completedAt":"2026-12-02T09:50:00Z"}' \
    "$SUITE1" '{"id":2,"status":"completed","conclusion":"failure","latest_check_runs_count":2,"app":{"slug":"github-actions"}}'
  echo "state before:"; state; run; fi

if scenario M "as A, and a check named lint, with no passing run, is unfinished in an open suite at the first look"; then
  checks "$PASSED" '{"name":"lint","status":"IN_PROGRESS","conclusion":"","startedAt":"2026-12-02T09:10:00Z","completedAt":null}'
  suites "$SUITE1" "$SUITE2_OPEN"
  echo "state before:"; state; run; fi
QUEUED='{"name":"build","status":"QUEUED","conclusion":"","detailsUrl":"https://example.invalid/run/2","startedAt":"2026-12-02T09:10:00Z","completedAt":null}'
SUITE2_QUEUED='{"id":2,"status":"queued","conclusion":null,"latest_check_runs_count":1,"app":{"slug":"github-actions"}}'

if STUCK=0.25 scenario N "as A, with stuckCheckMinutes 0.25 (15 seconds): a second run of build sits QUEUED in an open suite, and 40 seconds into the run it ends in failure and its suite closes"; then
  echo "config: $(grep -E 'checksTimeoutMinutes|stuckCheckMinutes' "$REPO/fix-github-issue.config.ts" | tr -s ' ' | tr '\n' ' ')"
  checks "$PASSED" "$QUEUED"; suites "$SUITE1" "$SUITE2_QUEUED"
  later 2 "$PASSED" '{"name":"build","status":"COMPLETED","conclusion":"FAILURE","detailsUrl":"https://example.invalid/run/2","startedAt":"2026-12-02T09:10:00Z","completedAt":"2026-12-02T09:50:00Z"}' \
    "$SUITE1" '{"id":2,"status":"completed","conclusion":"failure","latest_check_runs_count":1,"app":{"slug":"github-actions"}}'
  later_after 40
  echo "state before:"; state; run; fi

if STUCK=0.25 scenario O "as A, with stuckCheckMinutes 0.25 (15 seconds) and a second suite open: 5 seconds into the run a check named lint, with no passing run, appears QUEUED and never starts"; then
  echo "config: $(grep -E 'checksTimeoutMinutes|stuckCheckMinutes' "$REPO/fix-github-issue.config.ts" | tr -s ' ' | tr '\n' ' ')"
  checks "$PASSED"; suites "$SUITE1" "$SUITE2_QUEUED"
  later 2 "$PASSED" '{"name":"lint","status":"QUEUED","conclusion":"","detailsUrl":"https://example.invalid/run/3","startedAt":"2026-12-02T09:10:00Z","completedAt":null}' \
    "$SUITE1" "$SUITE2_QUEUED"
  later_after 5
  echo "state before:"; state; run; fi
} 2>&1 | sed -E -e "s#$CHECKOUT#<checkout>#g" -e "s#$TOP/tmp\.[A-Za-z0-9]+#<work>#g" -e "s#$TOP#<work>#g" -e 's/^[0-9]{2}:[0-9]{2}:[0-9]{2}  /HH:MM:SS  /' -e 's/\x1b\[[0-9;]*m//g' -e 's/[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+Z prover/<time> prover/g' -e 's/7-(prover|reviewer|coder[a-z-]*)-[0-9]+\.log/7-\1-<n>.log/g' -e 's/in [0-9.]+ ?(ms|s)\b/in <time>/g'
