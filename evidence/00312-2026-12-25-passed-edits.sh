#!/usr/bin/env bash
# For each edit the lane tests let through (M3, M4 of mutants.py), runs the reset probe with the
# edit applied and counts the scene lines that differ from the probe's output at the unedited head,
# then counts the edited run's differing lines by kind (outcome, git processes, watched paths, removal).
#   passed-edits.sh <scratch checkout> <reset-probe.sh> <reset-probe.ts.part> <probe output at the head>
set -u
checkout=$(cd "$1" && pwd -P); probe=$2; part=$3; reference=$4
lane=skills/fix-github-issue/lib/lane.ts
test_file=skills/fix-github-issue/lib/work-lanes.test.ts
body() { sed -n '/^scene 8801/,$p' "$1"; }
run() { # name, description, sed expression
  git -C "$checkout" checkout -- "$lane" "$test_file"
  before=$(git -C "$checkout" hash-object "$lane")
  sed -i "$3" "$checkout/$lane"
  after=$(git -C "$checkout" hash-object "$lane")
  out=$(mktemp)
  bash "$probe" "$checkout" "$part" > "$out" 2>&1
  echo "$1: $2"
  echo "  lane.ts changed by the edit: $([ "$before" != "$after" ] && echo yes || echo NO)"
  echo "  probe: $(grep -E '^\[bun test exit' "$out"); scenes printed: $(grep -c '^scene ' "$out")"
  echo "  scene lines that differ from the unedited head: $(diff <(body "$reference") <(body "$out") | grep -c '^[<>]')"
  differing=$(diff <(body "$reference") <(body "$out") | grep '^>')
  for kind in "resetLane returned" "resetLane THREW" "git processes during the call" "-> GONE" "-> present" "removeLane afterwards returned true" "removeLane afterwards returned false" "fixIssue returned" "coder turns started"; do
    echo "    of the edited run's differing lines, those holding '$kind': $(printf '%s\n' "$differing" | grep -c -- "$kind")"
  done
  git -C "$checkout" checkout -- "$lane" "$test_file"
}
echo "# checkout HEAD: $(git -C "$checkout" rev-parse HEAD)"
run control "no edit (the probe against itself)" 's/NOTHING_TO_REPLACE_HERE/x/'
run M1 "the nested check removed (a control that must differ)" 's/(reuseRefusal(ctx, issue, cwd) ?? nestedRefusal(canonicalPath(cwd)))/reuseRefusal(ctx, issue, cwd)/'
run M3 "the nested check given the path as passed, not its canonical form" 's/nestedRefusal(canonicalPath(cwd)))$/nestedRefusal(cwd))/'
run M4 "the two checks in the other order" 's/(reuseRefusal(ctx, issue, cwd) ?? nestedRefusal(canonicalPath(cwd)))/(nestedRefusal(canonicalPath(cwd)) ?? reuseRefusal(ctx, issue, cwd))/'
