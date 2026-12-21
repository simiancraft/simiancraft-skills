#!/usr/bin/env bash
# land-e2e.sh <checkout>
#
# Drives `fix.ts --issue 7 --land` end to end from the checkout named, against a stand-in tracker.
# Nothing here reaches GitHub: a recording `gh` is first on PATH and answers from files in a
# temporary directory; it applies `--remove-label` to those files, so a later read sees the write.
# The checkout's code runs unmodified; the target repository is a new, empty git repository with
# its own config (maxPoints 2, a worktreeRoot inside the temporary directory, no board pointer).
# `codex`, `claude`, and `agy` are stand-ins that exit 99 if run; no scenario reaches an agent.
#
# Needs bash, git, jq, and bun on PATH.
#
# Output is normalized: log clock times read HH:MM:SS, the checkout prints as <checkout>, and the
# temporary directory as <work>.
set -u
[ $# -eq 1 ] || { echo "usage: land-e2e.sh <checkout>" >&2; exit 2; }
CHECKOUT=$(cd "$1" && pwd -P)
WORK=$(mktemp -d)
BIN=$WORK/bin; STATE=$WORK/state; REPO=$WORK/target-repo
REAL_GIT=$(command -v git)
mkdir -p "$BIN" "$STATE" "$REPO"
export FAKE_STATE=$STATE FAKE_LOG=$WORK/calls.log

# ---- the stand-in gh ---------------------------------------------------------------------------
cat > "$BIN/gh" <<'GH'
#!/usr/bin/env bash
set -u
line=$(printf ' %q' "$@")
args=(); jqexpr=''
while [ $# -gt 0 ]; do
  case "$1" in
    -R) shift 2 ;;
    --jq) jqexpr=$2; shift 2 ;;
    *) args+=("$1"); shift ;;
  esac
