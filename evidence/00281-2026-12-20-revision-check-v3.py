#!/usr/bin/env python3
"""Check the revision of skills/android-emulator-harness/references/emulator-ui.md between a
reviewed commit and a head: what moved, what did not, and whether the two quotations the revision
takes from the Android key code reference are on that page, each inside the entry it is said of.

Usage (inside a clone of the repository; needs network access for part Q):
    python3 -I 00281-2026-12-20-revision-check-v3.py <reviewed> <head>
Reads only, through `git show`, `git diff`, and one page fetch into memory.

Parts: N the files and line counts; B every fenced bash block of emulator-ui.md at each commit,
with a hash, and the lines of block 2 at each; P phrases, with the lines that hold them at each
commit (presence only: a phrase on a line says nothing about whether the sentence is true);
L what the revision says `lifecycle.md` does, beside lifecycle.md's own lines; D dashes on the
added lines; Q the two key code quotations, with three control rows.
"""
import hashlib, html, re, subprocess, sys, time, urllib.request

REVIEWED, HEAD = sys.argv[1], sys.argv[2]
H = 'skills/android-emulator-harness'
DOC = f'{H}/references/emulator-ui.md'
LIFE = f'{H}/references/lifecycle.md'
KEY = 'https://developer.android.com/reference/android/view/KeyEvent'


def git(*args):
    r = subprocess.run(['git', *args], capture_output=True, text=True)
    if r.returncode:
        raise SystemExit(f'git {" ".join(args)} failed: {r.stderr}')
    return r.stdout


def show(commit, path):
    return git('show', f'{commit}:{path}')


def blocks(text):
    found, cur, start = [], None, 0
    for n, line in enumerate(text.split('\n'), 1):
        if re.match(r'^ *```bash$', line):
            cur, start = [], n + 1
        elif re.match(r'^ *```$', line) and cur is not None:
            found.append((start, n - 1, '\n'.join(cur)))
            cur = None
        elif cur is not None:
            cur.append(line)
    return found


def where(text, phrase):
    flat = re.sub(r'\s+', ' ', phrase)
    lines = text.split('\n')
    hits = []
    for n in range(len(lines)):
        joined = re.sub(r'\s+', ' ', ' '.join(lines[n:n + 3]))
        first = re.sub(r'\s+', ' ', lines[n])
        k = joined.find(flat)
        if k != -1 and k < len(first):
            hits.append(n + 1)
    return hits


old, new = show(REVIEWED, DOC), show(HEAD, DOC)

print(f'######## N  from {REVIEWED} to {HEAD}')
print('reviewed is an ancestor of head:', 'yes' if subprocess.run(['git', 'merge-base', '--is-ancestor', REVIEWED, HEAD]).returncode == 0 else 'NO')
print('commits between them:', git('rev-list', '--count', f'{REVIEWED}..{HEAD}').strip())
print('files changed in the whole tree (added lines, removed lines, path):')
print(git('diff', '--numstat', REVIEWED, HEAD).rstrip())
print(f'lines of emulator-ui.md: {len(old.splitlines())} at the reviewed commit, {len(new.splitlines())} at the head')
for other in (f'{H}/SKILL.md', LIFE, f'{H}/references/prerequisites.md'):
    a, b = git('rev-parse', f'{REVIEWED}:{other}').strip(), git('rev-parse', f'{HEAD}:{other}').strip()
    print(f'  blob of {other}: {a[:12]} {b[:12]} {"same" if a == b else "CHANGED"}')
print('hunks (line ranges at the reviewed commit, at the head):')
for line in git('diff', '-U0', REVIEWED, HEAD, '--', DOC).split('\n'):
    if line.startswith('@@'):
        print('   ', line[:70])

print('\n######## B  fenced bash blocks of emulator-ui.md: sha256 of each at the reviewed commit, at the head')
ob, nb = blocks(old), blocks(new)
print(f'blocks: {len(ob)} at the reviewed commit, {len(nb)} at the head')
for i, (o, n) in enumerate(zip(ob, nb), 1):
    ho, hn = (hashlib.sha256(x[2].encode()).hexdigest()[:12] for x in (o, n))
    print(f'  block {i}: lines {o[0]} to {o[1]} -> {n[0]} to {n[1]}: {ho} {hn} {"same" if ho == hn else "CHANGED"}')
for label, b in (('reviewed commit', ob[1]), ('head', nb[1])):
    print(f'block 2 at the {label}:')
    for k, line in enumerate(b[2].split('\n')):
        print(f'  emulator-ui.md:{b[0] + k}: {line}')

