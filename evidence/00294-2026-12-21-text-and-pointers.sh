#!/usr/bin/env bash
# Text and pointer checks for the android-emulator-flow-evidence change.
# usage: bash 00294-2026-12-21-text-and-pointers.sh <checkout> <base> <head>
# Reads both commits with git show / git ls-tree / git diff only; never the working tree.
set -u
CHECKOUT="${1:?checkout}"; BASE="${2:?base commit}"; HEAD_="${3:?head commit}"
cd "$CHECKOUT" || exit 2
echo "# Text and pointer checks; every file is read from the two commits with git, not from the working tree."
echo "# base $BASE  head $HEAD_  checkout printed as <checkout>"
echo "# $(date -u +%Y-%m-%dT%H:%M:%SZ)  $(git --version)  $(python3 -I --version 2>&1)  bash $BASH_VERSION"
echo
exec python3 -I - "$BASE" "$HEAD_" <<'PY'
import sys, re, subprocess, json
BASE, HEAD = sys.argv[1], sys.argv[2]
NEW = 'skills/android-emulator-flow-evidence'
HARNESS_DIR = 'skills/android-emulator-harness'
HARNESS = HARNESS_DIR + '/SKILL.md'
IOS = 'skills/ios-simulator-flow-evidence'
tally = {'PASS': 0, 'FAIL': 0}
fails = []

def git(*a):
    r = subprocess.run(['git', *a], capture_output=True, text=True)
    if r.returncode != 0:
        raise SystemExit(f'git {a} failed: {r.stderr}')
    return r.stdout

def show(commit, path):
    r = subprocess.run(['git', 'show', f'{commit}:{path}'], capture_output=True, text=True)
    return r.stdout if r.returncode == 0 else None

def exists(commit, path):
    return subprocess.run(['git', 'cat-file', '-e', f'{commit}:{path}'], capture_output=True).returncode == 0

def check(ok, label):
    k = 'PASS' if ok else 'FAIL'
    tally[k] += 1
    if not ok:
        fails.append(label)
    print(f'  {k}  {label}')

def note(s):
    print(f'  NOTE  {s}')

def section(t):
    print(f'\n== {t}')

def lines_with(text, pat, flags=0):
    return [(i, l) for i, l in enumerate(text.splitlines(), 1) if re.search(pat, l, flags)]

NEWFILES = ['SKILL.md', 'references/artifact-contract.md', 'references/flow-manifest.md',
            'references/screenshots.md', 'references/video.md']
T = {f: show(HEAD, f'{NEW}/{f}') for f in NEWFILES}
harness_head = show(HEAD, HARNESS)
harness_base = show(BASE, HARNESS)
readme = show(HEAD, 'README.md')

# ---------------------------------------------------------------- (a)
section('(a) extent of the change')
numstat = git('diff', '--numstat', BASE, HEAD)
print(numstat.rstrip())
changed = [l.split('\t')[2] for l in numstat.splitlines()]
added = sum(int(l.split('\t')[0]) for l in numstat.splitlines())
removed = sum(int(l.split('\t')[1]) for l in numstat.splitlines())
print(f'  files {len(changed)}  added {added}  removed {removed}')
expected = sorted(['README.md', HARNESS] + [f'{NEW}/{f}' for f in NEWFILES])
print('  status per path (git diff --name-status):')
for l in git('diff', '--name-status', BASE, HEAD).splitlines():
    print('    ' + l)
check(sorted(changed) == expected, 'the changed paths are exactly README.md, the harness SKILL.md, and the five new files')
for pat, label in ((r'^skills/ios-', 'no file under an ios-* skill changed'),
                   (r'^skills/android-emulator-mask-testing/', 'no file under android-emulator-mask-testing changed'),
                   (r'^skills/prove-work-on-github/', 'no file under prove-work-on-github changed'),
                   (r'^skills/android-emulator-harness/references/', 'no harness reference file changed')):
    hits = [c for c in changed if re.search(pat, c)]
    check(not hits, f'{label} (hits: {hits})')
