#!/usr/bin/env bash
# Revision check for the expo-android-emulator change: what moved between the reviewed commit and the
# head, where the review's five points sit in the text, which fenced blocks still stand as walked,
# and what the pinned device transcripts say beside the revised sentences.
# usage (from the repository root, with the evidence branch fetched):
#   bash 00293-2026-12-21-revision-check.sh <reviewed> <merge> <head> <locker-commit>
# Reads every file with git show / git diff / git rev-parse; never the working tree.
set -u
REV="${1:?reviewed commit}"; MERGE="${2:?merge commit}"; HEAD_="${3:?head commit}"; LOCKER="${4:?locker commit}"
echo "# Revision check; every file is read from the named commits with git, not from the working tree."
echo "# reviewed $REV  merge $MERGE  head $HEAD_  locker $LOCKER"
echo "# $(date -u +%Y-%m-%dT%H:%M:%SZ)  $(git --version)  $(python3 -I --version 2>&1)  bash $BASH_VERSION"
echo "# Phrase checks in part C show presence or absence of fixed words on a line; they do not show that a sentence is true."
echo
exec python3 -I - "$REV" "$MERGE" "$HEAD_" "$LOCKER" <<'PY'
import sys, re, subprocess, hashlib
REV, MERGE, HEAD, LOCKER = sys.argv[1:5]
NEW = 'skills/expo-android-emulator'
S = NEW + '/SKILL.md'
DB = NEW + '/references/development-builds.md'
KP = NEW + '/references/known-prompts.md'
EG = NEW + '/references/expo-go.md'
LK = NEW + '/references/launch-kinds.md'
HARNESS = 'skills/android-emulator-harness/SKILL.md'
TESTER = 'agents/android-emulator-tester.md'
EV = 'evidence/00293-2026-12-21-'
tally = {'PASS': 0, 'FAIL': 0}
fails = []

def git(*a, check=True):
    r = subprocess.run(['git', *a], capture_output=True, text=True)
    if check and r.returncode != 0:
        raise SystemExit(f'git {a} failed: {r.stderr}')
    return r.stdout

def show(commit, path):
    r = subprocess.run(['git', 'show', f'{commit}:{path}'], capture_output=True, text=True)
    return r.stdout if r.returncode == 0 else None

def check(ok, label):
    k = 'PASS' if ok else 'FAIL'
    tally[k] += 1
    if not ok:
        fails.append(label)
    print(f'  {k}  {label}')

def section(t):
    print(f'\n== {t}')

def full(c):
    return git('rev-parse', c).strip()

# ---------------------------------------------------------------- A
section('A. parents, what the catch-up merge brought, and whether the change\'s files moved in it')
print(f'  head {full(HEAD)} parents: {git("rev-list", "--parents", "-n", "1", HEAD).split()[1:]}')
mp = git('rev-list', '--parents', '-n', '1', MERGE).split()[1:]
print(f'  merge {full(MERGE)} parents: {mp}')
check(git('rev-list', '--parents', '-n', '1', HEAD).split()[1:] == [full(MERGE)], 'the head has one parent, the merge commit')
check(full(REV) in mp and len(mp) == 2, 'the reviewed commit is one of the merge\'s two parents')
other = [p for p in mp if p != full(REV)]
incoming = git('diff', '--name-only', REV, MERGE).split()
print(f'  git diff --name-only reviewed merge ({len(incoming)} files, what the other parent {other[0][:12] if other else "?"} brought):')
for f in incoming:
    print('      ' + f)
oldbase = git('merge-base', REV, other[0]).strip() if other else ''
print(f'  merge-base of the reviewed commit and the other parent: {oldbase}')
change = git('diff', '--name-only', oldbase, REV).split()
print(f'  files of the change as reviewed (git diff --name-only merge-base reviewed): {len(change)}')
revfiles = git('diff', '--name-only', MERGE, HEAD).split()
allfiles = sorted(set(change) | set(revfiles))
print('  file | blob at reviewed | blob at merge | same')
for f in allfiles:
    a = git('rev-parse', f'{REV}:{f}', check=False).strip()[:12]
    b = git('rev-parse', f'{MERGE}:{f}', check=False).strip()[:12]
    print(f'    {f} | {a} | {b} | {a == b}')
    check(a == b and a != '', f'{f} is the same blob at the reviewed commit and at the merge')
