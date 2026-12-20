#!/usr/bin/env bash
# For each statement the object-store adapter in references/evidence-locker.md makes about Amazon
# S3, fetch the documentation page named beside it and test that the quoted sentence is on the
# page. The page's markup is stripped and all white space is removed from both sides before the
# comparison, so a quote must match character for character apart from spacing.
# Arguments: <statements.json>. Every request is an anonymous GET of a public documentation page.
set -u
table=$1
cache=$(mktemp -d)
default_site=https://docs.aws.amazon.com/AmazonS3/latest/
echo "read  $(date -u +%Y-%m-%dT%H:%M:%SZ)"
echo
ok=0; missing=0
n=$(jq length "$table")
for i in $(seq 0 $((n-1))); do
  site=$(jq -r ".[$i].site // \"$default_site\"" "$table"); page=$(jq -r ".[$i].page" "$table")
  url=$site$page; key=$(printf '%s' "$url" | sha256sum | cut -c1-16)
  if [ ! -s "$cache/$key.txt" ]; then
    code=$(curl -s -L --max-time 60 -o "$cache/$key.html" -w '%{http_code}' "$url")
    python3 -I - "$cache/$key.html" "$cache/$key.txt" <<'PY'
import sys, re, html
t = open(sys.argv[1], encoding='utf-8', errors='replace').read()
t = re.sub(r'(?s)<(script|style)[^>]*>.*?</\1>', ' ', t)
t = html.unescape(re.sub(r'<[^>]+>', ' ', t))
open(sys.argv[2], 'w', encoding='utf-8').write(re.sub(r'\s+', '', t))
PY
    echo "$code" > "$cache/$key.code"
  fi
  if jq -r ".[$i].quote" "$table" | tr -d ' \n\t' | grep -qFf - "$cache/$key.txt"; then verdict="found"; ok=$((ok+1)); else verdict="MISSING"; missing=$((missing+1)); fi
  printf '[%02d] the reference says: %s\n     %s (HTTP %s): %s\n     "%s"\n' "$((i+1))" "$(jq -r ".[$i].says" "$table")" "$url" "$(cat "$cache/$key.code")" "$verdict" "$(jq -r ".[$i].quote" "$table")"
done
echo
echo "sentences found on the page named: $ok of $n; missing: $missing"
rm -rf "$cache"
exit $missing
