#!/usr/bin/env bash
# What the revision of skills/android-emulator-flow-evidence changed between the commit proved
# earlier and the head, read from the commits with git only (never the working tree), plus the
# two facts the new text takes from the installed bash manual.
#
#   00294-2026-12-21-revision-check.sh <checkout> <base> <reviewed> <head>
set -u
CHECKOUT="${1:?checkout}"; cd "$CHECKOUT" || exit 2
echo "# Revision check; base $2  reviewed $3  head $4; checkout printed as <checkout>"
echo "# $(date -u +%Y-%m-%dT%H:%M:%SZ)  $(git --version)  $(python3 -I --version 2>&1)  bash $BASH_VERSION"
MANWIDTH=100000 man bash 2>/dev/null | col -bx > /tmp/.p232-man-bash.$$ || true
exec python3 -I - "$2" "$3" "$4" /tmp/.p232-man-bash.$$ <<'PY'
import hashlib, os, re, subprocess, sys
BASE, REV, HEAD, MAN = sys.argv[1:5]
N = 'skills/android-emulator-flow-evidence/'
FILES = ['SKILL.md', 'references/artifact-contract.md', 'references/flow-manifest.md', 'references/screenshots.md', 'references/video.md']
OTHER = ['skills/android-emulator-harness/SKILL.md', 'README.md']
tally = {'PASS': 0, 'FAIL': 0}
def git(*a):
    r = subprocess.run(['git', *a], capture_output=True, text=True)
    if r.returncode: raise SystemExit(f'git {a}: {r.stderr}')
    return r.stdout
def show(c, p): return git('show', f'{c}:{p}')
def check(ok, label):
    k = 'PASS' if ok else 'FAIL'; tally[k] += 1; print(f'  {k}  {label}')
def section(t): print(f'\n== {t}')

section('1. Extent of the revision (reviewed to head)')
print('  first-parent commits: ' + git('log', '--first-parent', '--format=%H %s', f'{REV}..{HEAD}').strip().replace('\n', '\n  '))
ns = [l.split('\t') for l in git('diff', '--numstat', REV, HEAD).splitlines()]
for a, d, p in ns: print(f'  numstat  +{a} -{d}  {p}')
check(sorted(p for _, _, p in ns) == sorted(N + f for f in FILES if f in ('references/artifact-contract.md', 'references/flow-manifest.md', 'references/video.md')), 'only artifact-contract.md, flow-manifest.md, and video.md of the new skill differ')
print(f'  total  +{sum(int(a) for a, _, _ in ns)} -{sum(int(d) for _, d, _ in ns)}')
for p in [N + 'SKILL.md', N + 'references/screenshots.md'] + OTHER:
    a, b = git('rev-parse', f'{REV}:{p}').strip(), git('rev-parse', f'{HEAD}:{p}').strip()
    check(a == b, f'same blob at both commits: {p} ({b[:12]})')
ns2 = [l.split('\t') for l in git('diff', '--numstat', BASE, HEAD).splitlines()]
print(f'  base to head: {len(ns2)} files, +{sum(int(a) for a, _, _ in ns2)} -{sum(int(d) for _, d, _ in ns2)}')
for a, d, p in ns2: print(f'    +{a} -{d}  {p}')

section('2. Fenced blocks of the five files, hashed at the reviewed commit and at the head')
def blocks(text):
    out, cur, head, lang = [], None, '', ''
    for line in text.splitlines():
        if line.startswith('#'): head = line
        if cur is None and line.startswith('```'):
            cur, lang, at = [], line[3:], head
        elif cur is not None and line.startswith('```'):
            out.append((at, lang, '\n'.join(cur))); cur = None
        elif cur is not None: cur.append(line)
    return out