check(not (set(incoming) & set(allfiles)), f'no incoming file is one of those {len(allfiles)} files: overlap {sorted(set(incoming) & set(allfiles))}')
pid = lambda a, b: subprocess.run('git diff %s %s | git patch-id --stable' % (a, b), shell=True, capture_output=True, text=True).stdout.split()[:1]
p1, p2 = pid(oldbase, REV), pid(other[0], MERGE)
print(f'  patch id of merge-base..reviewed: {p1}; of other-parent..merge: {p2}')
check(p1 == p2 and bool(p1), 'the change\'s patch id is the same on both sides of the merge')

# ---------------------------------------------------------------- B
section('B. the revision: git diff --numstat merge head')
print(git('diff', '--numstat', MERGE, HEAD).rstrip())
ns = [l.split('\t') for l in git('diff', '--numstat', MERGE, HEAD).splitlines()]
print(f'  files {len(ns)}; added {sum(int(x[0]) for x in ns)}; removed {sum(int(x[1]) for x in ns)}; commits merge..head {git("rev-list", "--count", f"{MERGE}..{HEAD}").strip()}')
print('  subject: ' + git('log', '-1', '--format=%s', HEAD).strip())
kinds = sorted(set(f.rsplit('.', 1)[-1] for f in revfiles))
check(kinds == ['md'], f'every file of the revision is Markdown: extensions {kinds}')
untouched = [f for f in change if f not in revfiles]
print(f'  files of the change the revision did not touch ({len(untouched)}):')
for f in untouched:
    a, b = git('rev-parse', f'{REV}:{f}').strip()[:12], git('rev-parse', f'{HEAD}:{f}').strip()[:12]
    check(a == b, f'{f}: same blob at the reviewed commit and at the head ({a})')

# ---------------------------------------------------------------- helpers for C and D
def regions(text):
    """Per line: 'front' (YAML front matter), 'code' (inside a fence), or 'prose'. Also the fenced blocks."""
    kind, blocks, cur, lang, start, heading = [], [], None, None, 0, ''
    lines = text.splitlines()
    front = False
    for i, l in enumerate(lines, 1):
        s = l.strip()
        if i == 1 and s == '---':
            front = True; kind.append('front'); continue
        if front:
            kind.append('front')
            if s == '---':
                front = False
            continue
        if s.startswith('```'):
            kind.append('fence')
            if cur is None:
                cur, lang, start = [], s[3:], i
            else:
                blocks.append({'line': start, 'lang': lang or '-', 'body': '\n'.join(cur), 'heading': heading})
                cur = None
            continue
        if cur is not None:
            cur.append(l); kind.append('code')
        else:
            kind.append('prose')
            if re.match(r'#+\s', l):
                heading = l.strip()
    return kind, blocks

def heading_of(text, ln):
    h = '(none)'
    k, _ = regions(text)
    for i, l in enumerate(text.splitlines(), 1):
        if i > ln:
            break
        if k[i - 1] == 'prose' and re.match(r'#+\s', l):
            h = l.strip()
    return h

def where(text, phrase):
    """Lines where phrase starts (white space flexible, so a phrase may run over a line break), with the region."""
    if text is None:
        return None
    rx = r'\s+'.join(re.escape(w) for w in phrase.split())
    k, _ = regions(text)
    out = []
    for m in re.finditer(rx, text):
        ln = text.count('\n', 0, m.start()) + 1
        out.append((ln, k[ln - 1]))
    return out

def fmt(w):
    if w is None:
        return 'no such file'
    return '[' + ', '.join(f'{ln} {kd}' for ln, kd in w) + ']' if w else 'absent'

