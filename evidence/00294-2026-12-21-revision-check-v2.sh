#!/usr/bin/env bash
# The extent of the revision from the reviewed commit to the head, for pull request 294.
#   00294-2026-12-21-revision-check-v2.sh <checkout> <reviewed commit> <head commit>
# Reads both commits with git only; never the working tree. A phrase check shows presence, not meaning.
set -u
CHECKOUT="${1:?checkout}"; REV="${2:?reviewed}"; HEAD_="${3:?head}"
cd "$CHECKOUT" || exit 2
echo "# revision check, version 2; reviewed $REV  head $HEAD_"
echo "# $(date -u +%Y-%m-%dT%H:%M:%SZ)  $(git --version)  $(python3 -I --version 2>&1)"
exec python3 -I - "$REV" "$HEAD_" <<'PY'
import sys, re, subprocess, hashlib, difflib
REV, HEAD = sys.argv[1], sys.argv[2]
N = 'skills/android-emulator-flow-evidence/'
FILES = [N+'SKILL.md', N+'references/artifact-contract.md', N+'references/flow-manifest.md', N+'references/screenshots.md', N+'references/video.md']
OTHER = ['skills/android-emulator-harness/SKILL.md', 'README.md']
M, V = N+'references/flow-manifest.md', N+'references/video.md'
tally = {'PASS': 0, 'FAIL': 0}
def git(*a):
    r = subprocess.run(['git', *a], capture_output=True, text=True)
    if r.returncode != 0: raise SystemExit(f'git {a} failed: {r.stderr}')
    return r.stdout
def show(c, p): return git('show', f'{c}:{p}')
def check(ok, label):
    k = 'PASS' if ok else 'FAIL'; tally[k] += 1; print(f'  {k}  {label}')
def section(t): print(f'\n== {t}')

section('1. extent: the whole tree, reviewed to head')
ns = [l.split('\t') for l in git('diff', '--numstat', REV, HEAD).splitlines()]
for a, d, p in ns: print(f'    {a} added  {d} removed  {p}')
print(f'    parents of the head: {git("rev-list", "--parents", "-n", "1", HEAD).split()[1:]}')
check(sorted(p for _, _, p in ns) == sorted([M, V]), 'the files that differ are flow-manifest.md and video.md, and no others')
check(git('rev-list', '--parents', '-n', '1', HEAD).split()[1:] == [git('rev-parse', REV).strip()], 'the head is one commit on top of the reviewed commit')
print(f'    total: {sum(int(a) for a,_,_ in ns)} added, {sum(int(d) for _,d,_ in ns)} removed')

section('2. the other files of the change are the same blobs')
for p in FILES + OTHER:
    a, b = git('rev-parse', f'{REV}:{p}').strip(), git('rev-parse', f'{HEAD}:{p}').strip()
    print(f'    {"same" if a == b else "DIFFERS"}  {a[:12]}  {b[:12]}  {p}')
check(all(git('rev-parse', f'{REV}:{p}') == git('rev-parse', f'{HEAD}:{p}') for p in FILES + OTHER if p not in (M, V)), 'SKILL.md, artifact-contract.md, screenshots.md, the harness SKILL.md, and README.md did not change')

section('3. the hunks')
for l in git('diff', '-U0', REV, HEAD).splitlines():
    if l.startswith('+++ ') or l.startswith('@@'): print('    ' + l[:110])

section('4. every fenced block of the five files, hashed at both commits')
def blocks(text):
    out, cur = [], None
    for i, l in enumerate(text.splitlines(), 1):
        if cur is None and l.startswith('```'): cur = [i, l[3:].strip(), []]
        elif cur is not None and l.startswith('```'):
            out.append((cur[0], cur[1], hashlib.sha256('\n'.join(cur[2]).encode()).hexdigest()[:12])); cur = None
        elif cur is not None: cur[2].append(l)
    return out
changed = total = 0
for p in FILES:
    a, b = blocks(show(REV, p)), blocks(show(HEAD, p))
    check(len(a) == len(b), f'{p.split("/")[-1]}: {len(a)} blocks at the reviewed commit, {len(b)} at the head')
    for i, (x, y) in enumerate(zip(a, b), 1):
        total += 1; same = x[2] == y[2]; changed += (not same)
        print(f'    {"same   " if same else "CHANGED"}  {p.split("/")[-1]} block {i} ({x[1] or "no language"}): line {x[0]} {x[2]} -> line {y[0]} {y[2]}')
print(f'    {total} blocks; {changed} changed')
check(changed == 1, 'exactly one block changed text: the manifest check')

