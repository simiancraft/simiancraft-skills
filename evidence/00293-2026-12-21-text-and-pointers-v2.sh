#!/usr/bin/env bash
# Text and pointer checks for the expo-android-emulator change, second version.
# usage (from the repository root): bash 00293-2026-12-21-text-and-pointers-v2.sh <base> <head> [<revision-parent>]
# Sections (a) to (m) are the first version's, with three edits marked "v2:" below; (n) to (p) are new.
# <revision-parent> defaults to <head>^ and bounds the second dash check in (p).
# Reads both commits with git show / git ls-tree / git diff only; never the working tree.
set -u
BASE="${1:?base commit}"; HEAD_="${2:?head commit}"; REVP="${3:-$HEAD_^}"
echo "# Text and pointer checks; every file is read from the two commits with git, not from the working tree."
echo "# base $BASE  head $HEAD_  checkout printed as <checkout>"
echo "# $(date -u +%Y-%m-%dT%H:%M:%SZ)  $(git --version)  $(python3 -I --version 2>&1)  bash $BASH_VERSION"
echo
exec python3 -I - "$BASE" "$HEAD_" "$REVP" <<'PY'
import sys, re, subprocess, hashlib
BASE, HEAD, REVP = sys.argv[1], sys.argv[2], sys.argv[3]
NEW = 'skills/expo-android-emulator'
HARNESS = 'skills/android-emulator-harness/SKILL.md'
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

def exists(commit, path):
    return subprocess.run(['git', 'cat-file', '-e', f'{commit}:{path}'], capture_output=True).returncode == 0

def check(ok, label):
    k = 'PASS' if ok else 'FAIL'
    tally[k] += 1
    if not ok:
        fails.append(label)
    print(f'  {k}  {label}')

def section(t):
    print(f'\n== {t}')

def lineno(text, pos):
    return text.count('\n', 0, pos) + 1

changed = git('diff', '--name-only', BASE, HEAD).split()
skills = [l for l in git('ls-tree', '--name-only', f'{HEAD}:skills').split() ]
skill_dirs = [l.split('\t')[1] for l in git('ls-tree', f'{HEAD}:skills').splitlines() if l.split()[1] == 'tree']
texts = {f: show(HEAD, f) for f in changed}
newfiles = [f for f in changed if f.startswith(NEW + '/')]

# (a)
section('(a) git diff --numstat base head')
print(git('diff', '--numstat', BASE, HEAD).rstrip())
print(f'  files changed: {len(changed)}; new at the head (absent at the base): '
      f'{[f for f in changed if not exists(BASE, f)]}')
print('  commits base..head: ' + git('rev-list', '--count', f'{BASE}..{HEAD}').strip())

def own_skill(f):
    m = re.match(r'skills/([^/]+)/', f)
    return m.group(1) if m else None

def governing_skill(f, text, pos, end):
    """Which skill a `references/x.md` mention belongs to."""
    seg = text[max(0, pos - 260):pos]
    # keep only the current clause: cut at sentence ends, semicolons, list starts, blank lines
    cut = max(seg.rfind('. '), seg.rfind('.\n'), seg.rfind(';'), seg.rfind('\n\n'), seg.rfind('\n- '), seg.rfind('\n* '))
    clause = seg[cut + 1:] if cut >= 0 else seg
    bolds = re.findall(r'\*\*([a-z0-9]+(?:-[a-z0-9]+)+)\*\*', clause)
    if bolds:
        return bolds[-1], 'bold name in the same clause'
    if re.search(r'\bharness\s*\(?$', clause):
        return 'android-emulator-harness', 'the word "harness" directly before'
    if re.match(r'\s+there\b', text[end:end + 8]):
        return 'expo-android-emulator', '"there" after it'
    if f == 'README.md':
        links = re.findall(r'\(skills/([a-z0-9-]+)/SKILL\.md\)', text[:pos])
        if links:
            return links[-1], 'nearest skill link above it in the README'
    return own_skill(f), "the file's own skill"

# (b)
section('(b) every `references/<x>.md` mention in the changed files resolves at the head')
n = 0
for f in changed:
    t = texts[f]
    for m in re.finditer(r'`references/([a-z0-9-]+\.md)`', t):
        n += 1
        lk = re.match(r'\]\(([^)]+)\)', t[m.end():])
        if lk:
            target, why, sk = lk.group(1), 'its own Markdown link target', 'linked'
        else:
            sk, why = governing_skill(f, t, m.start(), m.end())
            target = f'skills/{sk}/references/{m.group(1)}'
        check(sk is not None and exists(HEAD, target), f'{f}:{lineno(t, m.start())} -> {target}  ({why})')