# ---------------------------------------------------------------- C
section('C. the five review points: fixed phrases, with the lines (and region: front matter, prose, code) at the reviewed commit and at the head')
print('   expectation: gone = on some line at the reviewed commit and on none at the head; new = the reverse; kept = on both')
POINTS = [
 ('1. reverse mapping: cleanup after the session, and only this session\'s mapping', [
   (DB, '"$ADB" reverse --remove-all', 'gone'),
   (DB, 'reverse --remove-all', 'kept'),
   (DB, '"$ADB" reverse --remove tcp:<port>', 'new'),
   (DB, '## When the session is over', 'new'),
   (DB, 'not part of the setup', 'new'),
   (DB, 'so it is not the cleanup for one port', 'new'),
   (DB, 'and remove the reverse mapping afterward', 'new'),
   (DB, 'reverse --remove, reverse --remove-all', 'new'),
 ]),
 ('2. the menu at a relaunch is conditional on prior state; check, dismiss, assert', [
   (DB, 'opened the developer menu over it', 'gone'),
   (DB, 'the project reloads with the developer menu open', 'gone'),
   (DB, 'depended on what the build had already shown', 'new'),
   (DB, '| Before the relaunch | Over the project at the relaunch |', 'new'),
   (DB, 'a flow cannot assume either', 'new'),
   (DB, 'do not wait longer on the app\'s selector', 'new'),
   (DB, 'A link that carries the three automation parameters showed neither.', 'new'),
   (KP, 'what a relaunch from the launcher, or a plain Maestro `launchApp`, produced', 'gone'),
   (KP, '- **Clear:** Back, or `- tapOn: "Close"`.', 'gone'),
   (KP, '## Check before dismissing', 'new'),
   (KP, 'it is conditional on what the build has already shown', 'new'),
   (KP, '- **Clear:** only after recognizing it: Back, or `- tapOn: "Close"`.', 'new'),
   (KP, 'visible: "This is the developer menu.*"', 'new'),
   (KP, 'visible: "Go home"', 'new'),
   (KP, 'whether a check can run ahead of the menu on a slower bundle was not walked', 'new'),
   (S, 'and then on a selector from the app\'s own first screen', 'gone'),
   (S, '**Clear what is in the way**', 'gone'),
   (S, 'Do not wait on a selector from the app yet', 'new'),
   (S, '**Check what is in the way, clear it, then assert the first screen**', 'new'),
   (S, 'Never dismiss blind.', 'new'),
   (HARNESS, 'restarts a development build with its developer menu open', 'gone'),
   (HARNESS, 'depending on what the build has already shown', 'new'),
   (HARNESS, 'checks for either before dismissing it, then asserts the app\'s screen', 'new'),
   (HARNESS, '`references/known-prompts.md`', 'kept'),
 ]),
 ('3. the assertVisible placeholder', [
   (DB, '<text or id from your first screen>', 'gone'),
   (EG, '<text or id from your first screen>', 'gone'),
   (DB, '- assertVisible: "<text on your first screen>"', 'new'),
   (EG, '- assertVisible: "<text on your first screen>"', 'new'),
   (KP, '- assertVisible: "<text on your first screen>"', 'new'),
   (DB, 'id: "<testID on your first screen>"', 'new'),
   (DB, 'shorthand for the `text` selector', 'new'),
   (EG, 'To assert by `testID`, use the `id` field', 'new'),
   (DB, 'https://docs.maestro.dev/reference/commands-available/assertvisible', 'new'),
 ]),
 ('4. the tester file: the duplicate launch fork becomes a pointer', [
   (TESTER, 'Standalone or dev-client?', 'gone'),
   (TESTER, 'topResumedActivity', 'gone'),
   (TESTER, 'self-contained, done', 'gone'),
   (TESTER, 'DevLauncherActivity', 'gone'),
   (TESTER, 'What kind of launch?', 'new'),
   (TESTER, '**expo-android-emulator**', 'new'),
   (TESTER, '`references/launch-kinds.md`', 'new'),
   (TESTER, 'dumpsys activity activities | grep ResumedActivity', 'new'),
   (TESTER, 'launch-type fork (standalone vs dev-client+Metro)', 'kept'),
 ]),
 ('5. the scheme claim', [
   (DB, 'the sample that set none answered only to `exp+<slug>`', 'gone'),
   (DB, 'Read what a build registers', 'gone'),
   (DB, 'on those two app-specific schemes and on no other', 'new'),
   (DB, 'declared `exp+<slug>` and no scheme of its own', 'new'),
   (DB, '`expo-dev-launcher` for both samples', 'new'),
   (DB, '`https` for every sample, release builds included', 'new'),
   (DB, 'No launch link was sent on either of those', 'new'),
   (DB, 'Read what a build declares', 'new'),
 ]),
]
for title, rows in POINTS:
    print(f'\n  -- point {title}')
    for f, phrase, expect in rows:
        a, b = where(show(REV, f), phrase), where(show(HEAD, f), phrase)
        got = 'gone' if (a and not b) else 'new' if (b and not a) else 'kept' if (a and b) else 'on neither'
        short = f.replace(NEW + '/', '').replace('skills/android-emulator-harness/', 'harness ')
        check(got == expect, f'{short} | {phrase!r} | reviewed {fmt(a)} | head {fmt(b)} | {got} (expected {expect})')