section('5. the added lines')
added = []
for p in (M, V):
    for l in git('diff', '-U0', REV, HEAD, '--', p).splitlines():
        if l.startswith('+') and not l.startswith('+++'): added.append((p, l[1:]))
print(f'    {len(added)} added lines')
check(all(ord(c) < 128 for _, l in added for c in l), 'every added character is ASCII (so no long dash)')
check(not any(l != l.rstrip() for _, l in added), 'no added line ends in white space')
urls = sorted({u for _, l in added for u in re.findall(r'https?://[^\s"\')]+', l)})
for u in urls: print(f'    URL on an added line: {u}')
check([re.sub(r'https?://([^/]+)/.*', r'\1', u) for u in urls] == ['android.googlesource.com'], 'the one URL added is on android.googlesource.com')

section('6. front matter')
for p in (M, V):
    for c, name in ((REV, 'reviewed'), (HEAD, 'head')):
        ls = show(c, p).splitlines()
        close = next(i for i, l in enumerate(ls[1:], 2) if l == '---')
        src = [l for l in ls[:close] if l.startswith('  - ')]
        print(f'    {p.split("/")[-1]} at the {name} commit: line 1 is {ls[0]!r}; closes on line {close}; {len(src)} list entries')
    check(show(HEAD, p).splitlines()[0] == '---', f'{p.split("/")[-1]} still opens its front matter on line 1')

section('7. where the phrases are (line numbers; "none" when absent)')
def where(c, p, phrase):
    joined = show(c, p)
    hits = []
    flat = re.sub(r'\s+', ' ', joined)
    if re.sub(r'\s+', ' ', phrase) not in flat: return []
    words = phrase.split()
    ls = joined.splitlines()
    for i in range(len(ls)):
        window = re.sub(r'\s+', ' ', ' '.join(ls[i:i+6]).strip())
        if window.find(re.sub(r'\s+', ' ', phrase)) != -1 and words[0] in ls[i]:
            start = re.sub(r'\s+', ' ', ' '.join(ls[i:i+6])).find(re.sub(r'\s+', ' ', phrase))
            if start <= len(re.sub(r'\s+', ' ', ls[i])) : hits.append(i + 1)
    return hits
PHRASES = [
 (V, 'MP4 is the only output', 0, 1),
 (V, 'MP4 is the default, and what the bundle takes', 1, 0),
 (V, 'all recorded with no format option', 1, 0),
 (V, 'The file name does not choose the format', 1, 0),
 (V, 'MP4 is not the only format the recorder can write', 1, 0),
 (V, 'read in the source, not run here', 1, 0),
 (V, "The bundle's recording is MP4 (`artifact-contract.md`), so leave that option off", 1, 0),
 (V, 'Records the device\'s display to a .mp4 file', 1, 1),
 (V, 'screenrecord.cpp', 1, 0),
 (M, 'do [ -s "$path" ] || echo "BROKEN', 0, 1),
 (M, '[ -f "$path" ] && [ -s "$path" ] ||', 1, 0),
 (M, '-s alone is true for a directory, and -f alone for an empty file', 1, 0),
 (M, 'BROKEN: the manifest names $path; the bundle has no such file', 1, 1),
]
for p, ph, at_head, at_rev in PHRASES:
    r, h = where(REV, p, ph), where(HEAD, p, ph)
    print(f'    {p.split("/")[-1]}: {ph!r}: reviewed {r or "none"}; head {h or "none"}')
    check(len(h) == at_head and len(r) == at_rev, f'  found {len(r)} time(s) at the reviewed commit and {len(h)} at the head, as the summary of the change says ({at_rev} and {at_head})')

section('8. where the unchanged lines moved (for links pinned to line ranges)')
for p in (M, V):
    a, b = show(REV, p).splitlines(), show(HEAD, p).splitlines()
    sm = difflib.SequenceMatcher(None, a, b, autojunk=False)
    print(f'    {p.split("/")[-1]}: {len(a)} lines at the reviewed commit, {len(b)} at the head')
    for tag, i1, i2, j1, j2 in sm.get_opcodes():
        if tag == 'equal': print(f'      lines {i1+1} to {i2} are unchanged, now lines {j1+1} to {j2} (moved by {j1-i1})')
        else: print(f'      lines {i1+1} to {i2} became lines {j1+1} to {j2} ({tag})')

section('9. the other file that names the format (unchanged in this revision)')
for i, l in enumerate(show(HEAD, N+'references/artifact-contract.md').splitlines(), 1):
    if 'MP4' in l or 'mp4' in l: print(f'    artifact-contract.md:{i}: {l[:330]}')

print(f'\n== tally: PASS {tally["PASS"]}  FAIL {tally["FAIL"]}')
PY
