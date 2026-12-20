#!/usr/bin/env bash
# What one revision of android-emulator-harness changed, and what it left alone.
#
# Usage (inside a clone of the repository):
#   bash 00270-2026-12-20-revision-extent.sh <reviewed-commit> <head-commit>
#
# Reads the two commits with git and writes nothing. Needs python3 with PyYAML for part 5.
set -u
OLD="$1"; NEW="$2"
DIR=skills/android-emulator-harness
PRE="$DIR/references/prerequisites.md"
FAILED=0
say()   { printf '\n== %s\n' "$*"; }
check() { # check <label> <command...>: PASS when the command succeeds
  local label="$1"; shift
  if "$@" >/dev/null 2>&1; then printf '  PASS  %s\n' "$label"; else printf '  FAIL  %s\n' "$label"; FAILED=$((FAILED + 1)); fi
}
block1() { # the first fenced bash block of prerequisites.md at a commit
  git show "$1:$PRE" | awk '/^```bash$/ { n++; inside = 1; next } /^```$/ { inside = 0 } inside && n == 1 { print }'
}
code_only() { grep -v -E '^[[:space:]]*#'; }   # drop whole-line comments

printf 'reviewed %s\nhead     %s\n' "$(git rev-parse "$OLD")" "$(git rev-parse "$NEW")"

say "1. where the head sits"
printf '  parents of the head: %s\n' "$(git rev-list --parents -n1 "$NEW" | cut -d' ' -f2-)"
check "the head's only parent is the reviewed commit" test "$(git rev-list --parents -n1 "$NEW" | cut -d' ' -f2-)" = "$(git rev-parse "$OLD")"
git log -1 --format='  subject: %s' "$NEW"

say "2. files the revision touches (git diff --numstat reviewed head)"
git diff --numstat "$OLD" "$NEW" | sed 's/^/  /'
check "exactly one file differs, and it is prerequisites.md" test "$(git diff --name-only "$OLD" "$NEW")" = "$PRE"

say "3. the revision itself (git diff -U0 reviewed head)"
git diff -U0 "$OLD" "$NEW" | sed -n '5,$p' | sed 's/^/  /'

say "4. blobs the revision left alone (git rev-parse <commit>:<path>)"
for p in "$DIR/SKILL.md" "$DIR/references/lifecycle.md" skills/android-emulator-mask-testing/SKILL.md agents/android-emulator-tester.md; do
  a="$(git rev-parse "$OLD:$p")"; b="$(git rev-parse "$NEW:$p")"
  printf '  %s  %s  %s\n' "$a" "$b" "$p"
  check "same blob at both commits: $p" test "$a" = "$b"
done

say "5. the sources: block of prerequisites.md, parsed as YAML at each commit"
for c in "$OLD" "$NEW"; do
  printf -- '-- at %s\n' "$(git rev-parse --short=12 "$c")"
  git show "$c:$PRE" | python3 -I -c '
import sys, yaml
text = sys.stdin.read()
front = text.split("\n---\n", 1)[0].split("---\n", 1)[1]
data = yaml.safe_load(front)
print("  keys:", ", ".join(data))
print("  sources:", len(data["sources"]))
for n, s in enumerate(data["sources"], 1):
    kind = "page   " if s.startswith("https://") else "command"
    print(f"  {n:2}  {kind}  {s}")
' || FAILED=$((FAILED + 1))
done

say "6. hosts of every URL in a sources: block of the three files, at each commit"
for c in "$OLD" "$NEW"; do
  printf -- '-- at %s\n' "$(git rev-parse --short=12 "$c")"
  for p in "$DIR/SKILL.md" "$PRE" "$DIR/references/lifecycle.md"; do
    git show "$c:$p" | awk '/^sources:/{s=1;next} /^---$/{s=0} s'
  done | grep -o 'https://[^/ )"]*' | sort | uniq -c | sed 's/^ */  /'
done

say "7. reactnative.dev in the skill's folder (git grep -n -i reactnative.dev <commit> -- $DIR)"
for c in "$OLD" "$NEW"; do
  printf -- '-- at %s: %s matching line(s)\n' "$(git rev-parse --short=12 "$c")" "$(git grep -n -i 'reactnative\.dev' "$c" -- "$DIR" | wc -l)"
  git grep -n -i 'reactnative\.dev' "$c" -- "$DIR" | cut -d: -f2- | sed 's/^/  /'
done
check "no line under $DIR names reactnative.dev at the head" test "$(git grep -n -i 'reactnative\.dev' "$NEW" -- "$DIR" | wc -l)" = 0

say "8. the first bash block of prerequisites.md (Resolve the binaries)"
printf '  lines at reviewed: %s, at head: %s\n' "$(block1 "$OLD" | wc -l)" "$(block1 "$NEW" | wc -l)"
printf '  SHA-256 of the block with whole-line comments removed:\n'
a="$(block1 "$OLD" | code_only | sha256sum | cut -d' ' -f1)"; b="$(block1 "$NEW" | code_only | sha256sum | cut -d' ' -f1)"
printf '    reviewed  %s\n    head      %s\n' "$a" "$b"
check "every line of the block that is not a comment is the same at both commits" test "$a" = "$b"
printf '  the lines of the block that differ (diff reviewed head):\n'
diff <(block1 "$OLD") <(block1 "$NEW") | sed 's/^/    /'
printf '  the line that sets the fallback, at the head:\n'
block1 "$NEW" | grep -n 'export ANDROID_HOME=' | sed 's/^/    /'

say "9. phrases of the variable block comment: lines of prerequisites.md that carry each, at each commit"
for w in 'Common locations' 'the Linux host this' "Android's variables documentation" 'Android Studio default'; do
  printf '  %-36s reviewed: %s   head: %s\n' "'$w'" "$(git show "$OLD:$PRE" | grep -c -F -- "$w")" "$(git show "$NEW:$PRE" | grep -c -F -- "$w")"
done

printf '\nfailed checks: %s\n' "$FAILED"
exit "$FAILED"