print(f'  mentions checked: {n}')

section('(b2) bare `<x>.md` sibling mentions in files under a references/ folder resolve at the head')
n = 0
for f in changed:
    if '/references/' not in f:
        continue
    t = texts[f]
    d = f.rsplit('/', 1)[0]
    for m in re.finditer(r'(?<![/\w-])`([a-z0-9-]+\.md)`', t):
        n += 1
        check(exists(HEAD, f'{d}/{m.group(1)}'), f'{f}:{lineno(t, m.start())} -> {d}/{m.group(1)}')
print(f'  mentions checked: {n}')

# (c)
section('(c) every bold **hyphenated-lowercase-name** in the changed files is a directory under skills/ at the head')
print('  v2: a bold name inside a file under agents/ that is no skill directory is looked up as agents/<name>.md')
seen = {}
for f in changed:
    t = texts[f]
    for m in re.finditer(r'\*\*\[?`?([a-z0-9]+(?:-[a-z0-9]+)+)`?(?:\]\(([^)]*)\))?\*\*', t):
        link = m.group(2) or ''
        key = (m.group(1), 'agent' if link.startswith('agents/') else 'skill')
        seen.setdefault(key, []).append((f'{f}:{lineno(t, m.start())}', link))
for (name, kind) in sorted(seen):
    locs = seen[(name, kind)]
    if kind == 'agent':
        check(exists(HEAD, locs[0][1]), f'{name}  (README agent entry; link {locs[0][1]} exists at the head)')
    elif name not in skill_dirs and all(loc.startswith('agents/') for loc, _ in locs):
        check(exists(HEAD, f'agents/{name}.md'), f'{name}  ({len(locs)} mentions, all under agents/; first {locs[0][0]}; agents/{name}.md exists at the head)')
    else:
        check(name in skill_dirs, f'{name}  ({len(locs)} mentions; first {locs[0][0]})')
    for loc, link in locs:
        if link and kind == 'skill':
            if not exists(HEAD, link):
                check(False, f'{name}: link target {link} at {loc} exists at the head')

# (d)
section('(d) every quoted section name used as a pointer is a heading (or bold lead) in the file it names')
pat = re.compile(r'`((?:references/)?[a-z0-9-]+\.md)`\s*(?:,\s*|\(\s*)"([^"`]+)"(?:\s+and\s+"([^"`]+)")?')
n = 0
for f in changed:
    t = texts[f]
    for m in pat.finditer(t):
        ref = m.group(1)
        if ref.startswith('references/'):
            sk, _ = governing_skill(f, t, m.start(), m.start() + len(ref) + 2)
            target = f'skills/{sk}/{ref}'
        else:
            target = f.rsplit('/', 1)[0] + '/' + ref
        tt = show(HEAD, target)
        for name in (m.group(2), m.group(3)):
            if not name:
                continue
            name = re.sub(r'\s+', ' ', name).strip()
            n += 1
            how = None
            if tt is not None:
                for i, line in enumerate(tt.splitlines(), 1):
                    if re.fullmatch(r'#+\s+' + re.escape(name) + r'\.?', line.strip()):
                        how = f'heading at {target}:{i}'
                        break
                if how is None:
                    for i, line in enumerate(tt.splitlines(), 1):
                        if re.search(r'\*\*' + re.escape(name) + r'[.:]?\*\*', line):
                            how = f'bold lead at {target}:{i}'
                            break
            check(how is not None, f'{f}:{lineno(t, m.start())} "{name}" in {target}: {how}')
print(f'  pointers checked: {n}')

# (e)
section('(e) reciprocal pointers at the head')
def where(path, needle, regex=False):
    t = show(HEAD, path) or ''
    out = []
    for i, line in enumerate(t.splitlines(), 1):
        if (re.search(needle, line) if regex else needle in line):
            out.append(i)
    return out
def need(path, needle, label=None):
    w = where(path, needle)
    check(bool(w), f'{path} names {label or needle}: lines {w}')
need(HARNESS, 'expo-android-emulator')
for r in ('references/launch-kinds.md', 'references/development-builds.md', 'references/expo-go.md', 'references/known-prompts.md'):
    need(HARNESS, r)