for f in NEWFILES:
    check(not exists(BASE, f'{NEW}/{f}') and exists(HEAD, f'{NEW}/{f}'), f'{NEW}/{f} is absent at the base and present at the head')
hn = [l for l in numstat.splitlines() if l.endswith('\t' + HARNESS)][0].split('\t')
print(f'  harness SKILL.md numstat: added {hn[0]} removed {hn[1]}')
check(hn[1] == '0', 'the harness SKILL.md diff removes no line')
hd = git('diff', '-U0', BASE, HEAD, '--', HARNESS)
print('  harness SKILL.md hunk headers and added lines:')
for l in hd.splitlines():
    if l.startswith('@@') or (l.startswith('+') and not l.startswith('+++')):
        print('    ' + l)
for name in ('android-emulator-mask-testing',):
    b = len(re.findall(re.escape(name), harness_base)); h = len(re.findall(re.escape(name), harness_head))
    print(f'  mentions of {name} in the harness SKILL.md: base {b}  head {h}')
    check(b == h and b > 0, f'the harness still names {name} as often as at the base')
bh = [l for l in harness_base.splitlines() if l.startswith('#')]
hh = [l for l in harness_head.splitlines() if l.startswith('#')]
check(bh == hh, f'the harness SKILL.md has the same {len(hh)} headings at the base and the head')

# ---------------------------------------------------------------- (b)
section('(b) README')
rl = readme.splitlines()
wih = [i for i, l in enumerate(rl, 1) if re.match(r"#+ .*What's in here", l)]
print(f"  headings matching \"What's in here\": {[(i, rl[i-1]) for i in wih]}")
andr = [i for i, l in enumerate(rl, 1) if l.strip() == '#### Android']
print(f'  "#### Android" heading lines: {andr}')
bullet = [i for i, l in enumerate(rl, 1) if 'android-emulator-flow-evidence' in l]
print(f'  README lines naming android-emulator-flow-evidence: {bullet}')
for i in bullet:
    print(f'    {i}: {rl[i-1]}')
nexth = None
if andr:
    for i in range(andr[0] + 1, len(rl) + 1):
        if rl[i-1].startswith('#'):
            nexth = i; break
    print(f'  next heading after "#### Android": line {nexth}: {rl[nexth-1] if nexth else None}')
    print('  the list under "#### Android" at the head:')
    for i in range(andr[0] + 1, nexth):
        if rl[i-1].startswith('- '):
            print(f'    {i}: {rl[i-1][:90]}...')
check(len(bullet) == 1 and len(andr) == 1 and nexth and andr[0] < bullet[0] < nexth, 'the one new bullet sits between "#### Android" and the next heading')
check(bool(wih) and bool(andr) and wih[0] < andr[0], '"#### Android" comes after the "What\'s in here" heading')
later_h2 = [i for i, l in enumerate(rl, 1) if l.startswith('## ') and wih and i > wih[0]]
if later_h2 and andr:
    print(f'  next "## " heading after "What\'s in here": line {later_h2[0]}: {rl[later_h2[0]-1]}')
    check(andr[0] < later_h2[0], '"#### Android" is inside the "What\'s in here" section')
