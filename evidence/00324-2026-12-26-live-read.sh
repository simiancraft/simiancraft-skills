#!/usr/bin/env bash
# live-read.sh <checkout> <owner/repo> <issue> [<issue> ...]
#
# Runs live-read.ts (beside this script) from inside <checkout> with a logging `gh` first on PATH:
# it appends the arguments of every gh process to a log, then runs the real gh with the caller's
# own configuration against the real GitHub API. Read-only. Ends with a count of the processes by
# their first two words, so a reader sees no write was started.
set -u
here=$(cd "$(dirname "$0")" && pwd -P)
checkout=$(cd "$1" && pwd -P)
shift
real_gh=$(command -v gh)
work=$(mktemp -d /tmp/proof-212-live-XXXXXX)
mkdir "$work/bin"
cat > "$work/bin/gh" <<GH
#!/usr/bin/env bash
printf '%s\x1f' "\$@" | tr '\n' ' ' >> "$work/argv.log"; echo >> "$work/argv.log"
exec "$real_gh" "\$@"
GH
chmod +x "$work/bin/gh"
: > "$work/argv.log"
echo "commit: $(git -C "$checkout" rev-parse HEAD)"
echo "gh: $("$real_gh" --version | head -1)"
echo "bun: $(bun --version)"
echo "at: $(date -u +%FT%TZ)"
echo
(cd "$checkout" && PATH="$work/bin:$PATH" NO_COLOR=1 ARGV_LOG="$work/argv.log" bun "$(ls "$here"/*live-read.ts | head -1)" "$@") 2>&1 | sed "s#$checkout#<checkout>#g"
echo "probe exit: ${PIPESTATUS[0]}"
echo
echo "gh processes, by their first two words:"
grep -v '^# mark' "$work/argv.log" | awk -F'\x1f' '{ print $1 " " $2 }' | sed -E 's#/issues/[0-9]+/#/issues/<n>/#' | LC_ALL=C sort | uniq -c | sed 's/^/   /'