dbh, dbr = show(HEAD, DB), show(REV, DB)
print('\n  -- point 1, by position')
for ln, kd in where(dbr, 'reverse --remove-all'):
    print(f'    reviewed line {ln} ({kd}) under {heading_of(dbr, ln)!r}: {dbr.splitlines()[ln - 1].strip()[:110]}')
for ln, kd in where(dbh, 'reverse --remove-all'):
    print(f'    head line {ln} ({kd}) under {heading_of(dbh, ln)!r}: {dbh.splitlines()[ln - 1].strip()[:110]}')
check(not [1 for ln, kd in where(dbh, 'reverse --remove-all') if kd == 'code'], '`reverse --remove-all` is inside no fenced block of development-builds.md at the head')
check(any(kd == 'code' and heading_of(dbr, ln) == '## Reach Metro from the emulator' for ln, kd in where(dbr, 'reverse --remove-all')), 'at the reviewed commit it was inside a fenced block under "## Reach Metro from the emulator"')
w = where(dbh, '"$ADB" reverse --remove tcp:<port>')
check(bool(w) and all(kd == 'code' and heading_of(dbh, ln) == '## When the session is over' for ln, kd in w), f'`"$ADB" reverse --remove tcp:<port>` is in a fenced block under "## When the session is over": {fmt(w)}')
hl = lambda name: next((i for i, l in enumerate(dbh.splitlines(), 1) if l.strip() == name), None)
print(f'    head heading lines: "## Reach Metro from the emulator" {hl("## Reach Metro from the emulator")}, "## Open it" {hl("## Open it")}, "## What a relaunch does" {hl("## What a relaunch does")}, "## When the session is over" {hl("## When the session is over")}, "## See also" {hl("## See also")}')
check(hl('## What a relaunch does') < hl('## When the session is over') < hl('## See also'), '"When the session is over" sits after "What a relaunch does" and before "See also"')
_, hb = regions(dbh)
setup = [b for b in hb if b['heading'] == '## Reach Metro from the emulator']
print('    fenced blocks under "## Reach Metro from the emulator" at the head:')
for b in setup:
    for l in b['body'].splitlines():
        print(f'        (line {b["line"]}) {l}')