m = re.search(r'\[`android-emulator-flow-evidence`\]\(([^)]+)\)', readme)
target = m.group(1) if m else None
print(f'  link target of the bullet: {target}')
check(target == f'{NEW}/SKILL.md' and exists(HEAD, target), 'the link target is skills/android-emulator-flow-evidence/SKILL.md and exists at the head')
badge_h = re.search(r'badge/skills-(\d+)-', readme).group(1)
badge_b = re.search(r'badge/skills-(\d+)-', show(BASE, 'README.md')).group(1)
n_head = len(git('ls-tree', '--name-only', f'{HEAD}:skills').split())
n_base = len(git('ls-tree', '--name-only', f'{BASE}:skills').split())
n_head_skillmd = sum(1 for d in git('ls-tree', '--name-only', f'{HEAD}:skills').split() if exists(HEAD, f'skills/{d}/SKILL.md'))
print(f'  skills badge: base {badge_b}  head {badge_h};  entries under skills/: base {n_base}  head {n_head};  of those with a SKILL.md at the head: {n_head_skillmd}')
check(int(badge_h) == n_head, 'the skills badge at the head equals the number of entries under skills/ at the head')
ab = re.search(r'badge/agents-(\d+)-', show(BASE, 'README.md')).group(1); ah = re.search(r'badge/agents-(\d+)-', readme).group(1)
print(f'  agents badge: base {ab}  head {ah}')
check(ab == ah, 'the agents badge is unchanged')
rn = [l for l in numstat.splitlines() if l.endswith('\tREADME.md')][0].split('\t')
print(f'  README.md numstat: added {rn[0]} removed {rn[1]}')
arc = lines_with(readme, r'Extract evidence')
for i, l in arc:
    print(f'  README "The arc" row, line {i}: {l}')
    note(f'this row {"names" if "android-emulator-flow-evidence" in l else "does not name"} android-emulator-flow-evidence')

# ---------------------------------------------------------------- (c)
section('(c) both directions against the skill names')
def fm_name(t):
    fm = re.match(r'(?s)---\n(.*?)\n---\n', t).group(1)
    return re.search(r'(?m)^name:\s*(\S+)', fm).group(1)
n_new = fm_name(T['SKILL.md']); n_har = fm_name(harness_head)
print(f'  front matter name: of {NEW}/SKILL.md: {n_new}')
print(f'  front matter name: of {HARNESS}: {n_har}')
check(n_new == NEW.split('/')[1], 'the new skill\'s name: equals its directory name')
check(n_har == HARNESS_DIR.split('/')[1], 'the harness\'s name: equals its directory name')
hl = lines_with(harness_head, r'android-emulator-flow-evidence')
print(f'  harness SKILL.md lines naming android-emulator-flow-evidence at the head: {[i for i, _ in hl]} (at the base: {len(lines_with(harness_base, "android-emulator-flow-evidence"))})')
check(len(hl) >= 1, 'the harness SKILL.md names android-emulator-flow-evidence')
for f in NEWFILES:
    ls_ = lines_with(T[f], r'android-emulator-harness')
    print(f'  {f}: lines naming android-emulator-harness: {[i for i, _ in ls_]}')
    if f == 'SKILL.md':
        check(len(ls_) >= 1, f'{f} names android-emulator-harness')
    elif ls_:
        check(True, f'{f} names android-emulator-harness')
    else:
        note(f'{f} does not name android-emulator-harness (the link back is carried by SKILL.md and the other references)')

