#!/usr/bin/env bash
# Stand-in gh for the lifted-dead-letter run: one tracker kept as files under $SCENE_W/state (one
# JSON file per issue and per pull request), changed only under one file lock. A pull request's head
# is read from the bare remote $SCENE_W/origin.git. Every call is logged to $SCENE_W/calls.log as
# READ or WRITE; a call this script does not know is logged UNHANDLED and exits 97. Nothing here
# reaches GitHub.
# Second version: adds `gh pr close`. Everything else is as in 00307-2026-12-25-lift-e2e-stand-in-gh.sh.
set -u
W=$SCENE_W; S=$W/state; LOG=$W/calls.log; ORIGIN=$W/origin.git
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
emit() { if [ -n "$jqexpr" ]; then jq -rc "$jqexpr" "$1"; else cat "$1"; fi; }
emits() { if [ -n "$jqexpr" ]; then jq -rc "$jqexpr"; else cat; fi; }
note_() { local n; n=$(( $(cat "$S/seq" 2>/dev/null || echo 0) + 1 )); echo "$n" > "$S/seq"; printf '%04d %s\n' "$n" "$1" >> "$LOG"; }
read_() { note_ "READ  gh$line"; }
write_() { note_ "WRITE gh$line"; }
unhandled() { note_ "UNHANDLED gh$line"; echo "stand-in gh: unhandled:$line" >&2; exit 97; }
after() { local want=$1 i; for ((i = 0; i < ${#args[@]}; i++)); do [ "${args[$i]}" = "$want" ] && { echo "${args[$((i + 1))]}"; return; }; done; }
has() { local w; for w in "${args[@]}"; do [ "$w" = "$1" ] && return 0; done; return 1; }
now() { date -u +%Y-%m-%dT%H:%M:%SZ; }
locked() { exec 9> "$S/.lock"; flock 9; }
prfile() { # prfile <number or branch>
  local f
  for f in "$S"/pr-*.json; do
    [ -e "$f" ] || continue
    if [ "$(jq -r .number "$f")" = "$1" ] || [ "$(jq -r .headRefName "$f")" = "$1" ]; then echo "$f"; return; fi
  done
}
head_of() { # head_of <pr file>
  git --git-dir="$ORIGIN" rev-parse -q --verify "refs/heads/$(jq -r .headRefName "$1")" 2>/dev/null && return
  cat "$1.last-head" 2>/dev/null
}
with_head() { jq --arg head "$(head_of "$1")" --slurpfile checks "$S/checks.json" '. + {headRefOid: $head, statusCheckRollup: $checks[0]}' "$1"; }
edit_labels() {
  local f=$1 add remove; add=$(after --add-label); remove=$(after --remove-label)
  [ -n "$add$remove" ] || unhandled
  jq --arg add "$add" --arg remove "$remove" '
    .labels |= (map(select(.name != $remove)) | if $add != "" and (map(.name) | index($add) | not) then . + [{name: $add}] else . end)
  ' "$f" > "$f.tmp" && mv "$f.tmp" "$f"
}
add_comment() { # add_comment <issue> <body>; prints the new database id
  local f="$S/issue-$1.json" id; id=$(( $(cat "$S/next-id") + 1 )); echo "$id" > "$S/next-id"
  jq --arg body "$2" --argjson dbid "$id" --arg at "$(now)" \
    '.comments += [{id: "IC_\($dbid)", dbid: $dbid, author: {login: "fixture-bot"}, body: $body, createdAt: $at}]' "$f" > "$f.tmp" && mv "$f.tmp" "$f"
  echo "$id"
}

key="${args[0]:-} ${args[1]:-}"; ep=${args[1]:-}
if [ "${args[0]:-}" = api ]; then for a in "${args[@]}"; do case "$a" in repos/*) ep=$a; key="api $a" ;; esac; done; fi
case "$key" in
  'turn '*) locked; note_ "TURN  ${args[1]} ${args[2]:-} (a seat's turn was started and answered from a fixture)"; exit 0 ;;
  'api user') locked; read_; emit "$S/user.json" ;;
  'issue list')
    locked; read_; want=$(after --state); want=${want:-open}
    jq -s --arg want "$want" 'map(select($want == "all" or (.state | ascii_downcase) == $want)) | sort_by(-.number)' "$S"/issue-*.json | emits ;;
  'issue view')
    locked; read_; f="$S/issue-${args[2]}.json"
    [ -f "$f" ] || { echo "GraphQL: Could not resolve to an Issue with the number of ${args[2]}." >&2; exit 1; }
    emit "$f" ;;
  'issue comment') locked; write_; id=$(add_comment "${args[2]}" "$(after --body)")
    echo "https://github.com/example-owner/lift-fixture/issues/${args[2]}#issuecomment-$id" ;;
  'issue edit') locked; write_; edit_labels "$S/issue-${args[2]}.json" ;;
  'issue close')
    locked; write_; f="$S/issue-${args[2]}.json"
    jq --arg at "$(now)" '.state = "CLOSED" | .stateReason = "COMPLETED" | .closedAt = $at' "$f" > "$f.tmp" && mv "$f.tmp" "$f" ;;
  'pr list')
    locked; read_; want=$(after --state); want=${want:-open}
    for f in "$S"/pr-*.json; do [ -e "$f" ] && with_head "$f"; done |
      jq -s --arg want "$want" 'map(select($want == "all" or (.state | ascii_downcase) == $want))' | emits ;;
  'pr view')
    locked; read_; f=$(prfile "${args[2]}")
    [ -n "$f" ] || { echo "no pull requests found for branch \"${args[2]}\"" >&2; exit 1; }
    with_head "$f" | emits ;;
  'pr edit') locked; write_; edit_labels "$(prfile "${args[2]}")" ;;
  'pr comment') locked; write_; f=$(prfile "${args[2]}"); jq --arg b "$(after --body)" '.prComments += [$b]' "$f" > "$f.tmp" && mv "$f.tmp" "$f" ;;
  'pr close')
    locked; write_; f=$(prfile "${args[2]}")
    jq --arg at "$(now)" '.state = "CLOSED" | .closedAt = $at' "$f" > "$f.tmp" && mv "$f.tmp" "$f" ;;
  'pr ready')
    locked; write_; f=$(prfile "${args[2]}")
    if has --undo; then draft=true; else draft=false; fi
    jq --argjson d "$draft" '.isDraft = $d' "$f" > "$f.tmp" && mv "$f.tmp" "$f" ;;
  'pr merge')
    locked; write_; if has --disable-auto; then exit 0; fi
    f=$(prfile "${args[2]}"); want=$(after --match-head-commit)
    if [ "$(jq -r .isDraft "$f")" = true ]; then echo 'GraphQL: Pull Request is still a draft (mergePullRequest)' >&2; exit 1; fi
    head_of "$f" > "$f.last-head.tmp" && mv "$f.last-head.tmp" "$f.last-head"
    if [ "$want" != "$(head_of "$f")" ]; then echo 'GraphQL: Head branch was modified. Review and try the merge again. (mergePullRequest)' >&2; exit 1; fi
    g="git --git-dir=$ORIGIN"; base=$($g rev-parse refs/heads/main)
    tree=$($g merge-tree --write-tree "$base" "$want") || { echo 'GraphQL: Pull Request is not mergeable (mergePullRequest)' >&2; exit 1; }
    made=$(GIT_AUTHOR_NAME=forge GIT_AUTHOR_EMAIL=forge@example.invalid GIT_COMMITTER_NAME=forge GIT_COMMITTER_EMAIL=forge@example.invalid $g commit-tree "$tree" -p "$base" -p "$want" -m "Merge pull request #$(jq -r .number "$f")")
    $g update-ref refs/heads/main "$made"
    jq --arg oid "$made" --arg at "$(now)" '.mergedAt = $at | .state = "MERGED" | .merged = true | .mergeCommit = {oid: $oid}' "$f" > "$f.tmp" && mv "$f.tmp" "$f"
    note_ "MERGE applied: main is now a merge of $want" ;;
  'label list') locked; read_; emit "$S/labels.json" ;;
  'label create') locked; write_; jq --arg n "${args[2]}" '. + [{name: $n}]' "$S/labels.json" > "$S/labels.json.tmp" && mv "$S/labels.json.tmp" "$S/labels.json" ;;
  'api graphql')
    case "${args[*]}" in *query=mutation*) locked; unhandled ;; esac
    locked; read_; emit "$S/blocker-states.json" ;;
  api\ repos/*)
    case "$ep" in
      */issues/*/events) locked; read_; echo '[]' | emits ;;
      */issues/*/timeline*) locked; read_; echo '[]' | emits ;;
      */issues/*/comments*)
        n=$(echo "$ep" | sed -E 's#.*/issues/([0-9]+)/comments.*#\1#')
        if has POST; then locked; unhandled; fi
        locked; read_
        jq '[.comments[] | {id: .dbid, node_id: .id, user: {login: .author.login}, body: .body, created_at: .createdAt}]' "$S/issue-$n.json" | emits ;;
      */issues/comments/*)
        id=$(basename "$ep")
        if has PATCH; then
          locked; write_; body=$(after -f); body=${body#body=}
          for f in "$S"/issue-*.json; do
            jq --arg body "$body" --argjson id "$id" '.comments |= map(if .dbid == $id then .body = $body else . end)' "$f" > "$f.tmp" && mv "$f.tmp" "$f"
          done
          echo '{}' | emits; exit 0
        fi
        locked; unhandled ;;
      */commits/*/check-runs*)
        locked; read_
        jq '{check_runs: [.[] | {name, conclusion: (.conclusion | if . == "" or . == null then null else ascii_downcase end), status: (.status | ascii_downcase)}]}' "$S/checks.json" | emits ;;
      */commits/*/statuses*) locked; read_; echo '[]' | emits ;;
      */commits/*/check-suites*) locked; read_; emit "$S/suites.json" ;;
      */commits/*)
        locked; read_; c=$(basename "$ep")
        git --git-dir="$ORIGIN" cat-file -e "$c^{commit}" 2>/dev/null || { echo 'gh: No commit found for SHA (HTTP 422)' >&2; exit 1; }
        git --git-dir="$ORIGIN" log -1 --format='%H %P' "$c" | jq -R 'split(" ") | {sha: .[0], parents: [.[1:][] | {sha: .}]}' | emits ;;
      */branches/*/protection/required_status_checks)
        locked; read_; echo '{"message":"Branch not protected","status":"404"}'; echo 'gh: Branch not protected (HTTP 404)' >&2; exit 1 ;;
      */rules/branches/*) locked; read_; echo '[]' | emits ;;
      *) locked; unhandled ;;
    esac ;;
  *) locked; unhandled ;;
esac
