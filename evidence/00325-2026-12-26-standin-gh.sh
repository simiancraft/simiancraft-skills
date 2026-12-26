#!/bin/bash
# A stand-in `gh` for the label-transition probe. It is a separate process, so the shell under
# test spawns it for real. Each call appends one line to $STANDIN_LOG (its ordinal, its outcome,
# and its arguments exactly as received), then answers from $STANDIN_PLAN: lines of
# `<ordinal> <outcome>`, or `<ordinal>+ <outcome>` for that call and every later one. A call the
# plan does not name succeeds. The failure texts are the ones gh 2.108.0 prints.
n=$(($(wc -l <"$STANDIN_LOG") + 1))
outcome=$(awk -v n="$n" '{
  o = $1
  if (o ~ /\+$/) { sub(/\+$/, "", o); if (n >= o + 0) { print $2; exit } }
  else if (o + 0 == n) { print $2; exit }
}' "$STANDIN_PLAN")
outcome=${outcome:-ok}
{
  printf '%s\t%s\tgh ' "$n" "$outcome"
  printf '%q ' "$@"
  printf '\n'
} >>"$STANDIN_LOG"
case "$outcome" in
  ok) ;;
  quick)
    echo 'GraphQL: was submitted too quickly (addComment)' >&2
    exit 1
    ;;
  secondary)
    echo 'HTTP 403: You have exceeded a secondary rate limit. Please wait a few minutes before you try again. (https://api.github.com/graphql)' >&2
    exit 1
    ;;
  primary)
    echo 'gh: API rate limit exceeded for user ID 1. (HTTP 403)' >&2
    exit 1
    ;;
  forbidden)
    echo 'HTTP 403: Resource not accessible by integration (https://api.github.com/graphql)' >&2
    exit 1
    ;;
  exists)
    echo 'label with name "x" already exists; use `--force` to update its color and description' >&2
    exit 1
    ;;
  notfound)
    echo "failed to update https://github.com/o/r/issues/1: 'x' not found" >&2
    exit 1
    ;;
  *)
    echo "stand-in gh: unknown outcome $outcome" >&2
    exit 97
    ;;
esac
# What a read prints: a file named for the read, when the scene wrote one.
key=
if [ "$1" = label ] && [ "$2" = list ]; then
  key=label-list
elif [ "$1" = issue ] && [ "$2" = view ]; then
  key="view-$3-$5"
fi
if [ -n "$key" ] && [ -f "$STANDIN_READS/$key" ]; then cat "$STANDIN_READS/$key"; fi
exit 0