# ---------------------------------------------------------------- (d)
section('(d) every pointer in the five new files resolves at the head')
skill_dirs = git('ls-tree', '--name-only', f'{HEAD}:skills').split()
for f in NEWFILES:
    body = T[f]
    here = f'{NEW}/' + ('references/' if f.startswith('references/') else '')
    # 1. harness reference pointers: **android-emulator-harness**\n?`references/x.md`
    for m in re.finditer(r'\*\*([a-z0-9-]+)\*\*\s+`(references/[a-z0-9-]+\.md)`', body):
        p = f'skills/{m.group(1)}/{m.group(2)}'
        check(exists(HEAD, p), f'{f}:{body.count(chr(10), 0, m.start())+1} **{m.group(1)}** `{m.group(2)}` -> {p}')
    # 2. own pointers in backticks: `references/x.md` (not preceded by a bold skill name) and bare `x.md`
    stripped = re.sub(r'\*\*[a-z0-9-]+\*\*\s+`references/[a-z0-9-]+\.md`', '', body)
    own = sorted(set(re.findall(r'`((?:references/)?[A-Za-z0-9-]+\.md)`', stripped)))
    for o in own:
        if f == 'SKILL.md':
            p = f'{NEW}/{o}'
        else:
            p = f'{NEW}/{o}' if o in ('SKILL.md',) or o.startswith('references/') else f'{NEW}/references/{o}'
        if exists(HEAD, p):
            check(True, f'{f}: `{o}` -> {p}')
        else:
            # not a file of this skill: resolve through a bold skill name earlier on the same line
            via = []
            for m2 in re.finditer(re.escape(f'`{o}`'), body):
                para = body[body.rfind('\n\n', 0, m2.start()) + 2:m2.start()]
                para = para[para.rfind('\n- ') + 1:] if '\n- ' in para else para
                names = re.findall(r'\*\*([a-z0-9]+(?:-[a-z0-9]+)+)\*\*', para)
                via.append((body.count('\n', 0, m2.start()) + 1, names[-1] if names else None))
            ok = bool(via) and all(v and exists(HEAD, f'skills/{v}/{o}') for _, v in via)
            check(ok, f'{f}: `{o}` is not a file of this skill; on line(s) {[i for i, _ in via]} the nearest bold name before it in the same paragraph or bullet is {sorted(set(str(v) for _, v in via))}, and skills/<that name>/{o} exists')
    # 3. bold skill names
    bold = sorted(set(re.findall(r'\*\*([a-z0-9]+(?:-[a-z0-9]+)+)\*\*', body)))
    for b in bold:
        if b in skill_dirs or re.search(r'-(harness|evidence|github|optimization|testing|simulator)$', b):
            check(exists(HEAD, f'skills/{b}/SKILL.md'), f'{f}: **{b}** -> skills/{b}/SKILL.md')
        else:
            note(f'{f}: bold term **{b}** is not a skill directory; not treated as a skill name')
    # 4. any other path-like mention of another file
    for m in re.finditer(r'(?<![`/\w])((?:references/)?[a-z0-9-]+\.md)(?![`\w])', re.sub(r'(?s)^---\n.*?\n---\n', '', body)):
        o = m.group(1)
        p = f'{NEW}/{o}' if (f == 'SKILL.md' or o.startswith('references/') or o == 'SKILL.md') else f'{NEW}/references/{o}'
        check(exists(HEAD, p), f'{f}: unquoted mention {o} -> {p}')
print('  front matter mentions of sibling files (sources: and summary: lines):')
for f in NEWFILES:
    fm = re.match(r'(?s)---\n(.*?)\n---\n', T[f]).group(1)
    for o in sorted(set(re.findall(r'[a-z0-9-]+\.md', fm))):
        p = f'{NEW}/references/{o}'
        check(exists(HEAD, p), f'{f} front matter: {o} -> {p}')

print('  step pointers into the harness loop:')
for f in NEWFILES:
    for i, l in lines_with(T[f], r'[Ss]tep [0-9]'):
        print(f'    {f}:{i}: {l.strip()}')
for i, l in lines_with(harness_head, r'step 5'):
    print(f'    {HARNESS}:{i}: {l.strip()}')
h4 = lines_with(harness_head, r'^## 4\.'); h5 = lines_with(harness_head, r'^## 5\.')
print(f'    harness headings: {h4} {h5}')
check(len(h4) == 1 and 'Drive' in h4[0][1], '"step 4 of its loop" lands on one "## 4." heading that is about driving')
check(len(h5) == 1 and 'Assert' in h5[0][1], '"step 5" / "Assert step" lands on one "## 5." heading named Assert')
sec5 = re.search(r'(?ms)^## 5\..*?(?=^## )', harness_head).group(0)
sc = lines_with(T['references/screenshots.md'], r'exec-out screencap')
print(f'    screenshots.md capture lines: {sc}')
print(f'    harness section 5 lines with screencap: {[l.strip() for l in sec5.splitlines() if "screencap" in l]}')
check('adb exec-out screencap -p' in sec5, 'harness section 5 carries `adb exec-out screencap -p`')
check(any('$ADB exec-out screencap -p >' in l for _, l in sc), 'screenshots.md captures with `$ADB exec-out screencap -p >`')
check('logcat' in sec5, 'harness section 5 carries the logcat gate the new skill points at')
loop = lines_with(harness_head, r'^## The loop')
print(f'    harness "The loop" heading: {loop}')
life = show(HEAD, f'{HARNESS_DIR}/references/lifecycle.md')
for flag in ('-gpu swiftshader_indirect', '-no-audio'):
    ls_ = lines_with(life, re.escape(flag))
    print(f'    lifecycle.md lines with {flag}: {[i for i, _ in ls_]}')
    check(len(ls_) >= 1, f'harness references/lifecycle.md carries {flag}')