# ---------------------------------------------------------------- D
section('D. fenced code blocks at the reviewed commit and at the head (sha256 of the block body, first 12 hex digits)')
print('   unchanged = a block with the same body at both commits; changed = same heading and language, other body;')
print('   removed and new = no counterpart under that heading. A walk at the reviewed commit ran the unchanged blocks as they still stand.')
tot = {'unchanged': 0, 'changed': 0, 'removed': 0, 'new': 0}
for f in (S, LK, DB, EG, KP, HARNESS):
    _, br = regions(show(REV, f)); _, bh = regions(show(HEAD, f))
    for b in br + bh:
        b['h'] = hashlib.sha256(b['body'].encode()).hexdigest()[:12]
    hr, hh = [b['h'] for b in br], [b['h'] for b in bh]
    only_r = [b for b in br if b['h'] not in hh]
    only_h = [b for b in bh if b['h'] not in hr]
    same = [(b, next(x for x in bh if x['h'] == b['h'])) for b in br if b['h'] in hh]
    changed = []
    for b in list(only_r):
        m = [x for x in only_h if x['heading'] == b['heading'] and x['lang'] == b['lang']]
        if m:
            changed.append((b, m[0])); only_r.remove(b); only_h.remove(m[0])
    print(f'\n  {f}: blocks reviewed {len(br)}, head {len(bh)}; unchanged {len(same)}, changed {len(changed)}, removed {len(only_r)}, new {len(only_h)}')
    tot['unchanged'] += len(same); tot['changed'] += len(changed); tot['removed'] += len(only_r); tot['new'] += len(only_h)
    for b, x in same:
        print(f'    unchanged  {b["h"]}  [{b["lang"]}] reviewed line {b["line"]} -> head line {x["line"]}  {len(b["body"].splitlines())} lines  under {b["heading"]!r}')
    for b, x in changed:
        print(f'    changed    [{b["lang"]}] under {b["heading"]!r}: reviewed line {b["line"]} {b["h"]} -> head line {x["line"]} {x["h"]}')
        rl, hl_ = b['body'].splitlines(), x['body'].splitlines()
        for l in rl:
            if l not in hl_:
                print(f'        - {l}')
        for l in hl_:
            if l not in rl:
                print(f'        + {l}')
    for b in only_r:
        print(f'    removed    {b["h"]}  [{b["lang"]}] reviewed line {b["line"]} under {b["heading"]!r}')
    for b in only_h:
        print(f'    new        {b["h"]}  [{b["lang"]}] head line {b["line"]} under {b["heading"]!r}  {len(b["body"].splitlines())} lines')
        for l in b['body'].splitlines():
            print(f'        + {l}')
print(f'\n  totals over the six files: {tot}')

# ---------------------------------------------------------------- E
section('E. the pinned transcripts (read from the locker commit) beside the revised text')
def ev(name):
    t = show(LOCKER, EV + name)
    if t is None:
        raise SystemExit(f'{EV}{name} is not at the locker commit')
    print(f'  read {EV}{name} at {LOCKER[:12]}: {len(t.splitlines())} lines, sha256 {hashlib.sha256(t.encode()).hexdigest()[:16]}')
    return t
probe = ev('relaunch-probe.txt')
for l in probe.splitlines()[:3]:
    print('      ' + l[:200])
print('  The probe script prints one state line per change over ten one-second reads after the bundle line, so a single "+ 1 s" line is a state that held for the ten reads.')
scen, cur = {}, None
for l in probe.splitlines():
    m = re.match(r'## (S\d+b?): (.*)', l)
    if m:
        cur = m.group(1); scen[cur] = {'title': m.group(2), 'prior': [], 'reads': [], 'front': [], 'other': []}
        continue
    if cur is None:
        continue
    st = re.search(r'onboarding=(\d) menu=(\d) tools=(\d) first-screen=(\d)', l)
    if st and re.search(r'\+\s*\d+ s', l):
        scen[cur]['reads'].append(tuple(int(x) for x in st.groups()))
    elif st:
        scen[cur]['prior'].append(tuple(int(x) for x in st.groups()))
    elif 'bundle line arrived' in l:
        scen[cur]['front'].append(l.strip())
    elif l.strip() and 'relaunch:' not in l:
        scen[cur]['other'].append(l.strip())
