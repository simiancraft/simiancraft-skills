#!/bin/bash
# Calls the checkout's own readSkillCommit from inside a real git hook and a real
# `git rebase --exec` of a second repository, and prints what it answers for a directory outside
# git and for a tracked directory of a first repository.
#
#   bash 00123-2026-12-25-hook-probe.sh            (from the root of a checkout that has the helper)
#
# Nothing is exported here: the git variables the helper's process sees are the ones git itself
# hands a hook or an exec command. Fixtures are built under the system temporary directory.
# Local paths and the fixture commits print by name.
set -u
checkout=$(pwd -P)
G="/usr/bin/git -c user.name=p -c user.email=p@p -c commit.gpgsign=false"
scratch=$(mktemp -d /tmp/hook-probe-XXXXXX)
repo=$scratch/repo; other=$scratch/other; outside=$scratch/outside
$G init -q -b main "$repo"; mkdir -p "$repo/skills/example" "$outside"
echo tracked > "$repo/skills/example/SKILL.md"; $G -C "$repo" add .; $G -C "$repo" commit -q -m repo
repoHead=$($G -C "$repo" rev-parse HEAD)
$G init -q -b main "$other"; echo 'another repository' > "$other/SKILL.md"
$G -C "$other" add .; $G -C "$other" commit -q -m one
echo more >> "$other/SKILL.md"; $G -C "$other" commit -q -am two
cat > "$scratch/ask.sh" <<EOF
#!/bin/bash
echo "  git variables in this process: \$(env | grep -o '^GIT_[A-Z_]*' | sort | tr '\n' ' ')"
echo "  working directory: \$(pwd -P)"
bun --eval 'const { readSkillCommit } = await import(process.argv[1]); for (const [label, directory] of [["outside git", process.argv[2]], ["tracked    ", process.argv[3]]]) console.log("  " + label + ": " + JSON.stringify(readSkillCommit(directory)));' "$checkout/skills/fix-github-issue/lib/skill-commit.ts" "$outside" "$repo/skills/example"
EOF
chmod +x "$scratch/ask.sh"
mask() { sed -e "s#$repoHead#<repo HEAD>#g" -e "s#$other#<other>#g" -e "s#$repo#<repo>#g" -e "s#$scratch#<scratch>#g" -e "s#$checkout#<checkout>#g" -e 's/[0-9a-f]\{40\}/<a commit of other>/g'; }
echo "checkout HEAD $(/usr/bin/git rev-parse HEAD)"
{
  echo 'outside git is <scratch>/outside; tracked is <repo>/skills/example, whose own record is {"root":"<repo>","commit":"<repo HEAD>"}; <other> is a second repository with two commits'
  echo "== asked from a plain shell"
  (cd "$scratch" && ./ask.sh)
  echo "== asked from the pre-commit hook of <other>, during git commit"
  printf '#!/bin/bash\nexec "%s/ask.sh"\n' "$scratch" > "$other/.git/hooks/pre-commit"; chmod +x "$other/.git/hooks/pre-commit"
  echo again >> "$other/SKILL.md"; $G -C "$other" commit -q -am three 2>&1
  rm -f "$other/.git/hooks/pre-commit"
  echo "== asked from the post-checkout hook of <other>, during git checkout"
  printf '#!/bin/bash\nexec "%s/ask.sh"\n' "$scratch" > "$other/.git/hooks/post-checkout"; chmod +x "$other/.git/hooks/post-checkout"
  $G -C "$other" checkout -q -b side 2>&1
  rm -f "$other/.git/hooks/post-checkout"
  echo "== asked from git rebase --exec in <other>"
  $G -C "$other" rebase -q --exec "$scratch/ask.sh" HEAD~1 2>&1 | grep -v '^Executing: '
  echo "== asked from the pre-commit hook of a linked worktree of <other>"
  $G -C "$other" worktree add -q --detach "$scratch/other-worktree" HEAD 2>&1
  printf '#!/bin/bash\nexec "%s/ask.sh"\n' "$scratch" > "$other/.git/hooks/pre-commit"; chmod +x "$other/.git/hooks/pre-commit"
  echo linked >> "$scratch/other-worktree/SKILL.md"; $G -C "$scratch/other-worktree" commit -q -am four 2>&1
  echo "scratch left at $scratch (a temporary directory)"
} | mask