done
emit() { if [ -n "$jqexpr" ]; then jq -r "$jqexpr" "$1"; else cat "$1"; fi; }
read_() { echo "READ  gh$line" >> "$FAKE_LOG"; }
write_() { echo "WRITE gh$line" >> "$FAKE_LOG"; }
case "${args[0]:-} ${args[1]:-}" in
  'api user') read_; emit "$FAKE_STATE/user.json" ;;
  'issue view')
    read_
    f="$FAKE_STATE/issue-${args[2]}.json"
    [ -f "$f" ] || { echo "GraphQL: Could not resolve to an Issue with the number of ${args[2]}." >&2; exit 1; }
    emit "$f" ;;
  'pr list') read_; emit "$FAKE_STATE/pulls.json" ;;
  'api graphql')
    case "${args[*]}" in *query=mutation*) echo "UNHANDLED gh$line" >> "$FAKE_LOG"; echo "stand-in gh: unhandled:$line" >&2; exit 97 ;; esac
    read_; emit "$FAKE_STATE/blocker-states.json" ;;
  'label list') read_; emit "$FAKE_STATE/labels.json" ;;
  'issue edit')
    [ "${args[3]:-}" = '--remove-label' ] && [ ${#args[@]} -eq 5 ] || { echo "UNHANDLED gh$line" >> "$FAKE_LOG"; echo "stand-in gh: unhandled:$line" >&2; exit 97; }
    write_
    f="$FAKE_STATE/issue-${args[2]}.json"
    jq --arg l "${args[4]}" '.labels |= map(select(.name != $l))' "$f" > "$f.tmp" && mv "$f.tmp" "$f" ;;
  'pr edit')
    [ "${args[3]:-}" = '--remove-label' ] && [ ${#args[@]} -eq 5 ] || { echo "UNHANDLED gh$line" >> "$FAKE_LOG"; echo "stand-in gh: unhandled:$line" >&2; exit 97; }
    write_
    f="$FAKE_STATE/pulls.json"
    jq --arg l "${args[4]}" --argjson n "${args[2]}" 'map(if .number == $n then .labels |= map(select(.name != $l)) else . end)' "$f" > "$f.tmp" && mv "$f.tmp" "$f" ;;
  api\ repos/*)
    case "${args[1]}" in
      */issues/*/events) read_; emit "$FAKE_STATE/events-$(basename "$(dirname "${args[1]}")").json" ;;
      */issues/*/comments)
        case " ${args[*]} " in *' -X GET '*) ;; *) echo "UNHANDLED gh$line" >> "$FAKE_LOG"; echo "stand-in gh: unhandled:$line" >&2; exit 97 ;; esac
        read_; jq -s '.' "$FAKE_STATE/rest-comments-$(basename "$(dirname "${args[1]}")").json" ;;
      *) echo "UNHANDLED gh$line" >> "$FAKE_LOG"; echo "stand-in gh: unhandled:$line" >&2; exit 97 ;;
    esac ;;
  *) echo "UNHANDLED gh$line" >> "$FAKE_LOG"; echo "stand-in gh: unhandled:$line" >&2; exit 97 ;;
esac
GH
for agent in codex claude agy; do
  printf '#!/usr/bin/env bash\necho "AGENT %s" >> "$FAKE_LOG"\nexit 99\n' "$agent" > "$BIN/$agent"
done
chmod +x "$BIN"/*

# ---- the target repository ---------------------------------------------------------------------
"$REAL_GIT" -C "$REPO" init -q -b main
cat > "$REPO/fix-github-issue.config.ts" <<'CONFIG'
export default {
  maxPoints: 2,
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

# ---- the tracker's state: issue #7, parked by the merge boundary, with open pull request #9 -----
BOUNDARY='<!-- loop-note -->\nautoMerge is code-only and the change touches code, stored-string'
seed() { # seed <blockers-json> <label>...: what blocks issue #7, and the labels it carries
  local labels blockers=$1
  shift
  labels=$(printf '%s\n' "$@" | jq -R '{name: .}' | jq -s '.')
  echo '{"login":"fixture-bot"}' > "$STATE/user.json"
  jq -n --argjson labels "$labels" --argjson blockers "$blockers" --arg note "$(printf "$BOUNDARY")" '{
    number: 7, title: "a parked, approved change", author: {login: "a-person"}, assignees: [],
    body: "the issue body", state: "OPEN", stateReason: null, labels: $labels,
    createdAt: "2026-12-01T10:00:00Z", closedAt: null, parent: null, subIssues: [],
    subIssuesSummary: {total: 0, completed: 0, percentCompleted: 0}, blockedBy: $blockers,
    comments: [{id: "IC_note", author: {login: "fixture-bot"}, body: $note, createdAt: "2026-12-02T09:00:00Z"}],
    url: "https://github.com/example-owner/land-fixture/issues/7"
  }' > "$STATE/issue-7.json"
  jq -n --arg note "$(printf "$BOUNDARY")" '{id: 1001, node_id: "IC_note", user: {login: "fixture-bot"}, body: $note, created_at: "2026-12-02T09:00:00Z"}' > "$STATE/rest-comments-7.json"
  echo '[{"event":"labeled","label":{"name":"loop/parked"},"created_at":"2026-12-02T09:00:05Z"}]' > "$STATE/events-7.json"
  # Issue #5, open, for the scenario where it blocks #7. gh lists a blocker without its state reason,
  # which the pipeline reads in a second call.
  jq -n '{number: 5, title: "an open blocker", author: {login: "a-person"}, assignees: [], body: "",
    state: "OPEN", stateReason: null, labels: [], createdAt: "2026-12-01T09:00:00Z", closedAt: null,
    parent: null, subIssues: [], subIssuesSummary: {total: 0, completed: 0, percentCompleted: 0},
    blockedBy: [], comments: [], url: "https://github.com/example-owner/land-fixture/issues/5"}' > "$STATE/issue-5.json"
  : > "$STATE/rest-comments-5.json"
  echo '{"data":{"repository":{"i5":{"number":5,"state":"OPEN","stateReason":null}}}}' > "$STATE/blocker-states.json"
  echo '[{"number":9,"isDraft":false,"mergedAt":null,"headRefName":"fix/a-parked-change-7","body":"Refs #7","title":"fix: a parked change","state":"OPEN","labels":[{"name":"loop/parked"}]}]' > "$STATE/pulls.json"
  # Every label the pipeline writes already exists, so ensureLabels creates none.
  (cd "$REPO" && PATH="$BIN:$PATH" bun -e "
    const { loopLabels } = await import('$CHECKOUT/skills/fix-github-issue/lib/labels.ts');
    console.log(JSON.stringify(loopLabels().map(([name]) => ({ name }))));
  ") > "$STATE/labels.json"
  : > "$FAKE_LOG"
}
state() {
  echo "  issue #7 labels: $(jq -c '[.labels[].name]' "$STATE/issue-7.json")"
  echo "  pull request #9 labels: $(jq -c '[.[] | select(.number == 9) | .labels[].name] ' "$STATE/pulls.json")"
}
run() { # run <flags>...
  : > "$FAKE_LOG"
  echo "\$ bun run <checkout>/skills/fix-github-issue/fix.ts $*"
  (cd "$REPO" && PATH="$BIN:$PATH" NO_COLOR=1 bun run "$CHECKOUT/skills/fix-github-issue/fix.ts" "$@" 2>&1)
  local rc=$?
  echo "exit code: $rc"
  echo "tracker calls, in order:"
  sed 's/^/  /' "$FAKE_LOG"
  echo "writes: $(grep -c '^WRITE' "$FAKE_LOG")   unhandled: $(grep -c '^UNHANDLED' "$FAKE_LOG")   agents run: $(grep -c '^AGENT' "$FAKE_LOG")"
  echo "tracker state after:"
  state
}
scenario() { echo; echo "=== $1"; }

{
echo "land-e2e: fix.ts --land against a stand-in tracker"
echo "checkout commit: $("$REAL_GIT" -C "$CHECKOUT" rev-parse HEAD)"
echo "modified or untracked files under skills/ in the checkout: $("$REAL_GIT" -C "$CHECKOUT" status --porcelain -- skills | wc -l)"
echo "bun $(bun --version)"

scenario "A. sized 3, ceiling 2 (the config's): --land"
seed '[]' 'loop/parked' 'size: 3'
echo "tracker state before:"; state
run --issue 7 --land

scenario "A2. the same command again, on the state A left"
run --issue 7 --land

scenario "B. sized 3 and blocked by open issue #5, ceiling raised for this issue: --land --max-points 3"
seed '[{"number":5,"state":"OPEN","url":"https://github.com/example-owner/land-fixture/issues/5"}]' 'loop/parked' 'size: 3'
echo "tracker state before:"; state
run --issue 7 --land --max-points 3

scenario "C. sized 3, a malformed ceiling: --land --max-points abc"
seed '[]' 'loop/parked' 'size: 3'
echo "tracker state before:"; state
run --issue 7 --land --max-points abc
} 2>&1 | sed -E -e "s#$CHECKOUT#<checkout>#g" -e "s#$WORK#<work>#g" -e 's/^[0-9]{2}:[0-9]{2}:[0-9]{2}  /HH:MM:SS  /' -e 's/\x1b\[[0-9;]*m//g'