def tup(t):
    return 'onboarding=%d menu=%d tools=%d first-screen=%d' % t
def counts(lst):
    out = {}
    for t in lst:
        out[t] = out.get(t, 0) + 1
    return '; '.join(f'{tup(t)} in {n} of {len(lst)}' for t, n in out.items()) or 'none printed'
print('\n  scenario | prior-state reads (before the relaunch) | reads at the relaunch | front activity lines')
for k, v in scen.items():
    print(f'    {k}: {v["title"]}')
    print(f'        prior: {counts(v["prior"])}')
    print(f'        relaunch: {counts(v["reads"])}')
    print(f'        {"; ".join(sorted(set(v["front"])))}  ({len(v["front"])} relaunches)')
    for o in v['other']:
        print(f'        {o}')
# the table at the head
m = re.search(r'(?m)^  \| Before the relaunch \| Over the project at the relaunch \|\n  \|[-| ]+\|\n((?:  \|.*\|\n)+)', dbh)
trows = [[c.strip() for c in l.strip().strip('|').split('|')] for l in m.group(1).splitlines()] if m else []
print(f'\n  the table under "What a relaunch does" at the head: {len(trows)} rows, starting at line {dbh.count(chr(10), 0, m.start()) + 1 if m else None}')
MAP = ['S1', 'S1b', 'S2', 'S3', 'S4']
print('  Row order against scenario order (S1, S1b, S2, S3, S4) is paired by reading the two descriptions; the verdict is computed by the rule printed with each row.')
def rule(cell):
    c = cell.lower()
    if 'onboarding and the menu' in c:
        return 'onboarding=1 and menu=1 at every relaunch', lambda t: t[0] == 1 and t[1] == 1
    if c.startswith('nothing') and 'tools button' in c:
        return 'onboarding=0, menu=0, tools=1, first-screen=1 at every relaunch', lambda t: t == (0, 0, 1, 1)
    if 'developer menu' in c and 'nodes absent' in c:
        return 'onboarding=0, menu=1, first-screen=0 at every relaunch', lambda t: t[0] == 0 and t[1] == 1 and t[3] == 0
    return None, None
def prior_rule(i):
    return [
        ('neither shown before: prior onboarding=0 and menu=0', lambda t: t[0] == 0 and t[1] == 0),
        ('prior state is the relaunch of S1 (menu up); no separate prior read is printed', None),
        ('onboarding left up before: prior onboarding=1', lambda t: t[0] == 1),
        ('cleared before: prior onboarding=0 and menu=0', lambda t: t[0] == 0 and t[1] == 0),
        ('the link showed the menu and no onboarding: prior onboarding=0 and menu=1', lambda t: t[0] == 0 and t[1] == 1),
    ][i]
check(len(trows) == 5, f'the table has five rows: {len(trows)}')
for i, row in enumerate(trows[:5]):
    sc = scen.get(MAP[i], {'reads': [], 'prior': [], 'title': '?'})
    desc, fn = rule(row[1])
    pdesc, pfn = prior_rule(i)
    print(f'\n    row {i + 1}: {row[0]}  ->  {row[1]}')
    print(f'        scenario {MAP[i]}: {sc["title"]}')
    print(f'        prior reads: {counts(sc["prior"])}   rule: {pdesc}')
    print(f'        relaunch reads: {counts(sc["reads"])}   rule: {desc}')
    if pfn is not None:
        check(bool(sc['prior']) and all(pfn(t) for t in sc['prior']), f'row {i + 1} prior state holds in {sum(pfn(t) for t in sc["prior"])} of {len(sc["prior"])} trials of {MAP[i]}')
    else:
        last = scen['S1']['reads'][-1] if scen.get('S1', {}).get('reads') else None
        print(f'        the state S1b started from is the last S1 relaunch read: {tup(last) if last else None}')
    check(fn is not None and bool(sc['reads']) and all(fn(t) for t in sc['reads']), f'row {i + 1} result holds in {sum(fn(t) for t in sc["reads"]) if fn else 0} of {len(sc["reads"])} relaunches of {MAP[i]}')