moved = 0
for f in FILES:
    rb, hb = blocks(show(REV, N + f)), blocks(show(HEAD, N + f))
    check(len(rb) == len(hb), f'{f}: {len(hb)} fenced blocks at both commits')
    for i, ((ha, hl, ht), (ra, rl, rt)) in enumerate(zip(hb, rb), 1):
        h1, h2 = hashlib.sha256(rt.encode()).hexdigest()[:12], hashlib.sha256(ht.encode()).hexdigest()[:12]
        same = h1 == h2; moved += (not same)
        print(f'    {f} block {i} ({hl or "no language"}, under "{ha}"): {h1} then {h2}: {"same text" if same else "CHANGED"}')
check(moved == 1, f'exactly one fenced block changed text ({moved}); the walk and the probes run the others as before')

section('3. Lines the revision added')
added = [l[1:] for l in git('diff', '-U0', REV, HEAD).splitlines() if l.startswith('+') and not l.startswith('+++')]
print(f'  {len(added)} added lines')
check(not any('\u2014' in l or '\u2013' in l for l in added), 'no long dash (U+2014 or U+2013) on an added line')
check(not any(re.search(r'https?://', l) for l in added), 'no URL on an added line')
check(not any(l != l.rstrip() for l in added), 'no trailing white space on an added line')
check(not any(ord(c) > 126 for l in added for c in l), 'every added character is ASCII')

section('4. Where each phrase sits (white space collapsed, so a phrase may cross a line break; the line it starts on is given)')
def where(commit, f, phrase):
    text = show(commit, N + f); toks, lines, starts, pos = [], [], [], 0
    for n, line in enumerate(text.splitlines(), 1):
        for tok in line.split():
            toks.append(tok); lines.append(n); starts.append(pos); pos += len(tok) + 1
    flat, want, hits, i = ' '.join(toks), ' '.join(phrase.split()), [], 0
    while (i := flat.find(want, i)) != -1:
        hits.append(lines[max(k for k, st in enumerate(starts) if st <= i)]); i += 1
    return hits
ROWS = [  # file, phrase, expected at reviewed (count), expected at head (count)
 ('references/video.md', '**The other stop.**', 1, 0),
 ('references/video.md', 'The client exits 130 at once', 1, 0),
 ('references/video.md', '**The other stop works only with job control.**', 0, 1),
 ('references/video.md', 'stops the recorder only if the shell that started the job had job control on', 0, 1),
 ('references/video.md', '**In a plain bash script the signal does nothing.**', 0, 1),
 ('references/video.md', 'there is no limit to reach', 0, 1),
 ('references/video.md', "**`set -m` is not always enough.**", 0, 1),
 ('references/video.md', 'Prefer the on-device interrupt', 1, 1),
 ('references/video.md', '**On a first boot, `/sdcard/` may not be ready yet.**', 0, 1),
 ('references/video.md', 'wait and start the recorder again', 0, 1),
 ('references/video.md', 'was 2.6 MB', 1, 0),
 ('references/video.md', 'Size does not follow from duration', 0, 1),
 ('references/video.md', 'only the first frame was inspected here', 1, 0),
 ('references/video.md', '`03:01:13.255 f=30 (0)`', 0, 1),
 ('references/video.md', 'One recording of 23 came back damaged', None, None),
 ('references/flow-manifest.md', '**`videoGap`**: required whenever `video` is `null`, and absent otherwise', 0, 1),
 ('references/flow-manifest.md', 'and absent when it is', 0, 1),
 ('references/flow-manifest.md', '[ -d screenshots ] && ls screenshots | while read -r file; do', 0, 1),
 ('references/flow-manifest.md', '# 4. What the manifest says is not proven.', 1, 0),
 ('references/flow-manifest.md', '# 5. What the manifest says is not proven.', 0, 1),
 ('references/flow-manifest.md', 'is verified with no artifact', 0, 1),
 ('references/flow-manifest.md', 'is verified and carries a gap', 0, 1),
 ('references/flow-manifest.md', 'videoGap is set and video is not null', 0, 1),
 ('references/flow-manifest.md', '**No output** means every step is proven', 1, 0),
 ('references/flow-manifest.md', '**No output** means every step the manifest lists is marked proven and names a file', 0, 1),
 ('references/flow-manifest.md', 'or the manifest disagrees with itself', 0, 1),
 ('references/flow-manifest.md', '**Whether every step of the flow is listed.**', 0, 1),
 ('references/flow-manifest.md', 'it prints nothing', 0, 1),
 ('references/artifact-contract.md', 'the check that confirms the first two from the files themselves', 1, 0),
 ('references/artifact-contract.md', 'has a check for the first of these', 0, 1),
 ('references/artifact-contract.md', 'Nothing in the files can confirm the second', 0, 1),
 ('references/artifact-contract.md', "'-p: outputs in png format.' on the API 36 image", 0, 1),
]
for f, phrase, er, eh in ROWS:
    r, h = where(REV, f, phrase), where(HEAD, f, phrase)
    line = f'{f}: "{phrase}": reviewed {r or "absent"}, head {h or "absent"}'
    if er is None: print('  NOTE  ' + line)
    else: check(len(r) == er and len(h) == eh, line)

