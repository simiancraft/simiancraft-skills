#!/usr/bin/env bash
# Spot checks of statements in the synced references/evidence-locker.md that can be tested by reading.
# Arguments: <public owner/repo> <commit sha> <path> <private owner/repo> <commit sha> <path>.
# Every request is a GET. The private repository's name, commit, and path are printed as placeholders,
# and the credential is never printed.
set -u
pub=$1; psha=$2; ppath=$3; priv=$4; vsha=$5; vpath=$6
code() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
echo "A. public repository ($pub), one stored artifact at commit $psha"
echo "   path: $ppath"
form_raw="https://github.com/$pub/raw/$psha/$ppath"
bare_raw="https://raw.githubusercontent.com/$pub/$psha/$ppath"
echo "   github.com/.../raw/<sha>/<path>, no credentials, no redirect followed: HTTP $(code "$form_raw"); Location host: $(curl -sI "$form_raw" | tr -d '\r' | awk 'tolower($1)=="location:"{split($2,a,"/"); print a[3]}')"
h1=$(curl -sL "$form_raw" | sha256sum | cut -d' ' -f1)
h2=$(curl -s "$bare_raw" | sha256sum | cut -d' ' -f1)
h3=$(gh api "repos/$pub/contents/$ppath?ref=$psha" -H 'Accept: application/vnd.github.raw' | sha256sum | cut -d' ' -f1)
echo "   sha256 via the /raw/ form, redirect followed:        $h1"
echo "   sha256 via bare raw.githubusercontent.com:           $h2"
echo "   sha256 via the contents API (raw media type, ?ref=): $h3"
[ "$h1" = "$h2" ] && [ "$h2" = "$h3" ] && echo "   all three agree" || echo "   DISAGREE"
echo
echo "B. a private repository this credential can read (<private-owner>/<private-repo>), one file at a full commit SHA"
vis=$(gh api "repos/$priv" -q .visibility)
echo "   visibility reported by the API: $vis"
vbare="https://raw.githubusercontent.com/$priv/$vsha/$vpath"
vform="https://github.com/$priv/raw/$vsha/$vpath"
echo "   bare raw.githubusercontent.com, no credentials:               HTTP $(code "$vbare")"
echo "   bare raw.githubusercontent.com, Authorization: token header:  HTTP $(code -H "Authorization: token $(gh auth token)" "$vbare")"
echo "   github.com/.../raw/ form, no credentials and no session:      HTTP $(code "$vform")"
v1=$(curl -s -H "Authorization: token $(gh auth token)" "$vbare" | sha256sum | cut -d' ' -f1)
v2=$(gh api "repos/$priv/contents/$vpath?ref=$vsha" -H 'Accept: application/vnd.github.raw' | sha256sum | cut -d' ' -f1)
[ "$v1" = "$v2" ] && echo "   token-header bytes and contents-API bytes: same sha256" || echo "   token-header bytes and contents-API bytes: DIFFERENT"
echo
echo "C. a base64 body from a file of about 100 KB as one command argument"
for kb in 90 100 110; do
  f=$(mktemp); head -c $((kb*1000)) /dev/urandom > "$f"
  out=$(/bin/true "$(base64 -w0 < "$f")" 2>&1); rc=$?
  echo "   $kb kB file -> $(base64 -w0 < "$f" | wc -c) base64 bytes: exit $rc ${out##*: }"
  rm -f "$f"
done
echo "   getconf ARG_MAX: $(getconf ARG_MAX); the Linux limit for one argument is 131072 bytes"