print('\n  sentences beside the table, and the scenario lines they rest on (read by eye; the lines are printed so a reader can do the same):')
def quote(f, phrase, n=3):
    t = show(HEAD, f); w = where(t, phrase)
    if not w:
        print(f'      [{f.replace(NEW + "/", "")}] phrase not found: {phrase!r}'); return
    ln = w[0][0]
    for j in range(ln, min(ln + n, len(t.splitlines()) + 1)):
        print(f'      {f.replace(NEW + "/references/", "")}:{j}: {t.splitlines()[j - 1].strip()}')
print('    (a) the launchApp bullet:')
quote(DB, '`launchApp` in a flow is the first case', 3)
print(f'        S6 (state S1, plain launchApp): {counts(scen["S6"]["reads"])};  S7 (onboarding never dismissed, plain launchApp): {counts(scen["S7"]["reads"])}')
la = len(re.findall(r'(?m)^   Launch app ', probe))
print(f'        `Launch app` lines in the probe transcript: {la} (S6 and S7). No scenario runs launchApp a second time in a row, so "run again it reloaded the project with nothing over it" has no line in this transcript; S1b is the same step done with the launcher intent.')
check(all(t[1] == 1 and t[3] == 0 for t in scen['S6']['reads']) and bool(scen['S6']['reads']), 'S6: a plain launchApp from the first row\'s state shows the menu and no first screen')
print('    (b) known-prompts.md, "whether the menu had been closed or left open", and "An onboarding left up came back":')
quote(KP, 'Once the menu had been shown with no onboarding left over', 4)
print(f'        left open: S1b starts from the S1 relaunch (menu=1, not closed): {counts(scen["S1b"]["reads"])}')
print(f'        closed with Back: S3 {counts(scen["S3"]["reads"])}; S4 {counts(scen["S4"]["reads"])}')
print(f'        onboarding left up: S2 {counts(scen["S2"]["reads"])}; S7 {counts(scen["S7"]["reads"])}')
print('    (c) known-prompts.md, "at a link without `__expo_disable_auto_launch=1`":')
print(f'        S4 after the link (only __expo_disable_onboarding=1): {counts(scen["S4"]["prior"])}; S2 after the link (no parameters): {counts(scen["S2"]["prior"])}')
print('    (d) development-builds.md, "A link that carries the three automation parameters showed neither.":')
print(f'        S1 after the link: {counts(scen["S1"]["prior"])}')
check(all(t[0] == 0 and t[1] == 0 for t in scen['S1']['prior']), 'S1: after the link with all three parameters, onboarding=0 and menu=0 in every trial')
print('    (e) not in any row: S5, a first start with no link after pm clear:')
print(f'        {"; ".join(scen["S5"]["front"])}; {counts(scen["S5"]["reads"])}')

# schemes
print()
apk = ev('apk-reads.txt')
samples = re.findall(r'(?m)^[0-9a-f]{64}  (\S+\.apk)$', apk)
sch, cur = {}, None
insec = False
for l in apk.splitlines():
    if l.startswith('## Schemes each build registers'):
        insec = True; continue
    if insec and l.startswith('## '):
        break
    if insec:
        m = re.match(r'(\S+\.apk)$', l.strip())
        if m:
            cur = m.group(1); sch[cur] = []
        m = re.search(r'android:scheme\(0x[0-9a-f]+\)="([^"]+)"', l)
        if m and cur:
            sch[cur].append(m.group(1))
print(f'  sample APKs listed with a sha256: {samples}')
print('  android:scheme values per APK, from the "Schemes each build registers" part:')
for a in samples:
    print(f'      {a}: {sorted(sch[a]) if a in sch else "NO scheme read in the transcript"}')
