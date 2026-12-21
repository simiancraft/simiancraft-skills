#!/usr/bin/env python3
# Revision check, second version: what moved between the commit reviewed second and the head, which fenced
# blocks are the same bytes at three commits (the commit reviewed first, the commit reviewed second, the head),
# and where the phrases of the second review's first point sit. Reads every file with git; never the working tree.
# usage (from the repository root): python3 -I 00293-2026-12-21-revision-check-v2.py <main> <reviewed first> <reviewed second> <head>
import sys, re, subprocess, hashlib, datetime
MAIN, R1, R2, HEAD = sys.argv[1:5]
NEW = 'skills/expo-android-emulator'
KP = NEW + '/references/known-prompts.md'; DB = NEW + '/references/development-builds.md'
HARNESS = 'skills/android-emulator-harness/SKILL.md'
DOCS = [NEW + '/SKILL.md', NEW + '/references/launch-kinds.md', DB, NEW + '/references/expo-go.md', KP, HARNESS]
tally = {'PASS': 0, 'FAIL': 0}
def git(*a):
    r = subprocess.run(['git', *a], capture_output=True, text=True)
    if r.returncode != 0: raise SystemExit(f'git {a} failed: {r.stderr}')
    return r.stdout
def check(ok, label):
    tally['PASS' if ok else 'FAIL'] += 1; print(f"  {'PASS' if ok else 'FAIL'}  {label}")
def show(c, p): return git('show', f'{c}:{p}')
def blocks(text):
    out, head, inb, body, lang, start = [], '(top)', False, [], '', 0
    for n, l in enumerate(text.split('\n'), 1):
        if not inb and l.startswith('## '): head = l
        if re.match(r'^ *```', l):
            if inb:
                out.append({'heading': head, 'lang': lang, 'line': start, 'first': (body[0] if body else '').strip(), 'h': hashlib.sha256('\n'.join(body).encode()).hexdigest()[:12]}); inb = False
            else:
                inb, body, lang, start = True, [], l.strip().strip('`'), n
            continue
        if inb: body.append(l)
    return out
def where(text, phrase):
    flat = []
    for n, l in enumerate(text.split('\n'), 1):
        if phrase in l: flat.append(n)
    if not flat:  # the phrase may wrap across two lines
        ls = text.split('\n')
        for n in range(len(ls) - 1):
            if phrase in (ls[n].rstrip() + ' ' + ls[n + 1].lstrip()): flat.append(n + 1)
    return flat
print('# Revision check, second version; every file is read from the named commits with git, not from the working tree.')
print(f'# main {MAIN}\n# reviewed first {R1}\n# reviewed second {R2}\n# head {HEAD}')
print(f"# {datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%MZ')}  {git('--version').strip()}  python {sys.version.split()[0]}")
print('# Phrase checks in part C show presence or absence of fixed words; they do not show that a sentence is true.')

print('\n== A. the commits')
parents = git('rev-list', '--parents', '-n', '1', HEAD).split()[1:]
print(f'  parents of the head: {parents}')
check(parents == [git('rev-parse', R2).strip()], 'the head has one parent, the commit reviewed second')
check(subprocess.run(['git', 'merge-base', '--is-ancestor', MAIN, HEAD]).returncode == 0, 'main is an ancestor of the head')
ns = [l.split('\t') for l in git('diff', '--numstat', R2, HEAD).strip().split('\n')]
for a, d, f in ns: print(f'  {a:>3} added {d:>3} removed  {f}')
print(f'  in all: {len(ns)} files, {sum(int(a) for a, _, _ in ns)} added, {sum(int(d) for _, d, _ in ns)} removed')
check(sorted(f for _, _, f in ns) == sorted([KP, DB, HARNESS]), 'the commit changes three files: known-prompts.md, development-builds.md, and the harness SKILL.md')
check(all(f.endswith('.md') for _, _, f in ns), 'every changed file is Markdown')
change = git('diff', '--name-only', MAIN, HEAD).split()
print(f'  files that differ between main and the head: {len(change)}')
same = [f for f in change if git('rev-parse', f'{R2}:{f}') == git('rev-parse', f'{HEAD}:{f}')]
for f in change: print(f"    {'same blob as at the commit reviewed second' if f in same else 'CHANGED by the head commit'}  {f}")
check(len(change) == 10 and len(same) == 7, 'of the ten files of the change, seven are the same blobs at the commit reviewed second and at the head')

print('\n== B. fenced code blocks (sha256 of the block body, first 12 hex digits)')
tot = {}
for f in DOCS:
    b1, b2, bh = blocks(show(R1, f)) if subprocess.run(['git', 'cat-file', '-e', f'{R1}:{f}']).returncode == 0 else [], blocks(show(R2, f)), blocks(show(HEAD, f))
    h1, h2 = [b['h'] for b in b1], [b['h'] for b in b2]
    print(f'  {f}: {len(b1)} blocks at the commit reviewed first, {len(b2)} at the commit reviewed second, {len(bh)} at the head')
    for b in bh:
        tag = ('same at all three' if b['h'] in h1 and b['h'] in h2 else 'same as at the commit reviewed second; not at the first' if b['h'] in h2 else 'same as at the commit reviewed first; not at the second' if b['h'] in h1 else 'NOT at either reviewed commit')
        tot[tag] = tot.get(tag, 0) + 1
        print(f"    {b['h']}  line {b['line']:>3}  {b['lang'] or '(none)':<5} {b['heading'][:44]:<44} | {b['first'][:50]:<50} | {tag}")
    for b in b2:
        if b['h'] not in [x['h'] for x in bh]:
            tot['at the commit reviewed second, gone at the head'] = tot.get('at the commit reviewed second, gone at the head', 0) + 1
            print(f"    {b['h']}  (was line {b['line']}) {b['lang'] or '(none)':<5} {b['heading'][:44]:<44} | {b['first'][:50]:<50} | at the commit reviewed second, GONE at the head")