print('\n######## P  phrases: the lines that hold them at the reviewed commit, at the head (presence only)')
PHRASES = [
    'the second press read `Awake` at once',
    'a Power press sent sooner can be dropped',
    'a toggle; space presses apart (below)',
    'what KEYCODE_SLEEP and KEYCODE_WAKEUP do',
    '**Power presses sent close together can be dropped.**',
    'the exit status is 0 either way',
    'with the animation scales at 0, as `lifecycle.md` sets them',
    'about 0.13 to 0.25 seconds after the first was dropped every time',
    'within 0.2 seconds of the one that woke the device was ignored every time',
    'A press sent 0.3 seconds or later was taken in both cases',
    'sooner than 0.13 seconds after the first was taken in some runs and dropped in others',
    '`Asleep` was read from about 0.15 seconds after the press',
    'With the scales at their default of 1 no second press was dropped at any gap tried up to a second',
    'a press sent straight after the wake press was still ignored',
    'run twice with nothing between the runs, prints `Awake`, then `Dozing`, the second time',
    'The cause was not established',
    'one emulator build on one host, not constants',
    'Leave a second between any two Power presses',
    'send `KEYCODE_SLEEP` or `KEYCODE_WAKEUP`',
    '"no effect if the device is already asleep" (Sleep) or "already awake" (Wakeup)',
    'neither changed a device already in that state here',
    'at every gap tried from no pause to half a second, at either animation setting',
    'the reverse pair, tried with no pause and 0.15 seconds apart, left it asleep',
    'every read taken directly after the first press printed `mWakefulness=Dozing`',
    'The loop gives up silently after five seconds',
]
for p in PHRASES:
    print(f'  {where(old, p) or "absent"} -> {where(new, p) or "absent"}: {p}')

print('\n######## L  "as `lifecycle.md` sets them": the animation-scale lines of lifecycle.md at the head')
for n, line in enumerate(show(HEAD, LIFE).split('\n'), 1):
    if '_scale' in line:
        print(f'  lifecycle.md:{n}: {line}')

print('\n######## D  dashes on the lines the revision added')
added = [l[1:] for l in git('diff', '-U0', REVIEWED, HEAD, '--', DOC).split('\n') if l.startswith('+') and not l.startswith('+++')]
print(f'added lines: {len(added)}; with an em dash: {sum(chr(0x2014) in l for l in added)}; with an en dash: {sum(chr(0x2013) in l for l in added)}')

print(f'\n######## Q  the two quotations, on {KEY}')
status, page = None, ''
for attempt in range(1, 5):
    try:
        req = urllib.request.Request(KEY, headers={'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) docs-check'})
        with urllib.request.urlopen(req, timeout=60) as r:
            status, page = r.status, r.read().decode('utf-8', 'replace')
        break
    except Exception as e:  # noqa: BLE001
        status = f'failed: {e}'
        time.sleep(8)
print(f'HTTP status: {status} (attempt {attempt}); {len(page)} characters')
t = re.sub(r'(?is)<(script|style|noscript)\b.*?</\1>', ' ', page)
t = re.sub(r'\s+', ' ', html.unescape(re.sub(r'<[^>]+>', ' ', t))).strip()


def entry(name):
    """The detail entry of a constant: from 'public static final int NAME' to its 'Constant Value'."""
    m = re.search(r'public static final int ' + name + r'\b(.{0,600}?Constant Value: \d+)', t)
    return m.group(1).strip() if m else None


ROWS = [
    ('the file, of Sleep', 'KEYCODE_SLEEP', 'no effect if the device is already asleep', True),
    ('the file, of Wakeup', 'KEYCODE_WAKEUP', 'already awake', True),
    ('control, the quotations swapped', 'KEYCODE_SLEEP', 'already awake', False),
    ('control, the quotations swapped', 'KEYCODE_WAKEUP', 'no effect if the device is already asleep', False),
    ('control, one word changed', 'KEYCODE_SLEEP', 'no effect if the device is already awake', False),
]
for name in ('KEYCODE_POWER', 'KEYCODE_SLEEP', 'KEYCODE_WAKEUP'):
    print(f'  entry of {name}: {entry(name)}')
bad = 0
for label, name, quote, expect in ROWS:
    e = entry(name) or ''
    got = quote in e
    bad += got != expect
    print(f'  {label}: "{quote}" in the entry of {name}: {"yes" if got else "no"}; expected {"yes" if expect else "no"}: {"as expected" if got == expect else "NOT AS EXPECTED"}')
print(f'rows not as expected: {bad}')