print('  (the harness names four reference files of the new skill; the brief asked for three)')
need(NEW + '/SKILL.md', 'android-emulator-harness')
for f in newfiles:
    full = where(f, 'android-emulator-harness')
    word = where(f, r'\bharness\b', regex=True)
    print(f'  NOTE  {f}: lines with the full name android-emulator-harness {full}; lines with the word "harness" {word}')
    check(bool(word), f'{f} points at the harness in some form')
need('skills/expo-developer-tools/SKILL.md', 'expo-android-emulator')
need('skills/expo-developer-tools/references/opening.md', 'expo-android-emulator')
need('skills/expo-developer-tools/references/opening.md', 'references/known-prompts.md')
kp = NEW + '/references/known-prompts.md'
need(kp, 'expo-developer-tools')
for r in ('references/opening.md', 'references/dev-menu.md', 'references/react-native-devtools.md'):
    need(kp, r)
    check(exists(HEAD, 'skills/expo-developer-tools/' + r), f'skills/expo-developer-tools/{r} exists at the head')
need(NEW + '/SKILL.md', 'expo-developer-tools')
readme = show(HEAD, 'README.md')
lines = readme.splitlines()
h_in = [i for i, l in enumerate(lines, 1) if re.match(r"#+\s+What's in here", l)]
h_android = [i for i, l in enumerate(lines, 1) if l.strip() == '#### Android']
entry = [i for i, l in enumerate(lines, 1) if '](skills/expo-android-emulator/SKILL.md)' in l]
print(f'  README: "What\'s in here" heading lines {h_in}; "#### Android" lines {h_android}; entry lines {entry}')
ok = False
if h_in and h_android and entry:
    a = h_android[0]
    nxt = [i for i, l in enumerate(lines, 1) if i > a and re.match(r'#{1,4}\s', l)]
    lvl = lambda l: len(l) - len(l.lstrip('#'))
    top = lvl(lines[h_in[0] - 1])
    after_in = [i for i, l in enumerate(lines, 1) if i > h_in[0] and re.match(r'#+\s', l) and lvl(l) <= top]
    end_in = after_in[0] if after_in else len(lines) + 1
    ok = a < entry[0] < (nxt[0] if nxt else len(lines) + 1) and h_in[0] < a < end_in
    print(f'  next heading after "#### Android": line {nxt[0] if nxt else None} ({lines[nxt[0]-1] if nxt else ""}); "What\'s in here" ends before line {end_in}')
check(ok, 'README entry sits under "#### Android" inside "What\'s in here"')
check(exists(HEAD, 'skills/expo-android-emulator/SKILL.md'), 'README link target skills/expo-android-emulator/SKILL.md exists at the head')
if entry:
    print('  entry: ' + lines[entry[0] - 1][:160] + ' ...')
fm = re.match(r'(?s)---\n(.*?)\n---\n', show(HEAD, NEW + '/SKILL.md'))
nm = re.search(r'(?m)^name:\s*(\S+)', fm.group(1)) if fm else None
check(bool(nm) and nm.group(1) == 'expo-android-emulator', f'front matter name of the new SKILL.md: {nm.group(1) if nm else None}')

# (f)
section('(f) `adb shell input keyevent 82` is still printed')
for p in (HARNESS, 'skills/expo-developer-tools/references/opening.md', kp):
    w = where(p, 'input keyevent 82')
    check(bool(w), f'{p} lines {w}')
    for i in w:
        print('      ' + (show(HEAD, p).splitlines()[i - 1]).strip()[:150])
print(f'  at the base, {HARNESS} lines: ' + str([i for i, l in enumerate(show(BASE, HARNESS).splitlines(), 1) if 'input keyevent 82' in l]))

# (g)
section('(g) lines removed from the harness SKILL.md, and where each command or phrase sits at the head')
d = git('diff', '-U0', BASE, HEAD, '--', HARNESS)
removed = [l[1:] for l in d.splitlines() if l.startswith('-') and not l.startswith('---')]
added_h = [l[1:] for l in d.splitlines() if l.startswith('+') and not l.startswith('+++')]
print(f'  removed lines: {len(removed)}; added lines: {len(added_h)}')
for l in removed:
    print('    - ' + l)
