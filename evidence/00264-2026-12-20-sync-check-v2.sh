#!/usr/bin/env bash
# Compare the installed copy of the prove-work-on-github skill with the repository's copy at the
# base and at the head, and with an earlier commit of the branch that brought two files in from it.
# Arguments: <checkout> <installed-skill-dir> <base-sha> <head-sha> <sync-sha>.
# Reads only; writes nothing to either side. The installed directory's path is printed as <installed>.
set -u
checkout=$1; installed=$2; base=$3; head=$4; sync=$5
rel=skills/prove-work-on-github
echo "base  $base"
echo "head  $head"
echo
printf '%-36s %-14s %-14s %-14s %s\n' file installed base head verdict
for f in SKILL.md $(cd "$installed/references" && ls | sed 's#^#references/#'); do
  i=$(sha256sum < "$installed/$f" | cut -c1-12)
  b=$(git -C "$checkout" show "$base:$rel/$f" 2>/dev/null | sha256sum | cut -c1-12)
  h=$(git -C "$checkout" show "$head:$rel/$f" 2>/dev/null | sha256sum | cut -c1-12)
  if [ "$i" = "$b" ] && [ "$b" = "$h" ]; then v='same on all three'
  elif [ "$i" = "$h" ] && [ "$i" != "$b" ]; then v='head now equals installed (base differed)'
  elif [ "$i" = "$b" ] && [ "$b" != "$h" ]; then v='head changed; installed equals base'
  elif [ "$b" = "$h" ]; then v='installed differs from repo; repo unchanged'
  else v='all three differ (see the last section)'; fi
  printf '%-36s %-14s %-14s %-14s %s\n' "$f" "$i" "$b" "$h" "$v"
done
echo
echo "files in the repository's skill directory at head with no installed counterpart:"
git -C "$checkout" ls-tree -r --name-only "$head" -- "$rel" | sed "s#^$rel/##" | while read -r f; do [ -e "$installed/$f" ] || echo "  $f"; done
echo "(end of list)"
echo
echo "full SHA-256 of the two synced files"
for f in references/evidence-locker.md references/render.md; do
  echo "  installed  $(sha256sum < "$installed/$f" | cut -d' ' -f1)  $f"
  echo "  base       $(git -C "$checkout" show "$base:$rel/$f" | sha256sum | cut -d' ' -f1)  $f"
  echo "  head       $(git -C "$checkout" show "$head:$rel/$f" | sha256sum | cut -d' ' -f1)  $f"
  echo "  head blob  $(git -C "$checkout" rev-parse "$head:$rel/$f")  mode $(git -C "$checkout" ls-tree "$head" -- "$rel/$f" | cut -d' ' -f1) (base mode $(git -C "$checkout" ls-tree "$base" -- "$rel/$f" | cut -d' ' -f1))"
done
echo
echo "lines the change removes from the repository's copy of the two synced files (base -> head), in full"
for f in references/evidence-locker.md references/render.md; do
  echo "--- $f: $(git -C "$checkout" diff --numstat "$base" "$head" -- "$rel/$f" | awk '{print "+"$1" -"$2}')"
  git -C "$checkout" diff "$base" "$head" -- "$rel/$f" | grep '^-' | grep -v '^---'
done
echo
echo "the two files the installed copy holds in an older form: lines present in the installed copy and absent from the base"
for f in references/judgement.md references/freshness-and-reproof.md; do
  n=$(diff <(git -C "$checkout" show "$base:$rel/$f") "$installed/$f" | grep -c '^>')
  echo "--- $f: $n line(s) only in the installed copy"
  diff <(git -C "$checkout" show "$base:$rel/$f") "$installed/$f" | grep '^>' || true
done
echo
echo "the two synced files at the commit that brought them in ($sync), against the installed copy and the head"
for f in references/evidence-locker.md references/render.md; do
  i=$(sha256sum < "$installed/$f" | cut -d' ' -f1)
  s=$(git -C "$checkout" show "$sync:$rel/$f" | sha256sum | cut -d' ' -f1)
  h=$(git -C "$checkout" show "$head:$rel/$f" | sha256sum | cut -d' ' -f1)
  echo "--- $f"
  echo "  installed       $i"
  echo "  at the sync     $s  $([ "$i" = "$s" ] && echo 'equals installed' || echo 'DIFFERS from installed')"
  echo "  at the head     $h  $([ "$i" = "$h" ] && echo 'equals installed' || echo 'differs from installed')"
  if [ "$i" != "$h" ]; then
    a=$(diff <(cat "$installed/$f") <(git -C "$checkout" show "$head:$rel/$f") | grep '^[<>]' | sha256sum | cut -c1-16)
    b=$(diff <(git -C "$checkout" show "$sync:$rel/$f") <(git -C "$checkout" show "$head:$rel/$f") | grep '^[<>]' | sha256sum | cut -c1-16)
    echo "  installed -> head: -$(diff <(cat "$installed/$f") <(git -C "$checkout" show "$head:$rel/$f") | grep -c '^<') +$(diff <(cat "$installed/$f") <(git -C "$checkout" show "$head:$rel/$f") | grep -c '^>') lines (digest of the differing lines $a)"
    echo "  sync -> head:      $(git -C "$checkout" diff --numstat "$sync" "$head" -- "$rel/$f" | awk '{print "-"$2" +"$1}') lines (digest of the differing lines $b)"
    [ "$a" = "$b" ] && echo "  the head differs from the installed copy by exactly the lines the branch changed after the sync" || echo "  THE TWO DIFFS DISAGREE"
    echo "  commits that touched the file after the sync:"
    git -C "$checkout" log --format='    %H %s' "$sync..$head" -- "$rel/$f"
  fi
done
