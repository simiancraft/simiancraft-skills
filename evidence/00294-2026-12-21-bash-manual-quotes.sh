#!/usr/bin/env bash
# The two facts skills/android-emulator-flow-evidence/references/video.md takes from the bash
# manual, tested against the installed manual page and against the file at the commit of the
# checkout. White space is removed on both sides before matching, because the page wraps and
# hyphenates. A control sentence that is in neither is tested the same way.
#
#   00294-2026-12-21-bash-manual-quotes.sh <checkout>
set -u
CHECKOUT=$1
V=skills/android-emulator-flow-evidence/references/video.md
squash() { tr -d ' \t\n\r'; }
page=$(MANWIDTH=100000 man bash 2>/dev/null | col -bx | squash)
file=$(git -C "$CHECKOUT" show "HEAD:$V" | squash)
echo "== bash manual quotes; commit $(git -C "$CHECKOUT" rev-parse HEAD); $(date -u +%Y-%m-%dT%H:%M:%SZ)"
echo "== bash $BASH_VERSION; manual page of $(printf '%s' "$page" | wc -c) characters without white space; $V blob $(git -C "$CHECKOUT" rev-parse "HEAD:$V")"
pass=0; fail=0
t() { # t <where: page|file> <expected: in|out> <sentence>
  local hay; [ "$1" = page ] && hay=$page || hay=$file
  local needle; needle=$(printf '%s' "$3" | squash)
  local got=out; case $hay in *"$needle"*) got=in;; esac
  if [ "$got" = "$2" ]; then pass=$((pass+1)); echo "PASS ($1, found: $got) $3"; else fail=$((fail+1)); echo "FAIL ($1, found: $got, expected: $2) $3"; fi
}
t page in  'When job control is not in effect, asynchronous commands ignore SIGINT and SIGQUIT in addition to these inherited handlers.'
t page in  'This option is on by default for interactive shells on systems that support it'
t page out 'When job control is not in effect, asynchronous commands ignore SIGTERM'
t file in  'When job control is not in effect, asynchronous commands ignore SIGINT and SIGQUIT in addition to these inherited handlers.'
t file in  '"When job control is not in effect, asynchronous commands ignore SIGINT and SIGQUIT"'
t file in  'Bash turns it on by default for interactive shells only'
t file out 'When job control is not in effect, asynchronous commands ignore SIGTERM'
echo "== $pass pass, $fail fail"
[ "$fail" = 0 ]