pre = show(HEAD, f'{HARNESS_DIR}/references/prerequisites.md')
al = lines_with(pre, r'ADB=')
print(f'    prerequisites.md lines defining ADB: {[(i, l.strip()[:80]) for i, l in al]}')
check(len(al) >= 1, 'harness references/prerequisites.md defines $ADB in its variable block')
check(bool(lines_with(life, r'emulator-<port>|emulator-5554')), 'harness references/lifecycle.md carries the emulator-<port> serial flow-manifest.md points at')
eui = show(HEAD, f'{HARNESS_DIR}/references/emulator-ui.md')
print('  what harness references/emulator-ui.md says about the recorders (context lines):')
el = eui.splitlines()
shown = set()
for i, l in lines_with(eui, r'screenrecord'):
    for j in range(i, min(i + 3, len(el) + 1)):
        if j not in shown and not el[j-1].startswith('  - '):
            shown.add(j); print(f'    emulator-ui.md:{j}: {el[j-1]}')
print('  what references/video.md says about the time limit:')
for i, l in lines_with(T['references/video.md'], r'time limit|time-limit|180|three-minute'):
    print(f'    video.md:{i}: {l}')
three = [l for l in el if 'three' in l and 'minute' in l] or [el[i] for i, l in enumerate(el) if 'stops at three' in l]
m3 = re.search(r'stops at three\s+minutes at most', eui)
note(f'emulator-ui.md says "stops at three minutes at most": {bool(m3)}; video.md says the limit is removable with --time-limit 0 on API 34 and API 36: {bool(re.search(r"Set to 0 to remove", T["references/video.md"]))}. The two files differ on this point for those images.')
check(bool(re.search(r'emu screenrecord start <file>\.webm', eui)), 'emulator-ui.md covers the console recorder video.md points at (`$ADB emu screenrecord start <file>.webm`)')
check(bool(re.search(r'(toolbar|Extended controls)', eui)), 'emulator-ui.md covers the toolbar and Extended controls the new skill points at')

# ---------------------------------------------------------------- (e)
section('(e) house rules on added lines')
diff = git('diff', '-U0', BASE, HEAD)
addl = []
cur = None
for l in diff.splitlines():
    if l.startswith('+++ b/'):
        cur = l[6:]
    elif l.startswith('+') and not l.startswith('+++'):
        addl.append((cur, l[1:]))
print(f'  added lines: {len(addl)}')
em = [(f, l) for f, l in addl if '\u2014' in l]
en = [(f, l) for f, l in addl if '\u2013' in l]
print(f'  added lines with an em dash (U+2014): {len(em)};  with an en dash (U+2013): {len(en)}')
for f, l in em + en:
    print(f'    {f}: {l}')
check(len(em) == 0, 'no added line carries an em dash')
urls = {}
for f, l in addl:
    for u in re.findall(r'https?://[^\s)"\'>]+', l):
        urls.setdefault(u.rstrip('.,;'), set()).add(f.split('/')[-1])
other = []
for u in sorted(urls):
    host = re.match(r'https?://([^/]+)', u).group(1)
    ok = host in ('developer.android.com', 'jqlang.org', 'img.shields.io')
    if host not in ('developer.android.com', 'jqlang.org'):
        other.append(u)
    print(f'    {host}  {u}   in {sorted(urls[u])}')
real_other = [u for u in other if 'img.shields.io' not in u]
print(f'  URLs on hosts other than developer.android.com and jqlang.org: {other}')
check(not real_other, 'every URL on an added line is on developer.android.com or jqlang.org (the README badge on img.shields.io is the edited existing line)')
pats = [r'lifeguides', r'orisan', r'simiancraft', r'\bexpo\b', r'react[ -]native', r'\bcom\.[a-z]+\.[a-z]+']
hits = []
for f, l in addl:
    for p in pats:
        if re.search(p, l, re.I):
            hits.append((p, f, l))
