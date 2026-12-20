#!/usr/bin/env bash
# For every pull request a changed document cites as a field source, read the cited text from
# GitHub and test that the quoted sentence is in it, verbatim. A row's "source" says where to
# look: the pull request's reviews (the default), the pull request's description ("pr-body"), or
# an issue's description ("issue").
# Arguments: <owner/repo> <citations.json> <checkout> <base-sha> <head-sha>. Reads only.
set -u
repo=$1; table=$2; checkout=$3; base=$4; head=$5
cache=$(mktemp -d)
echo "repository  $repo"
echo "documents   skills/prove-work-on-github/references/{catalog,judgement}.md at $head"
echo "read        $(date -u +%Y-%m-%dT%H:%M:%SZ)"
echo
ok=0; missing=0
n=$(jq length "$table")
for i in $(seq 0 $((n-1))); do
  doc=$(jq -r ".[$i].doc" "$table"); entry=$(jq -r ".[$i].entry" "$table"); pr=$(jq -r ".[$i].pr" "$table")
  src=$(jq -r ".[$i].source // \"reviews\"" "$table")
  if [ "$src" = issue ]; then
    [ -s "$cache/i$pr.json" ] || gh issue view "$pr" -R "$repo" --json state,body > "$cache/i$pr.json" 2>/dev/null
    at=$(jq -r --argjson i "$i" --slurpfile t "$table" 'if (.body | contains($t[0][$i].quote)) then "the description of the issue" else "" end' "$cache/i$pr.json")
    state=$(jq -r .state "$cache/i$pr.json"); what="issue #$pr"
  else
    [ -s "$cache/$pr.json" ] || gh pr view "$pr" -R "$repo" --json state,body,reviews > "$cache/$pr.json" 2>/dev/null
    if [ "$src" = pr-body ]; then
      at=$(jq -r --argjson i "$i" --slurpfile t "$table" 'if (.body | contains($t[0][$i].quote)) then "the description of the pull request" else "" end' "$cache/$pr.json")
    else
      at=$(jq -r --argjson i "$i" --slurpfile t "$table" '[.reviews[] | select(.body | contains($t[0][$i].quote)) | .submittedAt] | first // "" | if . == "" then "" else "the review of " + . end' "$cache/$pr.json")
    fi
    state=$(jq -r .state "$cache/$pr.json"); what="#$pr"
  fi
  if [ -n "$at" ]; then verdict="found in $at"; ok=$((ok+1)); else verdict="MISSING"; missing=$((missing+1)); fi
  printf '[%02d] %s | %s\n     %s (%s): %s\n     "%s"\n' "$((i+1))" "$doc" "$entry" "$what" "$state" "$verdict" "$(jq -r ".[$i].quote" "$table")"
done
echo
echo "quotes found verbatim: $ok of $n; missing: $missing"
echo
echo "coverage: every pull request number on a line the change adds, against the table above"
for doc in catalog.md judgement.md; do
  cited=$(git -C "$checkout" diff "$base" "$head" -- "skills/prove-work-on-github/references/$doc" | grep '^+' | grep -v '^+++' | grep -o '#[0-9]\+' | tr -d '#' | sort -un | tr '\n' ' ')
  backed=$(jq -r --arg d "$doc" '[.[] | select(.doc==$d and (.source // "reviews") != "issue") | .pr] | unique | map(tostring) | join(" ")' "$table")
  echo "  $doc cites:      $cited"
  echo "  $doc table has:  $backed"
  for p in $cited; do case " $backed " in *" $p "*) ;; *) echo "  NOT IN TABLE: #$p ($doc)";; esac; done
done
rm -rf "$cache"
exit $missing