dev = [a for a in sch if 'expo-dev-launcher' in sch[a]]
check(sorted(dev) == ['dev-debug.apk', 'noscheme-debug.apk'], f'`expo-dev-launcher` is printed for both development builds and for no other APK: {sorted(dev)}')
check(all('https' in v for v in sch.values()) and bool(sch), f'`https` is printed for every APK whose schemes were read ({len(sch)} of the {len(samples)} sample APKs)')
noread = [a for a in samples if a not in sch]
print(f'  NOTE  sample APKs with no scheme read: {noread}; "every sample" in the text covers the {len(sch)} that were read')
rel = [a for a in sch if 'release' in a]
check(bool(rel) and all('https' in sch[a] for a in rel), f'release builds are among them: {rel}')
check(sorted(sch.get('noscheme-debug.apk', [])) == ['exp+sample-noscheme', 'expo-dev-launcher', 'https'], f'the sample that set no scheme declares exp+<slug>, expo-dev-launcher, and https, and nothing else: {sorted(sch.get("noscheme-debug.apk", []))}')
check({'exp+sample-dev', 'sampleapp'} <= set(sch.get('dev-debug.apk', [])), f'the sample that set a scheme declares exp+<slug> and its own scheme: {sorted(sch.get("dev-debug.apk", []))}')

print()
ll = ev('launch-link.txt')
lines = ll.splitlines()
sent = {}
for i, l in enumerate(lines):
    if not (l.startswith('$ ') and 'am start' in l):
        continue
    m = re.search(r'-d [\'"]([A-Za-z0-9+.-]+)://', l)
    if not m:
        continue
    nxt = ' '.join(lines[i + 1:i + 5])
    out = 'unable to resolve' if 'unable to resolve Intent' in nxt else 'started'
    sent.setdefault(m.group(1), []).append((i + 1, out))
print('  `am start` lines that carry a link, by scheme (line numbers, and whether the next lines say the intent could not be resolved):')
for s, v in sorted(sent.items()):
    print(f'      {s}://  {len(v)} sent: ' + ', '.join(f'line {ln} {o}' for ln, o in v))
check(not ({'expo-dev-launcher', 'https', 'http'} & set(sent)), 'no link was sent on expo-dev-launcher or https in launch-link.txt')
started = sorted(s for s, v in sent.items() if any(o == 'started' for _, o in v))
check(started == ['exp+sample-dev', 'sampleapp'], f'the schemes on which a link started an activity: {started}')
notres = sorted(s for s, v in sent.items() if all(o == 'unable to resolve' for _, o in v))
print(f'  NOTE  links were also sent on {notres}, which nothing registers; `am start` answered "unable to resolve Intent" for each. "on no other" in the text is about links that opened.')
print('  the same scan over every 00293 .txt transcript at the locker commit (schemes after `-d` on am start lines, and after openLink):')
allsch = {}
for name in [l for l in git('ls-tree', '--name-only', LOCKER, 'evidence/').splitlines() if '/00293-' in l and l.endswith('.txt')]:
    t = show(LOCKER, name) or ''
    for m in re.finditer(r'(?m)^.*(?:am start.*-d [\'"]?|openLink:? [\'"]?)([A-Za-z0-9+.-]+)://', t):
        allsch.setdefault(m.group(1), set()).add(name.replace(EV, ''))
for s in sorted(allsch):
    print(f'      {s}://  in {len(allsch[s])} transcripts: {sorted(allsch[s])}')
check(not ({'expo-dev-launcher', 'https', 'exp+sample-noscheme'} & set(allsch)), 'no transcript sent a link on expo-dev-launcher, https, or the no-scheme sample\'s exp+sample-noscheme')
print('  NOTE  no link was opened on the no-scheme sample at all; the text says that sample "declared" its scheme, which is what the manifest read shows.')

print(f'\n== tally: {tally["PASS"]} PASS, {tally["FAIL"]} FAIL')
for x in fails:
    print('  FAIL  ' + x)
PY