print(f'  project-specific name hits on added lines: {len(hits)}')
for p, f, l in hits:
    print(f'    /{p}/  {f}: {l.strip()[:160]}')
nonreadme = [h for h in hits if h[1] != 'README.md']
check(not nonreadme, 'no added line outside README.md names a project, a framework, or a package id')
prior = []
for f, l in addl:
    if re.search(r'\b(blog|medium\.com|stackoverflow|gist|write-up|prior art|credit to|inspired by|based on [A-Z])', l, re.I):
        prior.append((f, l))
print(f'  added lines matching prior-art words (blog, stackoverflow, gist, write-up, prior art, credit to, inspired by): {len(prior)}')
for f, l in prior:
    print(f'    {f}: {l.strip()[:160]}')
print('  sources: entries of the five new files:')
for f in NEWFILES:
    fm = re.match(r'(?s)---\n(.*?)\n---\n', T[f]).group(1)
    src = re.search(r'(?ms)^sources:\n((?:  - .*\n?)+)', fm + '\n')
    for s in (src.group(1).rstrip().splitlines() if src else []):
        print(f'    {f}: {s.strip()[:150]}')

# ---------------------------------------------------------------- (f)
section('(f) the claim that layout and core fields match ios-simulator-flow-evidence')
ios_m = show(HEAD, f'{IOS}/references/flow-manifest.md'); ios_c = show(HEAD, f'{IOS}/references/artifact-contract.md')
check(ios_m is not None and ios_c is not None, 'the iOS skill has references/flow-manifest.md and references/artifact-contract.md at the head')
def first_json(t):
    return json.loads(re.search(r'(?s)```json\n(.*?)\n```', t).group(1))
def first_tree(t):
    return re.search(r'(?s)```\n(<flow-name>/.*?)\n```', t).group(1)
aj = first_json(T['references/flow-manifest.md']); ij = first_json(ios_m)
print(f'  Android manifest example: top-level keys {list(aj)};  step keys {list(aj["steps"][0])};  device keys {list(aj["device"])}')
print(f'  iOS manifest example:     top-level keys {list(ij)};  step keys {list(ij["steps"][0])};  device keys {list(ij["device"])}')
print('  Android bundle layout:')
for l in first_tree(T['references/artifact-contract.md']).splitlines(): print('    ' + l)
print('  iOS bundle layout:')
for l in first_tree(ios_c).splitlines(): print('    ' + l)
strip = lambda t: [re.sub(r'\s*#.*$', '', l).rstrip() for l in t.splitlines()]
check(strip(first_tree(T['references/artifact-contract.md'])) == strip(first_tree(ios_c)), 'the two layouts name the same directories and files (comments aside)')
check(list(aj) == list(ij), 'the two examples have the same top-level keys in the same order')
check(list(aj['steps'][0]) == list(ij['steps'][0]), 'the two examples have the same step keys in the same order')
print(f'  device keys shared: {sorted(set(aj["device"]) & set(ij["device"]))};  Android only: {sorted(set(aj["device"]) - set(ij["device"]))};  iOS only: {sorted(set(ij["device"]) - set(aj["device"]))}')
ac = T['references/artifact-contract.md']
claim = re.search(r'(?s)The layout and the core fields.*?give the reason\.', ac)
print('  artifact-contract.md, the claim:')
for l in claim.group(0).splitlines(): print('    ' + l)
core = ['flow', 'steps', 'index', 'action', 'artifact', 'expected', 'verified', 'video', 'deviceOnly']
check(all(f'`{c}' in claim.group(0) for c in core), f'the claim names the core fields {core}')
check(all(c in list(ij) + list(ij['steps'][0]) for c in core), 'each core field the claim names is a key of the iOS example')
for word, label in (('gap', 'gap'), ('videoGap', 'videoGap'), ('null', 'null')):
    n = len(re.findall(rf'\b{word}\b', ios_m)) + len(re.findall(rf'\b{word}\b', ios_c))
    print(f'  occurrences of "{label}" as a word in the two iOS references: {n}')
