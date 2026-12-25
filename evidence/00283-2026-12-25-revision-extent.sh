#!/usr/bin/env bash
# Probe for issue 279: what does the commit a0cc7f1 change, against the commit that was reviewed?
#
#   bash revision-extent.sh <base> <reviewed commit> <head>      (run inside any clone that has them)
#
# Reads with git only. Prints the files the revision changes, whether each file of the whole change
# (base...head) is the same blob at the reviewed commit and at the head, the revision's hunks, and
# the body of the one test it edits at both commits with the lines that differ marked, so that the
# assertions can be compared by eye and by count.
set -u
base=$1; rev=$2; head=$3
T=skills/fix-github-issue/lib/agent.timeout.test.ts
TITLE='keeps the answer of an agent that exited in time, though something it detached held its output past the cap'
echo "revision-extent: $rev (reviewed) against $head (head); base $base"
echo "RESULT the head's parent is the reviewed commit: $([ "$(git rev-parse "$head^")" = "$(git rev-parse "$rev")" ] && echo yes || echo no)"
echo "RESULT files the revision changes: $(git diff --name-only "$rev" "$head" | wc -l)"
git diff --numstat "$rev" "$head" | sed 's/^/RESULT numstat (added, removed, file): /'
echo
echo "Each file of the whole change (git diff --name-only $base...$head): the same blob at both commits?"
for f in $(git diff --name-only "$base...$head"); do
  a=$(git rev-parse "$rev:$f"); b=$(git rev-parse "$head:$f")
  echo "RESULT $([ "$a" = "$b" ] && echo 'same blob' || echo 'DIFFERS  ') $f  ${a:0:12} ${b:0:12}"
done
echo
echo "The revision's hunks (git diff -U0 $rev $head):"
git diff -U0 "$rev" "$head" | sed -n '/^@@/,$p' | sed 's/^/    /'
echo
body() { git show "$1:$T" | awk -v t="$TITLE" 'index($0, t) { on = 1 } on { print } on && /^    20_000,$/ { exit }'; }
echo "RESULT lines of the test's body at the reviewed commit: $(body "$rev" | wc -l); at the head: $(body "$head" | wc -l)"
for c in "$rev" "$head"; do
  echo "RESULT expect( calls in the test's body at ${c:0:7}: $(body "$c" | grep -c 'expect(')"
done
echo "RESULT the expect( lines and the two lines after each are the same text at both commits: $([ "$(body "$rev" | grep -A2 'expect(' | sha256sum)" = "$(body "$head" | grep -A2 'expect(' | sha256sum)" ] && echo yes || echo no)"
echo
echo "The expect( lines at the head, with their line numbers in the file:"
git show "$head:$T" | grep -n '' | awk -v t="$TITLE" -F: 'index($0, t) { on = 1 } on && /expect\(/ { print "    " $0 } on && /^[0-9]+:    20_000,$/ { exit }'
echo
echo "Where the cap is set and put back at the head:"
git show "$head:$T" | grep -n '' | awk -v t="$TITLE" -F: 'index($0, t) { on = 1 } on && /agentTimeout\.ms|finally/ { print "    " $0 } on && /^[0-9]+:    20_000,$/ { exit }'
echo "The file's own cap, set before all its tests and put back after them:"
git show "$head:$T" | grep -n 'agentTimeout.ms = \(400\|AGENT_TIMEOUT_MS\);' | sed 's/^/    /'
exit 0