section('5. Front matter of the three changed files')
for f in ('references/artifact-contract.md', 'references/flow-manifest.md', 'references/video.md'):
    for c, name in ((REV, 'reviewed'), (HEAD, 'head')):
        lines = show(c, N + f).splitlines()
        end = lines.index('---', 1)
        fm = lines[1:end]; src = [l for l in fm[fm.index('sources:') + 1:] if l.startswith('  - ')]
        ok = lines[0] == '---' and all(re.match(r'^(title|summary|status|sources):|^  - ', l) for l in fm)
        check(ok, f'{f} at the {name} commit: front matter closes on line {end + 1}, keys title, summary, status, sources; {len(src)} sources')

section('6. The two facts taken from the bash manual, tested against the installed page (white space removed on both sides)')
man = open(MAN, encoding='utf-8', errors='replace').read(); os.unlink(MAN)
squeeze = lambda s: re.sub(r'\s+', '', s.replace('\u2010', '-').replace('\u2019', "'"))
m = squeeze(man)
print('  ' + subprocess.run(['bash', '--version'], capture_output=True, text=True).stdout.splitlines()[0])
print(f'  installed manual page: {len(man.splitlines())} lines; last line: {man.strip().splitlines()[-1].strip() if man.strip() else "(no manual page)"}')
Q = [('video.md front matter', 'When job control is not in effect, asynchronous commands ignore SIGINT and SIGQUIT in addition to these inherited handlers.', True),
     ('video.md body (the part quoted)', 'When job control is not in effect, asynchronous commands ignore SIGINT and SIGQUIT', True),
     ('"Bash turns it on by default for interactive shells only" rests on the -m entry of set', 'This option is on by default for interactive shells on systems that support it', True),
     ('control: one word changed', 'When job control is not in effect, asynchronous commands ignore SIGTERM and SIGQUIT', False)]
for label, s, expect in Q:
    found = squeeze(s) in m
    check(found == expect, f'{label}: "{s}": {"found" if found else "not found"}')
for l in man.splitlines():
    if 'asynchronous commands ignore SIGINT' in l or 'Monitor mode.' in l:
        print('  the page says: ' + ' '.join(l.split()))
head_video = show(HEAD, N + 'references/video.md')
check('man bash (5.3), SIGNALS' in head_video, 'video.md names its source as man bash (5.3), SIGNALS')
i = man.find('asynchronous commands ignore SIGINT'); sec = [l for l in man[:i].splitlines() if re.match(r'^[A-Z][A-Z ]+$', l)]
print(f'  the sentence sits under the manual heading: {sec[-1] if sec else "?"}')

print(f'\n== {tally["PASS"]} PASS, {tally["FAIL"]} FAIL')
PY
