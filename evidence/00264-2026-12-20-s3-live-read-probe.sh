#!/usr/bin/env bash
# Read-only probe of the versioned-read behaviour the object-store adapter in
# references/evidence-locker.md relies on, against a public, versioned Amazon S3 bucket that
# answers anonymous requests. Every request is an anonymous GET or HEAD; nothing is written, and
# no credentials are sent (the CLI call passes --no-sign-request).
# Arguments: <bucket> <region> <key with several versions> <key whose current version is a delete marker>
#            <second bucket host/key that serves its current version anonymously>
set -u
bucket=$1; region=$2; key=$3; gone=$4; other=$5
host=https://$bucket.s3.$region.amazonaws.com
code() { curl -s -o /dev/null -w '%{http_code}' --max-time 60 "$@"; }
sha() { curl -s --max-time 60 "$1" | sha256sum | cut -c1-16; }
echo "read    $(date -u +%Y-%m-%dT%H:%M:%SZ)"
echo "bucket  $bucket ($region), anonymous"
echo
echo "A. one key, many versions: $key"
list=$(curl -s --max-time 60 "$host/?versions&prefix=$key&max-keys=100")
rows=$(printf '%s' "$list" | python3 -I -c '
import sys, re
x = sys.stdin.read(); key = sys.argv[1]
for m in re.finditer(r"<Version><Key>([^<]*)</Key><VersionId>([^<]*)</VersionId><IsLatest>([^<]*)</IsLatest><LastModified>([^<]*)</LastModified><ETag>&quot;([0-9a-f]*)&quot;</ETag>", x):
    if m.group(1) == key: print(m.group(2), m.group(3), m.group(4), m.group(5))
' "$key")
echo "   versions listed for the key: $(printf '%s\n' "$rows" | wc -l); distinct ETags among them: $(printf '%s\n' "$rows" | awk '{print $4}' | sort -u | wc -l)"
cur=$(printf '%s\n' "$rows" | awk '$2=="true"{print $1}'); curtag=$(printf '%s\n' "$rows" | awk '$2=="true"{print $4}')
old=$(printf '%s\n' "$rows" | awk -v t="$curtag" '$4!=t{print $1; exit}')
printf '%s\n' "$rows" | awk -v c="$cur" -v o="$old" '$1==c{print "   current   " $1 "  written " $3 "  ETag " $4} $1==o{print "   earlier   " $1 "  written " $3 "  ETag " $4}'
echo "   GET $host/$key"
echo "     HTTP $(code "$host/$key"); x-amz-version-id: $(curl -sI --max-time 60 "$host/$key" | tr -d '\r' | awk 'tolower($1)=="x-amz-version-id:"{print $2}'); sha256 $(sha "$host/$key")"
echo "   GET $host/$key?versionId=$cur"
echo "     HTTP $(code "$host/$key?versionId=$cur"); sha256 $(sha "$host/$key?versionId=$cur")"
echo "   GET $host/$key?versionId=$old   (twice)"
echo "     HTTP $(code "$host/$key?versionId=$old"); sha256 $(sha "$host/$key?versionId=$old")"
echo "     HTTP $(code "$host/$key?versionId=$old"); sha256 $(sha "$host/$key?versionId=$old")"
echo "   the bare key serves the current version's bytes; the earlier version's URL serves other bytes, the same on both reads"
echo
echo "B. a key whose current version is a delete marker: $gone"
glist=$(curl -s --max-time 60 "$host/?versions&prefix=$gone&max-keys=20")
marker=$(printf '%s' "$glist" | grep -o "<DeleteMarker><Key>$gone</Key><VersionId>[^<]*</VersionId><IsLatest>true" | sed 's/.*<VersionId>//; s/<.*//')
data=$(printf '%s' "$glist" | grep -o "<Version><Key>$gone</Key><VersionId>[^<]*" | head -1 | sed 's/.*<VersionId>//')
echo "   delete marker (current): $marker"
echo "   a data version under it:  $data"
echo "   HEAD $host/$gone"
echo "     HTTP $(code -I "$host/$gone"); x-amz-delete-marker: $(curl -sI --max-time 60 "$host/$gone" | tr -d '\r' | awk 'tolower($1)=="x-amz-delete-marker:"{print $2}')"
echo "   HEAD $host/$gone?versionId=$data"
echo "     HTTP $(code -I "$host/$gone?versionId=$data"); content-length: $(curl -sI --max-time 60 "$host/$gone?versionId=$data" | tr -d '\r' | awk 'tolower($1)=="content-length:"{print $2}')"
echo "   HEAD $host/$gone?versionId=$marker"
echo "     HTTP $(code -I "$host/$gone?versionId=$marker")"
echo
echo "C. the command form the reference gives, unsigned"
out=$(mktemp)
echo "   aws s3api get-object --no-sign-request --region $region --bucket $bucket --key \"$key\" --version-id $old <outfile>"
aws s3api get-object --no-sign-request --region "$region" --bucket "$bucket" --key "$key" --version-id "$old" "$out" --query '{VersionId: VersionId, ContentLength: ContentLength, ETag: ETag}' --output json 2>&1 | tr -d '\n' | sed 's/^/     /'; rc=${PIPESTATUS[0]}
echo; echo "     exit $rc; sha256 of the file written $(sha256sum < "$out" | cut -c1-16)"
rm -f "$out"
echo
echo "D. another public object: its bare key answers anonymously; its version does not"
ovid=$(curl -sI --max-time 60 "https://$other" | tr -d '\r' | awk 'tolower($1)=="x-amz-version-id:"{print $2}')
echo "   GET https://$other"
echo "     HTTP $(code "https://$other"); x-amz-version-id: $ovid"
echo "   GET https://$other?versionId=$ovid"
echo "     HTTP $(code "https://$other?versionId=$ovid")"
echo "   (the bucket's policy cannot be read from here; the pair of answers is what a grant of s3:GetObject without s3:GetObjectVersion would give)"
