#!/usr/bin/env bash
# Structural checks on the changed Markdown at a commit: table shape, cross-references, em dashes.
# Arguments: <checkout> <base-sha> <head-sha>. Reads only.
set -u
checkout=$1; base=$2; head=$3
g() { git -C "$checkout" "$@"; }
fail=0
echo "head $head"
echo
echo "1. every table row has the same number of cells as its header"
for f in $(g diff --name-only "$base" "$head" -- '*.md'); do
  g show "$head:$f" | awk -v f="$f" '
    /^```/ { fence = !fence }
    !fence && /^\|/ { n = gsub(/[^\\]\|/, "&"); if (!intable) { intable = 1; want = n; start = NR; tables++ } else if (n != want) { printf "  MISMATCH %s line %d: %d cells against %d (table at line %d)\n", f, NR, n, want, start; bad++ } rows++; next }
    { intable = 0 }
    END { printf "  %-62s %2d tables, %3d rows, %d mismatched\n", f, tables, rows, bad; exit bad ? 1 : 0 }' || fail=1
done
echo
echo "2. cross-references the change adds resolve at the head"
ref() { # <description> <file> <fixed string that must be present>
  if g show "$head:$2" | grep -qF -- "$3"; then echo "  ok       $1"; else echo "  MISSING  $1"; fail=1; fi
}
R=skills/prove-work-on-github/references
ref 'judgement.md "the bands in physical.md" -> physical.md has a Bands section'            $R/physical.md  '## Bands'
ref 'physical.md "judgement.md, Depth by physical size" -> that heading exists'             $R/judgement.md '### Depth by physical size'
ref 'judgement.md "tie-breaker 4 below" -> a fourth tie-breaker exists'                     $R/judgement.md '4. **'
ref 'judgement.md "catalog.md carries worked examples in both directions" -> first table'   $R/catalog.md   '### Looks decorative, is load-bearing'
ref 'judgement.md "catalog.md carries worked examples in both directions" -> second table'  $R/catalog.md   '### Looks load-bearing, is decorative'
ref 'catalog.md "load-bearing ... (judgement.md)" -> the calibration subsection exists'     $R/judgement.md '### Calibrating the load-bearing test'
ref 'render.md "the URL-form rule in evidence-locker.md" -> the rule exists'                $R/evidence-locker.md 'Use the `github.com/{owner}/{repo}/raw/<sha>/<path>` form'
ref 'evidence-locker.md "the append in Writing to the locker" -> that heading exists'       $R/evidence-locker.md '## Writing to the locker'
ref 'review.md names the row On point'       skills/fix-github-issue/prompts/review.md               'on point'
ref 'review.md names Discriminating (as "able to fail") and Faithful' skills/fix-github-issue/prompts/review.md 'to fail, faithful to the pinned artifact, leaking nothing'
ref 'operating.md names the three new rows'  skills/burn-down-github-issues/references/operating.md  'point, discriminating, faithful, clean'
echo
echo "3. scorecard rows at the head, in order"
g show "$head:$R/judgement.md" | awk '/^## The adequacy scorecard/{s=1} /^Two checks apply/{s=0} s && /^\| [A-Z]/ && !/^\| Check/ { split($0,a,"|"); gsub(/^ +| +$/,"",a[2]); printf "  %s\n", a[2] }'
echo
echo "4. em dashes on lines the change adds: $(g diff "$base" "$head" | grep '^+' | grep -c $'\xe2\x80\x94')"
echo
echo "5. files changed, base to head"
g diff --stat "$base" "$head" | sed 's/^/  /'
echo "   non-Markdown files changed: $(g diff --name-only "$base" "$head" | grep -vc '\.md$')"
exit $fail
