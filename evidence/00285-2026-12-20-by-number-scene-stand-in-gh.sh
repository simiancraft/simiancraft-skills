#!/usr/bin/env bash
# A stand-in tracker for the scene. It answers the reads the floor makes from one JSON file, records
# every call, and refuses everything else, so nothing reaches a real tracker and nothing is written.
#
#   issue list       applies --state, --label, and --limit, newest issue first, the way a tracker's
#                    issue list does
#   issue view <n>   answers the fields named by --json for that number, open or closed; a number
#                    the file does not hold fails the way a missing issue does
#   label list       answers the one label the floor asks about
#   pr list          answers no merges
#   issue create     recorded, then refused: the scene shows that it was asked for, and files nothing
set -u
# One line a call: an issue body runs to many lines, and only its first is kept in the record.
call=$(printf 'gh %s' "$*")
first=${call%%$'\n'*}
[ "$first" = "$call" ] || first="$first [the rest of the body is not recorded]"
printf '%s\n' "$first" >> "$SCENE_STATE/calls.log"
unreachable() {
  if [ "$(head -c 11 "$SCENE_STATE/tracker.json")" = UNREACHABLE ]; then
    echo 'error connecting to api.github.com' >&2
    exit 1
  fi
}
case "${1:-} ${2:-}" in
  'issue list')
    unreachable
    state=open; label=''; limit=30
    while [ $# -gt 0 ]; do
      case "$1" in
        --state) state=$2; shift ;;
        --label) label=$2; shift ;;
        --limit) limit=$2; shift ;;
      esac
      shift
    done
    exec /usr/bin/jq -c --arg state "$state" --arg label "$label" --argjson limit "$limit" \
      '[.[] | select(($state == "all") or ((.state | ascii_downcase) == $state))
            | select(($label == "") or any(.labels[]; .name == $label))]
       | sort_by(-.number) | .[:$limit] | map({number, title, labels})' "$SCENE_STATE/tracker.json"
    ;;
  'issue view')
    unreachable
    number=$3; fields='number,state,labels'
    while [ $# -gt 0 ]; do
      case "$1" in
        --json) fields=$2; shift ;;
      esac
      shift
    done
    /usr/bin/jq -ce --argjson number "$number" --arg fields "$fields" \
      '(.[] | select(.number == $number)) as $row
       | ($fields | split(",")) as $keys
       | $row | with_entries(select(.key as $k | $keys | index($k)))' "$SCENE_STATE/tracker.json" && exit 0
    echo "GraphQL: Could not resolve to an issue or pull request with the number of $number. (repository.issue)" >&2
    exit 1
    ;;
  'label list') echo 'floor/incident' ;;
  'pr list') echo '[]' ;;
  'issue create')
    echo 'stand-in gh: issue create is recorded and refused; the scene files nothing' >&2
    exit 97
    ;;
  *) echo "stand-in gh: a call the scene does not answer: $*" >&2; exit 97 ;;
esac