for i, l in lines_with(ios_m + '\n' + ios_c, r'optional|\.mov|null'):
    print(f'    iOS references (joined) line {i}: {l.strip()[:150]}')
note('the iOS layout comment allows flow.mov; the Android contract fixes MP4. The claim lists three differences and does not list this one.' if '.mov' in ios_c else 'the iOS layout does not mention .mov')

# ---------------------------------------------------------------- (g)
section('(g) internal consistency of the five new files')
fmn = T['references/flow-manifest.md']
fields_sec = re.search(r'(?s)## The fields\n(.*?)\n## ', fmn).group(1)
listed = re.findall(r'\*\*`([A-Za-z\[\]]+)`\*\*', fields_sec)
print(f'  fields listed under "The fields": {listed}')
ex_keys = list(aj) + list(aj['steps'][0])
print(f'  keys of the JSON example: top {list(aj)}  step {list(aj["steps"][0])}')
norm = lambda s: s.replace('[]', '')
check(set(list(aj)) <= set(map(norm, listed)), 'every top-level key of the example is in the field list')
check(set(aj['steps'][0]) <= set(map(norm, listed)), 'every step key of the example is in the field list')
extra = [x for x in map(norm, listed) if x not in ex_keys]
print(f'  listed fields that the complete example does not use: {extra}')
all_json = re.findall(r'(?s)```json\n(.*?)\n```', fmn)
print(f'  JSON blocks in flow-manifest.md: {len(all_json)}')
for k, b in enumerate(all_json, 1):
    try:
        o = json.loads(b); check(True, f'JSON block {k} parses; keys {list(o)}')
    except Exception as e:
        check(False, f'JSON block {k} parses ({e})')
miss = json.loads(all_json[1])
check(miss['artifact'] is None and miss['verified'] is False and bool(miss.get('gap')), 'the "missing step" example has artifact null, verified false, and a gap sentence')
videogap_in_fields = 'videoGap' in fields_sec
print(f'  `videoGap` appears in "The fields" list: {videogap_in_fields};  lines of flow-manifest.md naming videoGap: {[i for i, _ in lines_with(fmn, "videoGap")]}')
note('`videoGap` is defined under "How missing evidence is reported", not in "The fields" list' if not videogap_in_fields else '`videoGap` is in the field list')
print('  the three-state table:')
for i, l in lines_with(fmn, r'^\|'):
    print(f'    {i}: {l}')
rows = [[c.strip() for c in l.strip('|').split('|')] for _, l in lines_with(fmn, r'^\|') if not re.match(r'^\|[-| ]+\|$', l)]
check(all(len(r) == 4 for r in rows) and len(rows) == 4, 'the table has a header and three rows of four cells')
chk = re.search(r'(?s)```bash\n(cd sign-in.*?)\n```', fmn).group(1)
print('  the check block, part 4 (what the manifest says is not proven):')
p4 = chk[chk.index('# 4.'):]
for l in p4.splitlines(): print('    ' + l)
check('select(.verified != true)' in p4, 'part 4 reports every step whose verified is not true (the table\'s rows 2 and 3)')
check('if .artifact then "not proven" else "missing" end' in p4, 'part 4 words a step with a path "not proven" and a step with null "missing" (rows 2 and 3)')
check('.gap // "NO REASON GIVEN"' in p4 and '.videoGap // "NO REASON GIVEN"' in p4, 'part 4 prints NO REASON GIVEN for an absent gap or videoGap')
check('has("video") and .video == null' in p4, 'part 4 reports video only when the key is present and null (the "attempted and unusable" case), not when it is absent')
check('(.deviceOnly // [])[]' in p4, 'part 4 prints one DEVICE ONLY line per deviceOnly entry and tolerates its absence')
note('nothing in the four parts tests the table\'s "Proven" row for a stray gap, or verified true with artifact null; the check reads verified alone')
rx = re.search(r'test\("([^"]+)"\)', chk).group(1)
print(f'  check 2 regex as written in jq: {rx}')
print('  naming rule lines:')
for f in ('references/screenshots.md', 'references/artifact-contract.md', 'references/flow-manifest.md'):
    for i, l in lines_with(T[f], r'zero-padded|NN-label|`NN`'):
        print(f'    {f}:{i}: {l.strip()}')
