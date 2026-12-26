#!/usr/bin/env bash
# Stand-in for the board calls of gh (a GitHub project read through `gh api graphql` and written
# through `gh project`), for 00317-2026-12-25-opening-e2e-v3.sh. The board is one file,
# $SCENE_W/state/board.json: the Status and Phase fields with their options, and one item per card.
# A card's issue state and labels are read from the tracker's own issue files, under the same file
# lock the tracker stand-in takes. Every call is logged to $SCENE_W/calls.log as BOARD-READ or
# BOARD-WRITE; a call this script does not know is logged UNHANDLED and exits 97. Every Status
# write is also logged to $SCENE_W/board.log with its time. Nothing here reaches GitHub.
set -u
W=$SCENE_W; S=$W/state; B=$S/board.json; LOG=$W/calls.log
line=$(printf ' %q' "$@"); line=${line:0:150}
exec 9> "$S/.lock"; flock 9
note_() { local n; n=$(( $(cat "$S/seq" 2>/dev/null || echo 0) + 1 )); echo "$n" > "$S/seq"; printf '%04d %s\n' "$n" "$1" >> "$LOG"; }
unhandled() { note_ "UNHANDLED gh$line"; echo "stand-in board: unhandled:$line" >&2; exit 97; }
after() { local want=$1; shift; while [ $# -gt 1 ]; do [ "$1" = "$want" ] && { echo "$2"; return; }; shift; done; }
case "${1:-} ${2:-}" in
  'api graphql')
    q=$(after -f "$@")
    case "$q" in
      *mutation*) unhandled ;;
      *'fields(first:'*) note_ "BOARD-READ gh$line"; jq '{data: {node: {fields: {nodes: [.status, .phase]}}}}' "$B" ;;
      *'items(first:'*)
        note_ "BOARD-READ gh$line"
        jq -s '.[0] as $b | (.[1:] | map({key: (.number | tostring), value: .}) | from_entries) as $issues
          | {data: {node: {items: {pageInfo: {hasNextPage: false, endCursor: null}, nodes: [
              $b.items[] | . as $i | $issues[($i.number | tostring)] as $issue | select($issue)
              | {id: $i.id, status: (if $i.status then {name: $i.status} else null end),
                 content: {number: $i.number, state: $issue.state, labels: {nodes: [$issue.labels[] | {name}]}}}]}}}}' \
          "$B" "$S"/issue-*.json ;;
      *) unhandled ;;
    esac ;;
  'project item-add')
    url=$(after --url "$@"); n=${url##*/}
    case "$n" in ''|*[!0-9]*) unhandled ;; esac
    note_ "BOARD-WRITE gh$line"
    jq --argjson n "$n" 'if any(.items[]; .number == $n) then . else .items += [{id: "PVTI_\($n)", number: $n, status: null, phase: null}] end' "$B" > "$B.tmp" && mv "$B.tmp" "$B"
    echo "PVTI_$n" ;;
  'project item-edit')
    id=$(after --id "$@"); field=$(after --field-id "$@"); option=$(after --single-select-option-id "$@")
    which=$(jq -r --arg f "$field" 'if .status.id == $f then "status" elif .phase.id == $f then "phase" else "" end' "$B")
    name=$(jq -r --arg w "$which" --arg o "$option" '.[$w].options[]? | select(.id == $o) | .name' "$B")
    [ -n "$which" ] && [ -n "$name" ] || unhandled
    note_ "BOARD-WRITE gh$line"
    jq --arg id "$id" --arg w "$which" --arg name "$name" '.items |= map(if .id == $id then .[$w] = $name else . end)' "$B" > "$B.tmp" && mv "$B.tmp" "$B"
    [ "$which" = status ] && echo "$(date +%s%N) ${id#PVTI_} $(jq -r --arg name "$name" '.keys[$name]' "$B")" >> "$W/board.log"
    exit 0 ;;
  'project item-list')
    note_ "BOARD-READ gh$line"
    jq '{items: [.items[] | {id, content: {number}, status}]}' "$B" ;;
  *) unhandled ;;
esac