phrases = ['topResumedActivity', 'ResumedActivity', 'DevLauncherActivity', 'expo-development-client', 'adb reverse', '" reverse', '10.0.2.2',
           'keyevent 82', 'openLink', 'exp://', 'launchApp', 'bunx expo start', 'am start', 'Cmd+M', 'performance monitor', 'element inspector', 'Open DevTools']
base_h = show(BASE, HARNESS)
print('  phrase | in removed lines | harness SKILL.md at base | at head: file:lines')
for p in phrases:
    inrem = sum(1 for l in removed if p in l)
    b = [i for i, l in enumerate(base_h.splitlines(), 1) if p in l]
    at = []
    for f in [HARNESS] + newfiles + ['skills/android-emulator-harness/references/apk.md', 'skills/expo-developer-tools/references/dev-menu.md']:
        w = where(f, p)
        if w:
            at.append(f'{f.replace("skills/", "")}:{w}')
    print(f'    {p!r} | {inrem} | base lines {b} | ' + ('; '.join(at) if at else 'NOWHERE'))
    if inrem:
        check(bool(at), f'removed phrase {p!r} is still findable at the head ({len(at)} files)')

# (h)
section('(h) must-not-touch paths, and the harness headings')
print('  changed files: ' + ', '.join(changed))
for pre in ('skills/expo-ios-simulator/', 'skills/ios-simulator/', 'skills/ios-simulator-flow-evidence/', 'skills/ios-simulator-triage/',
            'skills/android-emulator-mask-testing/', 'skills/android-emulator-harness/references/',
            'skills/expo-developer-tools/references/dev-menu.md', 'skills/expo-developer-tools/references/react-native-devtools.md',
            'skills/mobile-accessibility/'):
    hit = [f for f in changed if f.startswith(pre)]
    check(not hit, f'nothing changed under {pre}: {hit}')
ag = [f for f in changed if f.startswith('agents/')]
print(f'  v2: files changed under agents/: {ag}  (the first version required none; the review asked for the tester file)')
check(ag == ['agents/android-emulator-tester.md'], 'under agents/, the tester file and no other changed')
def heads(t):
    out, fence = [], False
    for l in t.splitlines():
        if l.startswith('```'):
            fence = not fence
        elif not fence and re.match(r'#+\s', l):
            out.append(l)
    return out
hb, hh = heads(base_h), heads(show(HEAD, HARNESS))
print(f'  harness SKILL.md headings: base {len(hb)}, head {len(hh)}')
for l in hh:
    print('      ' + l)
check(hb == hh, 'harness SKILL.md has the same heading list at base and head')
for p in ('android-emulator-mask-testing', 'expo-developer-tools', 'references/prerequisites.md', 'references/lifecycle.md',
          'references/emulator-ui.md', 'references/apk.md'):
    b = sum(1 for l in base_h.splitlines() if p in l)
    h = len(where(HARNESS, p))
    check(h >= b and (h > 0 or b == 0), f'harness mentions of {p}: base {b}, head {h}')

# (i)
section('(i) dashes on added lines (U+2014 em, U+2013 en)')
d = git('diff', '-U0', BASE, HEAD)
added = [l[1:] for l in d.splitlines() if l.startswith('+') and not l.startswith('+++')]
em = [l for l in added if '\u2014' in l]
en = [l for l in added if '\u2013' in l]
print(f'  added lines: {len(added)}')
check(not em, f'added lines with an em dash: {len(em)}')
check(not en, f'added lines with an en dash: {len(en)}')
for l in em + en:
    print('      ' + l[:160])

# (j)
section('(j) project-agnostic: sample nouns in the five new files, and the placeholders used')
nouns = ['sampledev', 'sampleplain', 'sampletwin', 'samplenoscheme', 'sample-dev', 'sample-plain', 'sampleapp', 'SampleDev', '46231', '/tmp/issue-231', 'issue-231']
for nn in nouns:
    hits = []
    for f in newfiles:
        hits += [f'{f}:{i}' for i in where(f, nn)]
    check(not hits, f'{nn!r}: {hits}')
for ph in ('com.example', 'my-app', '192.168.', '/path/to/your/project'):
    hits = []
    for f in newfiles:
        hits += [f'{f.replace(NEW + "/", "")}:{i}' for i in where(f, ph)]
    print(f'  placeholder {ph!r}: {len(hits)} lines: {hits}')