def py_rx(i):
    return re.compile(rx.replace(r'\($i)', str(i)).replace('[.]', r'\.'))
cases = [(1, 'screenshots/01-launch.png', True), (2, 'screenshots/02-signed-in.png', True), (1, 'screenshots/1-launch.png', True),
         (1, 'screenshots/001-launch.png', True), (10, 'screenshots/10-done.png', True), (1, 'screenshots/10-done.png', False),
         (2, 'screenshots/01-launch.png', False), (1, 'screenshots/01.png', False), (1, 'screenshots/01-launch.jpg', False),
         (1, 'shots/01-launch.png', False), (1, 'screenshots/sub/01-launch.png', False), (1, 'screenshots/01-a/b.png', False)]
print('  check 2 regex tried in Python (the jq interpolation replaced by the index) against sample paths:')
for i, pth, want in cases:
    got = bool(py_rx(i).search(pth))
    print(f'    step {i:>2}  {pth:<34} matches: {got}')
    check(got == want, f'step {i} with {pth} {"is accepted" if want else "is refused"} by the regex')
note('the regex accepts an unpadded number (1-launch.png) and any amount of padding (001-); the naming rule says zero-padded and shows two digits. Padding width is not enforced by the check.')
ex_paths = [s['artifact'] for s in aj['steps']] + [aj['video']]
tree = first_tree(ac)
print(f'  paths in the manifest example: {ex_paths}')
for pth in ex_paths:
    check(pth.split('/')[-1] in tree and pth.split('/')[0] + '/' in tree, f'{pth} is in the contract\'s layout')
for s in aj['steps']:
    check(bool(py_rx(s['index']).search(s['artifact'])), f'example step {s["index"]} passes the regex with {s["artifact"]}')
flows = {f: sorted(set(re.findall(r'\b(sign-in)/', T[f]))) for f in NEWFILES}
print(f'  the example flow directory used in command blocks, per file: {flows};  "flow" in the manifest example: {aj["flow"]}')
check(aj['flow'] == 'sign-in', 'the manifest example\'s flow equals the directory the command blocks use')
vp = lines_with(T['references/video.md'], r'sign-in/video/flow\.mp4')
print(f'  video.md lines writing or reading sign-in/video/flow.mp4: {[i for i, _ in vp]}')
check(aj['video'] == 'video/flow.mp4' and len(vp) >= 2, 'the recipe pulls to the path the manifest example names')
dev_lines = lines_with(fmn, r'get-serialno|emu avd name|ro\.build\.version\.sdk')
for i, l in dev_lines: print(f'    flow-manifest.md:{i}: {l.strip()}')
check(len(re.findall(r'get-serialno|emu avd name|ro\.build\.version\.sdk', fmn)) >= 3, 'each device field names the command that fills it')
sk = T['SKILL.md']
dl = re.search(r'(?s)It does not establish:\n\n(.*?)\n\nIf a flow', sk).group(1)
bullets = re.findall(r'(?m)^- \*\*(.+?)\*\*', dl)
print(f'  "What emulator evidence cannot establish" bullets in SKILL.md: {bullets}')
check(len(bullets) == 6, 'the list has six bullets')
check('deviceOnly' in sk and 'device pass' in sk, 'SKILL.md ties that list to the manifest\'s deviceOnly')
for f in NEWFILES:
    st = re.search(r'(?m)^status:\s*(\S+)', T[f]).group(1)
    print(f'  {f}: status {st};  lines {len(T[f].splitlines())}')

print(f'\n== tally: PASS {tally["PASS"]}  FAIL {tally["FAIL"]}')
for f in fails:
    print(f'  FAIL  {f}')
PY