print('  totals over the six files:')
for k, v in sorted(tot.items()): print(f'    {v:>2}  {k}')
kb2, kbh = blocks(show(R2, KP)), blocks(show(HEAD, KP))
sec = '## Check before dismissing'
s2, sh = [b for b in kb2 if b['heading'] == sec], [b for b in kbh if b['heading'] == sec]
check(len(s2) == 1 and len(sh) == 3, f'"Check before dismissing" had one fenced block at the commit reviewed second and has three at the head ({len(s2)}, {len(sh)})')
check([b['lang'] for b in sh] == ['yaml', 'yaml', 'bash'], 'the three are yaml, yaml, bash, in that order')
body = lambda c, n: [l for l in subprocess.run(['awk', '-v', 'h=' + sec, '-v', f'n={n}', '$0==h{on=1;next} on&&/^## /{on=0} on&&/^ *```/{if(inb){inb=0;if(k==n)exit}else{inb=1;k++};next} on&&inb&&k==n{print}'], input=show(c, KP), capture_output=True, text=True).stdout.split('\n') if l]
old, b1_, b2_, b3_ = body(R2, 1), body(HEAD, 1), body(HEAD, 2), body(HEAD, 3)
check(b1_ == ['appId: com.example.app', '---', '- launchApp'], 'block 1 (launch.yaml) is the appId, the separator, and launchApp only')
check('- launchApp' not in b2_ and b2_[:2] == ['appId: com.example.app', '---'], 'block 2 (checks.yaml) has no launchApp')
check(b1_ + b2_[2:] == old, 'block 1 followed by the steps of block 2 is, line for line, the one flow printed at the commit reviewed second')
check(sum('"$MAESTRO" test' in l for l in b3_) == 2 and b3_.index('"$MAESTRO" test launch.yaml') < b3_.index('"$MAESTRO" test checks.yaml'), 'block 3 runs launch.yaml, then checks.yaml')
check(any('|| exit 1' in l for l in b3_) and [i for i, l in enumerate(b3_) if '|| exit 1' in l][0] < b3_.index('"$MAESTRO" test checks.yaml'), 'block 3 exits 1 before checks.yaml when the count did not rise')
print('  block 3 at the head:'); [print('    | ' + l) for l in b3_]

print('\n== C. phrases of the review point (line numbers; none = on no line)')
kp2, kph, db2, dbh, hs2, hsh = show(R2, KP), show(HEAD, KP), show(R2, DB), show(HEAD, DB), show(R2, HARNESS), show(HEAD, HARNESS)
for name, a, b, phrase, want in [
    ('known-prompts.md', kp2, kph, 'slower bundle was not walked', 'gone'),
    ('known-prompts.md', kp2, kph, 'That flow has no bundle wait', 'gone'),
    ('known-prompts.md', kp2, kph, '14 to 307 ms', 'gone'),
    ('known-prompts.md', kp2, kph, 'so the sequence is two flows with the wait between them', 'new'),
    ('known-prompts.md', kp2, kph, 'that one flow failed in all four runs', 'new'),
    ('known-prompts.md', kp2, kph, 'passed in all six runs, two each at 0, 8, and 20 seconds', 'new'),
    ('known-prompts.md', kp2, kph, 'Delays between 0 and 8 seconds were not tried', 'new'),
    ('known-prompts.md', kp2, kph, 'If no new line comes, the sequence stops before the checks', 'new'),
    ('known-prompts.md', kp2, kph, 'held back 0, 8, and 20 seconds by a relay in front of Metro', 'new'),
    ('known-prompts.md', kp2, kph, 'The onboarding comes first', 'both'),
    ('known-prompts.md', kp2, kph, 'pick a label your own app does not use', 'both'),
    ('development-builds.md', db2, dbh, 'Where a flow does restart the app, check for the', 'gone'),
    ('development-builds.md', db2, dbh, 'Where a run does restart the app, wait for the bundle, check for the', 'new'),
    ('harness SKILL.md', hs2, hsh, 'A flow that does restart a development build checks for either', 'gone'),
    ('harness SKILL.md', hs2, hsh, 'A run that does restart a development build waits for the bundle, checks for either', 'new'),
    ('harness SKILL.md', hs2, hsh, 'adb shell input keyevent 82', 'both'),
]:
    wa, wb = where(a, phrase), where(b, phrase)
    got = 'both' if wa and wb else 'gone' if wa else 'new' if wb else 'neither'
    check(got == want, f"{name} | '{phrase}' | reviewed second: {wa or 'none'} | head: {wb or 'none'} | {got} (expected {want})")

print('\n== D. the added lines')
added = [l[1:] for l in git('diff', '-U0', R2, HEAD).split('\n') if l.startswith('+') and not l.startswith('+++')]
print(f'  added lines: {len(added)}')
check(not [l for l in added if '\u2014' in l or '\u2013' in l], 'no added line carries an em dash or an en dash')
check(not [l for l in added if re.search(r'sample-?dev|sampledev|46[0-9]{3}', l)], 'no added line names the sample or a port of the walks')
for ref, target in [('`development-builds.md`, "Readiness"', DB), ('`known-prompts.md`, "Check before', KP)]:
    hits = [l for l in added if ref in l]
    print(f'  added lines that carry {ref}: {len(hits)}')
check('## Readiness' in dbh.split('\n'), 'the section the new text points to, "Readiness" in development-builds.md, is a heading at the head')
check(sec in kph.split('\n'), '"Check before dismissing" is a heading of known-prompts.md at the head')
print(f"\n== tally: {tally['PASS']} PASS, {tally['FAIL']} FAIL")