for f in newfiles:
    t = texts[f]
    ports = sorted(set(re.findall(r'(?<![\d.])(\d{4,5})(?![\d.])', t)))
    print(f'  4 or 5 digit numbers in {f.replace(NEW + "/", "")}: {ports}')

# (k)
section('(k) sources: every URL in the sources: blocks of the five new files, by host; URLs in the body listed apart')
allowed = {'docs.expo.dev', 'reactnative.dev', 'developer.android.com', 'docs.maestro.dev'}
urls, body_urls = {}, {}
for f in newfiles:
    t = texts[f]
    fm_end = re.match(r'(?s)---\n.*?\n---\n', t).end()
    for m in re.finditer(r'https?://[^\s)>"\'`\]]+', t):
        (urls if m.start() < fm_end else body_urls).setdefault(m.group(0).rstrip('.,;'), []).append(f'{f.replace(NEW + "/", "")}:{lineno(t, m.start())}')
print('  URLs in the body (examples inside commands and sample output, not sources):')
for u in sorted(body_urls):
    print(f'      {u}  {body_urls[u]}')
print('  URLs in the sources: blocks:')
hosts = {}
for u in sorted(urls):
    h = re.match(r'https?://([^/]+)', u).group(1)
    hosts.setdefault(h, []).append(u)
    print(f'    {h}  {u}  ({len(urls[u])} mentions)')
print(f'  distinct URLs: {len(urls)}; hosts: ' + ', '.join(f'{h} ({len(v)})' for h, v in sorted(hosts.items())))
for h in sorted(hosts):
    check(h in allowed, f'host {h} is one of {sorted(allowed)}')
print('  entries of each sources: block that are not URLs (tool output), and skill names inside any sources: block:')
for f in newfiles:
    t = texts[f]
    fm = re.match(r'(?s)---\n(.*?)\n---\n', t)
    src = re.search(r'(?ms)^sources:\n(.*?)(?=^\S|\Z)', fm.group(1) + '\n')
    body = src.group(1) if src else ''
    for l in body.splitlines():
        if 'http' not in l:
            print(f'      {f.replace(NEW + "/", "")}: {l.strip()[:200]}')
    named = [s for s in skill_dirs if re.search(r'(?<![\w-])' + re.escape(s) + r'(?![\w-])', body)]
    check(not named, f'{f}: skill names inside its sources: block: {named}')
for w in ('blog', 'gist', 'stackoverflow', 'stack overflow', 'medium.com', 'github.com', 'reddit', 'youtube', 'dev.to', 'tutorial'):
    hits = []
    for f in newfiles:
        hits += [f'{f.replace(NEW + "/", "")}:{i}' for i, l in enumerate(texts[f].splitlines(), 1) if re.search(r'(?<![a-z])' + re.escape(w) + r'(?![a-z])', l.lower())]
    check(not hits, f'word {w!r} (whole word) in the five new files: {hits}')

# (l)
section('(l) directories under skills/ at the head against the README badge')
bb = re.search(r'badge/skills-(\d+)-', show(BASE, 'README.md'))
hb_ = re.search(r'badge/skills-(\d+)-', readme)
nb = len([l for l in git('ls-tree', f'{BASE}:skills').splitlines() if l.split()[1] == 'tree'])
print(f'  base: {nb} directories, badge {bb.group(1) if bb else None}; head: {len(skill_dirs)} directories, badge {hb_.group(1) if hb_ else None}')
check(bool(hb_) and int(hb_.group(1)) == len(skill_dirs), 'head badge number equals the directory count at the head')
with_skill = [s for s in skill_dirs if exists(HEAD, f'skills/{s}/SKILL.md')]
print(f'  directories at the head that hold a SKILL.md: {len(with_skill)}')

# (m)
section('(m) fenced code blocks in the five new files (count, language, first line, sha256 of the block body)')
for f in newfiles:
    t = texts[f]
    blocks, cur, lang, start = [], None, None, 0
    for i, l in enumerate(t.splitlines(), 1):
        s = l.strip()
        if s.startswith('```'):
            if cur is None:
                cur, lang, start = [], s[3:], i
            else:
                blocks.append((start, lang, '\n'.join(cur)))
                cur = None
        elif cur is not None:
            cur.append(l)
    print(f'  {f}: {len(blocks)} blocks, {len(t.splitlines())} lines, file sha256 {hashlib.sha256(t.encode()).hexdigest()[:16]}')
    for start, lang, body in blocks:
        print(f'      line {start} [{lang or "-"}] {hashlib.sha256(body.encode()).hexdigest()[:16]}  {len(body.splitlines())} lines')

