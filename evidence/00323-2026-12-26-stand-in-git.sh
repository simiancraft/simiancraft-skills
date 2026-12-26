#!/bin/sh
# A stand-in first on PATH for three scenes only: every call but a marked `ls-remote` goes to the real git.
if [ "$1" = ls-remote ] && [ -s "$PROBE_GIT_MODE_FILE" ]; then
  case "$(cat "$PROBE_GIT_MODE_FILE")" in
    silent) exit 1 ;;
    kill) kill -KILL $$ ;;
    warn-exit-0) echo 'warning: a line on stderr, and no ref on stdout' >&2; exit 0 ;;
  esac
fi
exec /usr/bin/git "$@"
