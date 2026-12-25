#!/usr/bin/env bash
# lane-identity-compare.sh <transcript at base> <transcript at reviewed commit> <transcript at head>
#
# Reads three transcripts of lane-identity.sh and prints, per world, scene, and step, the outcome
# at each commit (returned what, or which kind of throw) and the git the driver ran in the
# directory (bound+unbound), then counts the steps whose outcome differs between commits.
# Read only; it runs nothing but awk over the three files.
set -u
[ $# -eq 3 ] || { echo "usage: lane-identity-compare.sh <base.txt> <reviewed.txt> <head.txt>" >&2; exit 2; }
sum() {
  awk '
    index($0, "######## world: lanes inside") == 1 { w = "inside" }
    index($0, "######## world: lanes outside") == 1 { w = "outside" }
    /^==== [A-Z][0-9]?:/ { s = $2 }
    /^  (reuse|cleanup|release):/ { st = $1 }
    /^      (returned|THREW)/ {
      if ($1 == "returned") r = "returned " $2
      else if ($0 ~ /cannot be reused/) r = "refused (cannot be reused)"
      else if ($0 ~ /not an abandoned lane/) r = "refused (not an abandoned lane)"
      else if ($0 ~ /will not run git in/) r = "threw (will not run git in)"
      else if ($0 ~ /fatal:/) r = "threw (an error of git itself)"
      else r = "threw (other)"
    }
    /git the driver ran in the directory/ {
      match($0, /set: [0-9]+/); b = substr($0, RSTART + 5, RLENGTH - 5)
      match($0, /otherwise: [0-9]+/); u = substr($0, RSTART + 11, RLENGTH - 11)
      print w " " s " " st "\t" r "\t" b "+" u
    }
    /^      afterwards:/ {
      d = ($0 ~ /(directory|holder) exists: true/) ? "kept" : "gone"
      print w " " s " afterwards:\t" d "\t-"
    }' "$1"
}
sum "$1" > /tmp/lic-base.$$; sum "$2" > /tmp/lic-rev.$$; sum "$3" > /tmp/lic-head.$$
echo "step | outcome at base | at reviewed | at head | git in the directory, bound+unbound, at base, reviewed, head"
paste /tmp/lic-base.$$ /tmp/lic-rev.$$ /tmp/lic-head.$$ | awk -F'\t' '
  { same = ($2 == $5 && $5 == $8) ? "" : "   <-- differs"
    if (same != "") n++
    if ($1 ~ /afterwards/) printf "%s | %s | %s | %s |%s\n", $1, $2, $5, $8, same
    else printf "%s | %s | %s | %s | %s, %s, %s%s\n", $1, $2, $5, $8, $3, $6, $9, same
    rows++ }
  END { print ""; print "rows: " rows "; rows whose outcome differs between commits: " n + 0 }'
for c in base rev head; do
  awk -F'\t' -v c=$c '$3 != "-" { split($3, p, "+"); b += p[1]; u += p[2] } END { print "git the driver ran in a lane or holder directory at " c ": bound " b ", unbound " u }' /tmp/lic-$c.$$
done
rm -f /tmp/lic-base.$$ /tmp/lic-rev.$$ /tmp/lic-head.$$