# (n)
section('(n) the two new section names: headings, and every mention of either name at the head')
KP = NEW + '/references/known-prompts.md'
DB = NEW + '/references/development-builds.md'
homes = {'Check before dismissing': KP, 'When the session is over': DB}
def heading_line(path, name):
    for i, line in enumerate((show(HEAD, path) or '').splitlines(), 1):
        if re.fullmatch(r'#+\s+' + re.escape(name), line.strip()):
            return i
    return None
for name, home in homes.items():
    hl = heading_line(home, name)
    check(hl is not None, f'"{name}" is a heading in {home}: line {hl}')
    print(f'    at the base the file exists: {show(BASE, home) is not None}; at the revision parent the heading line is {next((i for i, l in enumerate((show(REVP, home) or "").splitlines(), 1) if l.strip() == "## " + name), None)}')
allmd = [l for l in git('ls-tree', '-r', '--name-only', HEAD).splitlines() if l.endswith('.md')]
mentions = {n: [] for n in homes}
for f in allmd:
    t = show(HEAD, f) or ''
    for name in homes:
        for m in re.finditer(r'"' + r'\s+'.join(map(re.escape, name.split())) + r'"', t):
            before = t[max(0, m.start() - 60):m.start()]
            fm = re.search(r'`((?:references/)?[a-z0-9-]+\.md)`\s*[,(]\s*$', before)
            if fm:
                ref = fm.group(1)
                target = (f.rsplit('/', 1)[0] + '/' + ref) if not ref.startswith('references/') else (f'skills/{own_skill(f)}/{ref}')
                how = f'names the file `{ref}`'
            else:
                target, how = f, 'no file named beside it, so the same file'
            mentions[name].append((f, lineno(t, m.start()), target, how))
for name in homes:
    print(f'  quoted mentions of "{name}" in all {len(allmd)} Markdown files at the head: {len(mentions[name])}')
    for f, ln, target, how in mentions[name]:
        check(heading_line(target, name) is not None, f'{f}:{ln} "{name}" -> {target} ({how}): heading line {heading_line(target, name)}')
print('  which of the pointing files quote a section name, and which point at the file only:')
for f in (NEW + '/SKILL.md', HARNESS, 'agents/android-emulator-tester.md', KP, DB, NEW + '/references/expo-go.md', NEW + '/references/launch-kinds.md'):
    t = show(HEAD, f) or ''
    flat = re.sub(r'\s+', ' ', t)
    q = {n: flat.count('"' + n + '"') for n in homes}
    kp_l = [i for i, l in enumerate(t.splitlines(), 1) if 'known-prompts.md' in l]
    db_l = [i for i, l in enumerate(t.splitlines(), 1) if 'development-builds.md' in l]
    print(f'    {f}: quotes {q}; lines naming known-prompts.md {kp_l}; lines naming development-builds.md {db_l}')
for f in (NEW + '/SKILL.md', HARNESS):
    check(bool(where(f, 'references/known-prompts.md')), f'{f} names references/known-prompts.md (the file that holds "Check before dismissing"): lines {where(f, "references/known-prompts.md")}')

section('(n2) quoted section names in parentheses with no file beside them are headings or bold leads of the same file (five new files)')
n = 0
for f in newfiles:
    t = texts[f]
    for m in re.finditer(r'\(\s*"([A-Z][^"`\n]*(?:\n[^"`\n]*)?)"\s*\)', t):
        if re.search(r'\.md`\s*$', t[max(0, m.start() - 12):m.start()]):
            continue  # a file is named directly before it; section (d) checks those
        name = re.sub(r'\s+', ' ', m.group(1)).strip()
        n += 1
        how = None
        for i, line in enumerate(t.splitlines(), 1):
            if re.fullmatch(r'#+\s+' + re.escape(name) + r'\.?', line.strip()):
                how = f'heading at line {i}'; break
        if how is None:
            for i, line in enumerate(t.splitlines(), 1):
                if re.search(r'\*\*' + re.escape(name) + r'[.:]?\*\*', line):
                    how = f'bold lead at line {i}'; break
        check(how is not None, f'{f}:{lineno(t, m.start())} ("{name}"): {how}')
print(f'  pointers checked: {n}')

