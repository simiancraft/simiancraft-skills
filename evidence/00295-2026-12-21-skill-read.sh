#!/usr/bin/env bash
# The one bash block of SKILL.md ("Read the logs first"), cut from the file at the commit and run
# twice around the Settings app: once with nothing going wrong, once with a crash sent in.
# Usage: skill-read.sh <checkout> <commit> <scratch> <port>
export LANE=$1 HEAD=$2 SCR=$3 PORT=$4
export LIB="$(dirname "$(readlink -f "$0")")/00295-2026-12-21-lib.sh"; . "$LIB"
W=$SCR/work/skillread-$PORT; mkdir -p "$W"; cd "$W" || exit 2
header "SKILL.md, 'Read the logs first': the scoped crash-buffer read"
booted || exit 3
blk $T/SKILL.md "## Read the logs first" 1 > block.sh
grep -q "^# \.\.\. reproduce" block.sh || { echo "no reproduce line"; exit 4; }
launch com.android.settings; sleep 2
say "nothing goes wrong: the reproduce line is 'sleep 3'"
sed 's|^# \.\.\. reproduce.*|sleep 3|' block.sh > quiet.sh; runblk quiet.sh > quiet.out; cat quiet.out
echo "bytes the read printed: $(bash quiet.sh 2>&1 | wc -c)"
say "a crash is sent in: the reproduce line is the activity manager's crash command"
sed 's|^# \.\.\. reproduce.*|"$ADB" shell am crash com.android.settings; sleep 3|' block.sh > crash.sh; runblk crash.sh | cut -c1-200 | head -n 12
