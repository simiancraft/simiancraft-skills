#!/usr/bin/env bash
# passed-edits.sh <checkout> <lane-scenes.ts>
#
# Two single edits of skills/fix-github-issue/lib/lane-git.ts that the mutation pass could not
# separate from the unedited code with a real git: L15 passes every test, and L14 fails only a test
# that substitutes git's answer. (The third such edit, N01 in lane.ts, is in `releaseBranch`, which
# these scenes do not reach, so it is not run here.) For each, this applies the edit in the checkout given, runs the
# stored scenes script (00304-2026-12-25-lane-scenes.ts: 376 lines over real linked worktrees, in
# three worlds, normal and tampered), compares its output with the unedited checkout's, and puts
# the file back. Paths of the temporary worlds are made equal before comparing.
#
# Run it only in a scratch checkout: it edits production files in place.
set -u
[ $# -ge 2 ] || { echo "usage: passed-edits.sh <checkout> <lane-scenes.ts>" >&2; exit 2; }
C=$(cd "$1" && pwd -P); SCENES=$2
T=$(mktemp -d)
norm() { sed -E -e 's/world-[A-Za-z0-9]{6}/world-X/g' -e "s#$C#<checkout>#g"; }
scenes() { (cd "$C" && bun "$SCENES" "$C" 2>&1; echo "exit status: $?") | norm; }
echo "passed-edits: edits the tests cannot or need not tell apart, run through the real-git scenes"
echo "checkout commit: $(git -C "$C" rev-parse HEAD)"
echo "$(git --version); bun $(bun --version)"
echo
scenes > "$T/clean.txt"
echo "the unedited checkout: $(wc -l < "$T/clean.txt") lines; last line: $(tail -1 "$T/clean.txt")"
scenes > "$T/clean2.txt"
echo "the unedited checkout, run again: $(diff "$T/clean.txt" "$T/clean2.txt" | grep -c '^[<>]') lines differ"
echo
edit() { # id, file, description, python expression pair
  local id=$1 file=$2 what=$3
  cp "$C/$file" "$T/original"
  python3 - "$C/$file" "$4" "$5" <<'PY'
import sys
path, find, replace = sys.argv[1], sys.argv[2].encode().decode('unicode_escape'), sys.argv[3].encode().decode('unicode_escape')
text = open(path).read()
assert text.count(find) == 1, f"the text to find occurs {text.count(find)} times"
open(path, 'w').write(text.replace(find, replace))
PY
  local applied=$?
  echo "$id  $file  $what"
  if [ $applied -ne 0 ]; then echo "      NOT APPLIED"; cp "$T/original" "$C/$file"; return; fi
  echo "      lines of the file changed by the edit: $(diff "$T/original" "$C/$file" | grep -c '^[<>]')"
  scenes > "$T/$id.txt"
  cp "$T/original" "$C/$file"
  echo "      scenes: $(wc -l < "$T/$id.txt") lines; last line: $(tail -1 "$T/$id.txt"); lines that differ from the unedited run: $(diff "$T/clean.txt" "$T/$id.txt" | grep -c '^[<>]')"
}
LIB=skills/fix-github-issue/lib
edit L14 $LIB/lane-git.ts 'the main common directory kept as git printed it, not made canonical' \
  'const common = canonicalPath(out);' 'const common = out;'
edit L15 $LIB/lane-git.ts 'the early return for cwd === repoRoot removed (the canonical comparison below remains)' \
  '  if (cwd === repoRoot) return null;\n' ''
echo
echo "a control, to show the comparison can fail: GIT_DIR given the common directory (edit L13 of the mutation pass)"
edit L13 $LIB/lane-git.ts 'GIT_DIR given the common directory instead of the admin directory' \
  'GIT_DIR: binding.gitDir,' 'GIT_DIR: binding.commonDir,'
echo
echo "tree after: $(git -C "$C" status --porcelain | wc -l) changed paths"