# (o)
section('(o) the tester file: its launch decision points at the new skill, and the landing read matches the harness')
TESTER = 'agents/android-emulator-tester.md'
tt_h, tt_b = show(HEAD, TESTER), show(BASE, TESTER)
def wl(text, needle):
    return [i for i, l in enumerate(text.splitlines(), 1) if needle in l]
for needle in ('expo-android-emulator', 'references/launch-kinds.md', 'grep ResumedActivity', 'topResumedActivity', 'self-contained, done', 'DevLauncherActivity', 'Standalone or dev-client?', 'What kind of launch?'):
    print(f'  {needle!r}: base lines {wl(tt_b, needle)}; head lines {wl(tt_h, needle)}')
check(bool(wl(tt_h, 'expo-android-emulator')), 'the tester file names expo-android-emulator at the head')
check(bool(wl(tt_h, 'references/launch-kinds.md')), 'the tester file names references/launch-kinds.md at the head')
check(exists(HEAD, NEW + '/references/launch-kinds.md'), f'{NEW}/references/launch-kinds.md exists at the head')
check(not wl(tt_h, 'topResumedActivity'), 'topResumedActivity is gone from the tester file')
check(not wl(tt_h, 'self-contained, done'), '"self-contained, done" is gone from the tester file')
check(bool(wl(tt_h, 'grep ResumedActivity')), '`grep ResumedActivity` is the read in the tester file')
APK = 'skills/android-emulator-harness/references/apk.md'
hh_, ak = show(HEAD, HARNESS), show(HEAD, APK)
print(f'  harness lines with `grep ResumedActivity`: SKILL.md {wl(hh_, "grep ResumedActivity")}; references/apk.md {wl(ak, "grep ResumedActivity")}')
check(bool(wl(ak, 'grep ResumedActivity')), 'the harness prints `grep ResumedActivity` as its landing read (in references/apk.md)')
tl = [l for l in tt_h.splitlines() if 'grep ResumedActivity' in l]
m_ = re.search(r'`([^`]*grep ResumedActivity)`', tl[0]) if tl else None
cmd = m_.group(1) if m_ else None
print(f'  the read as the tester file prints it: {cmd!r}')
check(bool(cmd) and any(cmd in l for l in ak.splitlines()), 'that command text, from `dumpsys` to the grep, is on a line of references/apk.md')
lk = show(HEAD, NEW + '/references/launch-kinds.md')
print(f'  launch-kinds.md lines with ResumedActivity: {wl(lk, "ResumedActivity")}; with topResumedActivity: {wl(lk, "topResumedActivity")}')
tr = [l for l in git('grep', '-n', 'topResumedActivity', HEAD, check=False).splitlines()]
print(f'  `git grep -n topResumedActivity` over the whole tree at the head: {len(tr)} lines')
for l in tr:
    print('      ' + l.split(':', 1)[1][:170])
fm = re.match(r'(?s)---\n(.*?)\n---\n', tt_h)
sk = re.search(r'(?m)^skills:\s*(.*)$', fm.group(1)) if fm else None
print(f'  tester front matter skills line: {sk.group(0).strip()[:200] if sk else None}')
print(f'  NOTE  expo-android-emulator in that front matter list: {bool(sk and "expo-android-emulator" in sk.group(0))} (reported, not required)')
for i in wl(tt_h, 'launch-type fork'):
    print(f'  NOTE  tester line {i} still reads: ' + tt_h.splitlines()[i - 1].strip()[:170])

# (p)
section('(p) dashes on added lines of the revision alone (revision-parent..head), beside (i) which covers base..head')
d = git('diff', '-U0', REVP, HEAD)
added_r = [l[1:] for l in d.splitlines() if l.startswith('+') and not l.startswith('+++')]
print(f'  revision parent {git("rev-parse", REVP).strip()}; files: {git("diff", "--name-only", REVP, HEAD).split()}')
print(f'  added lines: {len(added_r)}')
check(not [l for l in added_r if '\u2014' in l], f'added lines with an em dash: {len([l for l in added_r if chr(0x2014) in l])}')
check(not [l for l in added_r if '\u2013' in l], f'added lines with an en dash: {len([l for l in added_r if chr(0x2013) in l])}')

print(f'\n== tally: {tally["PASS"]} PASS, {tally["FAIL"]} FAIL')
for x in fails:
    print('  FAIL  ' + x)
PY
