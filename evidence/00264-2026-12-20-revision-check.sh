#!/usr/bin/env bash
# Checks on the revision of references/evidence-locker.md, catalog.md, and judgement.md between two
# commits of one branch. Arguments: <checkout> <earlier-sha> <head-sha> <earlier-base> <head-base>.
# Reads only.
set -u
checkout=$1; before=$2; head=$3; base0=$4; base1=$5
g() { git -C "$checkout" "$@"; }
R=skills/prove-work-on-github/references
fail=0
echo "earlier $before"
echo "head    $head"
echo
echo "1. the catch-up merge left the change's own hunks alone"
p0=$(g diff "$base0" "$head^1" -- skills | git patch-id --stable | cut -d' ' -f1)
p1=$(g diff "$base1" "$head" -- skills | git patch-id --stable | cut -d' ' -f1)
echo "   parents of head:                         $(g rev-list --parents -n 1 "$head" | cut -d' ' -f2-)"
echo "   patch-id of $base0..$(g rev-parse --short "$head^1") (before the merge): $p0"
echo "   patch-id of $base1..$(g rev-parse --short "$head") (at the head):        $p1"
[ "$p0" = "$p1" ] && echo "   same patch" || { echo "   DIFFERENT"; fail=1; }
echo "   files the merge brought in from the base (first parent to head):"
g diff --name-only "$head^1" "$head" | sed 's/^/     /'
echo "   files the change touches (base to head):"
g diff --name-only "$base1" "$head" | sed 's/^/     /'
echo
echo "2. files the revision touches ($before to the head's first parent)"
g diff --stat "$before" "$head^1" | sed 's/^/   /'
echo
count() { g show "$1:$2" | tr '\n' ' ' | tr -s ' ' | grep -oF -- "$3" | wc -l; }
gone() { # <file> <phrase>
  b=$(count "$before" "$R/$1" "$2"); h=$(count "$head" "$R/$1" "$2")
  printf '   %-20s earlier %s, head %s   "%s"\n' "$1" "$b" "$h" "$2"
  [ "$h" = 0 ] && [ "$b" != 0 ] || { echo "   UNEXPECTED"; fail=1; }
}
here() { # <file> <phrase>
  b=$(count "$before" "$R/$1" "$2"); h=$(count "$head" "$R/$1" "$2")
  printf '   %-20s earlier %s, head %s   "%s"\n' "$1" "$b" "$h" "$2"
  [ "$h" != 0 ] && [ "$b" = 0 ] || { echo "   UNEXPECTED"; fail=1; }
}
echo "3. wording the review asked to remove (occurrences, line breaks folded to spaces)"
gone evidence-locker.md 'so the URL is immutable by construction'
gone evidence-locker.md 'a key cannot be repointed'
gone evidence-locker.md 'legal hold on the `evidence/` prefix'
gone evidence-locker.md 'a long-lived signed URL'
gone evidence-locker.md 'Each write is four calls'
gone catalog.md 'nobody read it before attaching it'
gone catalog.md '| "The focused tests pass." |'
gone catalog.md '"It works in a live run against the real service."'
gone catalog.md '| Field: #252, #257 |'
gone judgement.md 'A live end-to-end run can look like the only real proof and still be decorative'
echo
echo "4. wording the revision adds"
here evidence-locker.md 'six calls in all, of which four write'
here evidence-locker.md '# Two reads: the branch tip, and the tree it carries.'
here evidence-locker.md '# Three writes, after the blob above: tree, commit, then the ref.'
here evidence-locker.md '?versionId=<version-id>'
here evidence-locker.md 'Object Lock protects only the version it is placed on.'
here evidence-locker.md 'A read that names a version needs `s3:GetObjectVersion`, not `s3:GetObject`.'
here evidence-locker.md 'A presigned URL is never the reference.'
here evidence-locker.md 'storage behaviour stated below is taken from the Amazon S3 documentation'
here catalog.md 'that those tests would fail if the guard they cover were removed'
here catalog.md 'A13 is unproven, which is not the same as false'
here catalog.md '"It was also exercised in a live run against the real service."'
here catalog.md 'Constructed, from blind spots reported on #252 and #257.'
here catalog.md 'A live run that was made and failed is a result'
here judgement.md 'A live run that was made and failed is different: it is a result'
echo
echo "5. the Source cell of each row in the two load-bearing tables of catalog.md at the head"
g show "$head:$R/catalog.md" | awk -F'|' '
  /^### Looks decorative, is load-bearing/ { t = "decorative-looking" } /^### Looks load-bearing, is decorative/ { t = "load-bearing-looking" }
  t && /^\| / && $2 !~ /The claim/ { s = $(NF-1); gsub(/^ +| +$/, "", s); kind = (s ~ /^Field/) ? "field" : (s ~ /^Constructed/) ? "constructed" : "OTHER"; n[kind]++; printf "   %-21s %-12s %s\n", t, kind, substr(s, 1, 60) }
  END { printf "   field: %d; constructed: %d; other: %d\n", n["field"], n["constructed"], n["OTHER"] }'
echo
echo "6. gh api calls in the \"Writing to the locker\" snippets at the head, in order"
echo "   (a call that sends a body with -f, -F, or --input writes; a call with none of them reads)"
g show "$head:$R/evidence-locker.md" | awk '
  /^## Writing to the locker/ { on = 1 } /^## / && !/Writing to the locker/ { on = 0 }
  on && /^\*\*First artifact/ { part = "first write" } on && /^\*\*Every later artifact/ { part = "append" }
  on && /^```bash/ { fence = 1; next } on && /^```/ { fence = 0; next }
  on && fence && /gh api/ {
    kind = ($0 ~ / -f | -F | --input /) ? "write" : "read"
    where = part ? part : "shared (blob)"
    match($0, /"\$repo[^"]*"/); ep = substr($0, RSTART, RLENGTH)
    m = ($0 ~ /-X PATCH/) ? "PATCH" : (kind == "write" ? "POST" : "GET")
    printf "   %-14s %-5s %-5s %s\n", where, kind, m, ep; c[where, kind]++ }
  END {
    printf "   first write: shared blob %d + %d write(s), %d read(s) of its own = %d calls, %d of them writes\n", c["shared (blob)", "write"], c["first write", "write"], c["first write", "read"], c["shared (blob)", "write"] + c["first write", "write"] + c["first write", "read"], c["shared (blob)", "write"] + c["first write", "write"]
    printf "   append:      shared blob %d + %d write(s), %d read(s) of its own = %d calls, %d of them writes\n", c["shared (blob)", "write"], c["append", "write"], c["append", "read"], c["shared (blob)", "write"] + c["append", "write"] + c["append", "read"], c["shared (blob)", "write"] + c["append", "write"] }'
echo
echo "7. the four documentation links in the adapter's banner answer"
g show "$head:$R/evidence-locker.md" | grep -o 'https://docs\.aws\.amazon\.com[^)]*' | sort -u | while read -r u; do
  echo "   HTTP $(curl -s -L -o /dev/null -w '%{http_code}' --max-time 30 "$u")  $u"
done
echo
echo "8. em dashes on lines the revision adds: $(g diff "$before" "$head^1" | grep '^+' | grep -c $'\xe2\x80\x94')"
exit $fail
