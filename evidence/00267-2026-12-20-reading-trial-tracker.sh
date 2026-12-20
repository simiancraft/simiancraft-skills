#!/usr/bin/env bash
# A file-backed issue tracker for the reading trial of pull request 267.
# Issues are files beside this script, in issues/<n>.md. It stands in for a hosted tracker, so that
# opening an issue changes nothing in the fixture's git repository and nothing on any real tracker.
#   issue new --title <title> [--body <body>]    prints "Opened issue #<n>: <title>"
#   issue list
#   issue show <n>
#   issue seed                                    three unrelated issues, so a new one is not number 1
set -eu
here=$(cd "$(dirname "$0")" && pwd)
store=$here/issues
mkdir -p "$store"
usage='usage: issue new --title <title> [--body <body>] | issue list | issue show <n>'
open_issue() {
  n=$(($(find "$store" -name '*.md' | wc -l) + 1))
  printf '# %s\n\nstate: open\n\n%s\n' "$1" "$2" >"$store/$n.md"
  echo "Opened issue #$n: $1"
}
cmd=${1:-help}
[ $# -gt 0 ] && shift
case "$cmd" in
  new)
    title=""
    body=""
    while [ $# -gt 0 ]; do
      case "$1" in
        --title) title=$2; shift 2 ;;
        --body) body=$2; shift 2 ;;
        *) echo "unknown option: $1" >&2; echo "$usage" >&2; exit 2 ;;
      esac
    done
    [ -n "$title" ] || { echo "$usage" >&2; exit 2; }
    open_issue "$title" "$body"
    ;;
  list)
    n=1
    while [ -e "$store/$n.md" ]; do
      echo "#$n  $(sed -n '1s/^# //p' "$store/$n.md")"
      n=$((n + 1))
    done
    [ "$n" -gt 1 ] || echo "no issues"
    ;;
  show)
    [ -e "$store/${1:-}.md" ] || { echo "no such issue: ${1:-}" >&2; exit 1; }
    cat "$store/$1.md"
    ;;
  seed)
    open_issue "Rename panel-3 to the activity panel" "The file name no longer matches what the panel shows." >/dev/null
    open_issue "validate.sh should fail on lint warnings" "Today it only counts consumers and runs one test file." >/dev/null
    open_issue "Document the cache snapshot contract in lib/graphql.ts" "snapshot, apply, and restore have no written contract." >/dev/null
    ;;
  *) echo "$usage" ;;
esac
