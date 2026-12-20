#!/usr/bin/env bash
# Compare the installed copy of the prove-work-on-github skill with the repository's copy at the
# base and at the head. Arguments: <checkout> <installed-skill-dir> <base-sha> <head-sha>.
# Reads only; writes nothing to either side. The installed directory's path is printed as <installed>.
set -u
checkout=$1; installed=$2; base=$3; head=$4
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
  else v='all three differ'; fi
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
echo "lines the sync removed from the repository's copy (base -> head), in full"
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
