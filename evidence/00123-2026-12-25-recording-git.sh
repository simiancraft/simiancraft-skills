#!/bin/bash
# Recording stand-in: logs every call, then runs the real git.
[ -n "$GIT_CALL_LOG" ] && printf '%s\n' "$*" >> "$GIT_CALL_LOG"
exec /usr/bin/git "$@"
