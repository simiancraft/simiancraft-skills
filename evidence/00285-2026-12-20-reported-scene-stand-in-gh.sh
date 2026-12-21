#!/usr/bin/env bash
# A stand-in tracker for the scene: answers the two reads the floor makes from a JSON file, applies
# --state and --label the way a tracker's issue list does, records every call, and refuses the rest.
set -u
printf 'gh %s\n' "$*" >> "$SCENE_STATE/calls.log"
case "${1:-} ${2:-}" in
  'issue list')
    if [ "$(head -c 11 "$SCENE_STATE/tracker.json")" = UNREACHABLE ]; then
      echo 'error connecting to api.github.com' >&2
      exit 1
    fi
    state=open; label=''
    while [ $# -gt 0 ]; do
      case "$1" in
        --state) state=$2; shift ;;
        --label) label=$2; shift ;;
      esac
      shift
    done
    exec /usr/bin/jq -c --arg state "$state" --arg label "$label" \
      '[.[] | select(($state == "all") or ((.state | ascii_downcase) == $state))
            | select(($label == "") or any(.labels[]; .name == $label))
            | {number, title, labels}]' "$SCENE_STATE/tracker.json"
    ;;
  'pr list') echo '[]' ;;
  *) echo "stand-in gh: a call the scene does not answer: $*" >&2; exit 97 ;;
esac
