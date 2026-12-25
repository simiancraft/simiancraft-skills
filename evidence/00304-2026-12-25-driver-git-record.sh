#!/usr/bin/env bash
# driver-git-record.sh <checkout> <land-on-approval-e2e-v3.sh> [scenario letters, default AIJ]
#
# Records every git process started while `fix.ts --issue 7 --land` runs, unmodified, from the
# checkout named, and prints which of them carried GIT_DIR, GIT_COMMON_DIR, and GIT_WORK_TREE.
#
# The run itself is the stored harness evidence/00287-2026-12-25-land-on-approval-e2e-v3.sh (second
# argument, unchanged): a new repository with a bare `origin`, a stand-in tracker, and stand-in
# seats; nothing reaches GitHub and no model runs. This script only puts a recording `git` first on
# PATH. The recorder appends one line per call (the parent process's name, the working directory,
# the three variables, the arguments) and then runs the real git with the same arguments and
# environment, so it changes nothing git does.
#
# A call is the driver's when its parent process is `bun` (fix.ts spawns git directly). A working
# directory is a lane when it is <work>/lanes/issue-<n>, and the main checkout when it is
# <work>/target-repo. The tally is 00304-2026-12-25-git-record-tally.awk, beside this script. Needs
# bash, git, jq, and bun on PATH.
set -u
[ $# -ge 2 ] || { echo "usage: driver-git-record.sh <checkout> <land-on-approval-e2e-v3.sh> [letters]" >&2; exit 2; }
CHECKOUT=$(cd "$1" && pwd -P)
HARNESS=$2
LETTERS=${3:-AIJ}
REAL_GIT=$(command -v git)
REC=$(mktemp -d)
export GIT_RECORD="$REC/calls.tsv"
: > "$GIT_RECORD"
cat > "$REC/git" <<RECORDER
#!/usr/bin/env bash
args="\$*"
printf '%s\t%s\t%s\t%s\t%s\t%s\n' "\$(ps -o comm= -p \$PPID)" "\$(pwd -P)" "\${GIT_DIR-}" "\${GIT_COMMON_DIR-}" "\${GIT_WORK_TREE-}" "\${args//[\$'\t\n']/ }" >> "\$GIT_RECORD"
exec "$REAL_GIT" "\$@"
RECORDER
chmod +x "$REC/git"

echo "driver-git-record: every git process started during fix.ts --issue 7 --land, scenarios $LETTERS"
echo "checkout commit: $("$REAL_GIT" -C "$CHECKOUT" rev-parse HEAD)"
echo "$("$REAL_GIT" --version); bun $(bun --version)"
echo
echo "##### the runs (summary lines of the harness; its whole output is not repeated here)"
PATH="$REC:$PATH" bash "$HARNESS" "$CHECKOUT" "$LETTERS" > "$REC/harness.txt" 2>&1
echo "harness exit status: $?"
grep -E '^=== |^summary: |^exit status|^fix\.ts exit' "$REC/harness.txt"

echo
echo "##### git calls recorded: $(wc -l < "$GIT_RECORD")"
awk -F'\t' -v main=target-repo -f "$(dirname "$0")/00304-2026-12-25-git-record-tally.awk" "$GIT_RECORD"
echo
echo "the recorder's raw lines and the harness output were left in a temporary directory, not stored"
