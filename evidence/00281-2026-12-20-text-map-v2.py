#!/usr/bin/env python3
"""Map what a commit changed under skills/android-emulator-harness against its base, and check what
the new references/emulator-ui.md says about its neighbours and about itself.

Usage (inside a clone of the repository):
    python3 -I 00281-2026-12-20-text-map-v2.py <base> <head> [<reviewed>]
Reads only, through `git show`, `git diff`, and `git rev-parse`.

Parts: A the files changed; B the one hunk in SKILL.md and its sections; C what did not move;
D every file and skill the new text names, and whether it exists at the head; E what the new file
says its neighbours hold, beside the neighbour's own line; F text rules (dashes, front matter
keys, URL hosts, project-specific names, selectors, and device-state recipes).

Version 2 is 00281-2026-12-20-text-map.py with one part added: R, printed when a third commit is
given, shows how far the head moved from that reviewed commit inside the skill's folder (files,
hunk positions, and the fenced bash blocks of emulator-ui.md at each commit).
"""
import hashlib, re, subprocess, sys

BASE, HEAD = sys.argv[1], sys.argv[2]
REVIEWED = sys.argv[3] if len(sys.argv) > 3 else None
H = 'skills/android-emulator-harness'
NEW = f'{H}/references/emulator-ui.md'


def git(*args, ok=True):
    r = subprocess.run(['git', *args], capture_output=True, text=True)
    if ok and r.returncode:
        raise SystemExit(f'git {" ".join(args)} failed: {r.stderr}')
    return r.stdout


def show(commit, path):
    r = subprocess.run(['git', 'show', f'{commit}:{path}'], capture_output=True, text=True)
    return r.stdout if r.returncode == 0 else None


def sections(text):
    out, name, buf = [], '(before the first heading)', []
    for line in text.split('\n'):
        if line.startswith('## '):
            out.append((name, '\n'.join(buf))); name, buf = line, []
        else:
            buf.append(line)
    out.append((name, '\n'.join(buf)))
    return out


def h(s):
    return hashlib.sha256(s.encode()).hexdigest()[:12]


new = show(HEAD, NEW)
skill_base, skill_head = show(BASE, f'{H}/SKILL.md'), show(HEAD, f'{H}/SKILL.md')
print(f'base {git("rev-parse", BASE).strip()}\nhead {git("rev-parse", HEAD).strip()}')
print(f'base is an ancestor of head: {"yes" if subprocess.run(["git", "merge-base", "--is-ancestor", BASE, HEAD]).returncode == 0 else "no"}')
print(f'commits from base to head: {git("rev-list", "--count", f"{BASE}..{HEAD}").strip()}')

print('\n######## A  files changed from base to head (added lines, removed lines, path)')
print(git('diff', '--numstat', BASE, HEAD).rstrip())
print(f'emulator-ui.md at the base: {"absent" if show(BASE, NEW) is None else "present"}; at the head: {len(new.splitlines())} lines')

print('\n######## B  SKILL.md: the hunk, and each section at base and head')
print(git('diff', '-U0', BASE, HEAD, '--', f'{H}/SKILL.md').rstrip())
sb, sh_ = dict(sections(skill_base)), dict(sections(skill_head))
print('\nsection: sha256 at base, at head')
for name, body in sections(skill_head):
    a = h(sb[name]) if name in sb else 'absent'
    print(f'  {name}: {a} {h(body)} {"same" if a == h(body) else "CHANGED"}')
print(f'sections at the base that the head lacks: {[n for n in sb if n not in sh_]}')
front = lambda t: t.split('---')[1]
print(f'front matter (name, description, sources): {"same" if front(skill_base) == front(skill_head) else "CHANGED"}')

print('\n######## C  what did not move (tree or blob at base, at head)')
paths = [f'{H}/references/prerequisites.md', f'{H}/references/lifecycle.md', f'{H}/references/apk.md', f'{H}/README.md',
         'skills/android-emulator-mask-testing', 'skills/ios-simulator', 'skills/ios-simulator-flow-evidence',
         'skills/ios-simulator-triage', 'skills/expo-ios-simulator', 'README.md']
for p in paths:
    a = git('rev-parse', '--verify', '-q', f'{BASE}:{p}', ok=False).strip() or 'absent'
    b = git('rev-parse', '--verify', '-q', f'{HEAD}:{p}', ok=False).strip() or 'absent'
    print(f'  {p}: {a[:12]} {b[:12]} {"same" if a == b else "CHANGED"}')
print('every path in the diff: ' + ', '.join(git('diff', '--name-only', BASE, HEAD).split()))

print('\n######## D  files and skills the new text names, at the head')
added_skill = [l[1:] for l in git('diff', '-U0', BASE, HEAD, '--', f'{H}/SKILL.md').split('\n') if l.startswith('+') and not l.startswith('+++')]
texts = {'emulator-ui.md': new, 'SKILL.md (added lines)': '\n'.join(added_skill)}
tree = set(git('ls-tree', '-r', '--name-only', HEAD).split('\n'))
for label, text in texts.items():
    for name in sorted(set(re.findall(r'`((?:references/)?[a-z-]+\.md)`', text))):
        target = f'{H}/{name}' if name.startswith('references/') else f'{H}/references/{name}'
        print(f'  {label} names `{name}` -> {target}: {"exists" if target in tree else "MISSING"}')
    for name in sorted(set(re.findall(r'\*\*((?:android|ios|expo|playwright)-[a-z-]+)\*\*', text))):
        target = f'skills/{name}/SKILL.md'
        print(f'  {label} names **{name}** -> {target}: {"exists" if target in tree else "MISSING"}')
print(f'  links in Markdown link form in emulator-ui.md: {len(re.findall(r"\]\([^)]+\)", new))}')

print('\n######## E  what emulator-ui.md says its neighbours hold, beside their lines at the head')
E = [
    ('block in `prerequisites.md`', 'references/prerequisites.md', r'^SDK="\$ANDROID_HOME"; EMU=.*ADB='),
    ('`-s emulator-<port>`', 'references/lifecycle.md', r'pass `-s emulator-<port>`'),
    ('The\nharness boots it with `-no-window`', 'references/lifecycle.md', r'^\s+-no-window -no-audio'),
    ('which passes `-no-audio`', 'references/lifecycle.md', r'^\s+-no-window -no-audio'),
    ('The harness boots with `-no-snapshot`', 'references/lifecycle.md', r'\*\*`-no-snapshot`\*\*'),
    ('`pixel_6`\n  profile in `lifecycle.md`', 'references/lifecycle.md', r'-d pixel_6'),
    ('(teardown, `lifecycle.md`)', 'references/lifecycle.md', r'^\$ADB -s emulator-5554 emu kill'),
    ('the console port behind the serial', 'references/lifecycle.md', r'fixes the console port, and so the adb serial'),
    ('Use `adb install` (`apk.md`)', 'references/apk.md', r'^ *"?\$ADB"? .*\binstall '),
    ("Maestro's hierarchy describes it", 'SKILL.md', r'^## 4\. '),
    ('feeding the camera', '../android-emulator-mask-testing/SKILL.md', r'(?i)^#+ .*(camera|feed)'),
]
flat = re.sub(r'\s+', ' ', new)
for phrase, path, pattern in E:
    said = re.sub(r'\s+', ' ', phrase) in flat
    text = show(HEAD, f'{H}/{path}') if not path.startswith('..') else show(HEAD, 'skills/' + path[3:])
    hits = [(i + 1, l) for i, l in enumerate(text.split('\n')) if re.search(pattern, l)]
    where = f'{path}:{hits[0][0]}: {hits[0][1].strip()[:110]}' if hits else 'NO SUCH LINE'
    print(f'  [{"in the file" if said else "PHRASE NOT IN THE FILE"}] "{phrase.replace(chr(10), " ")}"\n      {where}')
print('the "Source-of-truth priority" the file leans on when it sides with the installed tool:')
for i, l in enumerate(skill_head.split('\n')):
    if re.search(r'(?i)source-of-truth|is the authority|installed tool', l):
        print(f'  SKILL.md:{i + 1}: {l.strip()[:150]}')
for i, l in enumerate(show(HEAD, f'{H}/references/lifecycle.md').split('\n')):
    if re.search(r'(?i)is the authority', l):
        print(f'  references/lifecycle.md:{i + 1}: {l.strip()[:150]}')

print('\n######## F  text rules on the added text')
added = new.split('\n') + added_skill
print(f'  added lines: {len(new.splitlines())} + {len(added_skill)}')
print(f'  em dashes: {sum(l.count(chr(0x2014)) for l in added)}; en dashes: {sum(l.count(chr(0x2013)) for l in added)}')
keys = lambda t: re.findall(r'(?m)^([a-z]+):', t.split('---')[1])
print(f'  front matter keys of emulator-ui.md: {keys(new)}')
for sib in ('prerequisites.md', 'lifecycle.md', 'apk.md'):
    print(f'  front matter keys of {sib}: {keys(show(HEAD, f"{H}/references/{sib}"))}')
urls = re.findall(r'https?://[^\s)`"]+', new)
print(f'  URLs: {len(urls)}; hosts: {sorted({re.match(r"https?://([^/]+)", u).group(1) for u in urls})}')
checks = [
    ('package-style identifiers (com.x.y, org.x.y, io.x.y)', r'\b(?:com|org|io|net|dev)\.[a-z0-9_]+\.[a-z0-9_.]+'),
    ('testID, resource-id, or accessibility selectors', r'(?i)testID|resource-id|accessibilityLabel|content-desc'),
    ('Expo, React Native, Metro, Gradle, or EAS', r'(?i)\b(expo|react native|metro|gradle|eas)\b'),
    ('device-state', r'(?i)device-state'),
    ('other sites (github.com, stackoverflow, medium, blog)', r'(?i)github\.com|stackoverflow|medium\.com|blog'),
    ('issue or pull request numbers', r'#\d+'),
]
for label, pattern in checks:
    hits = [(i + 1, l.strip()) for i, l in enumerate(new.split('\n')) if re.search(pattern, l)]
    print(f'  {label}: {len(hits)} lines' + ''.join(f'\n      emulator-ui.md:{n}: {l[:120]}' for n, l in hits))
print('  names in the examples that could belong to one project:')
ph = sorted(set(re.findall(r'<[a-z0-9-]+>', new)))
print(f'      placeholders used: {" ".join(ph)}')
print(f'      literal file names in commands: {sorted(set(re.findall(r"[a-z_]+\.(?:png|webm|mp4|apk)", new)))}')

if REVIEWED:
    print(f'\n######## R  from the reviewed commit {git("rev-parse", REVIEWED).strip()} to the head, inside {H}')
    print(f'reviewed is an ancestor of head: {"yes" if subprocess.run(["git", "merge-base", "--is-ancestor", REVIEWED, HEAD]).returncode == 0 else "no"}')
    print(f'commits from reviewed to head: {git("rev-list", "--count", f"{REVIEWED}..{HEAD}").strip()}; merge commits among them: {git("rev-list", "--count", "--merges", f"{REVIEWED}..{HEAD}").strip()}')
    print('files changed in the whole tree (added lines, removed lines, path):')
    print(git('diff', '--numstat', REVIEWED, HEAD).rstrip())
    for path in (f'{H}/SKILL.md', NEW):
        heads = [l for l in git('diff', '-U0', REVIEWED, HEAD, '--', path).split('\n') if l.startswith('@@')]
        print(f'{path}: {len(heads)} hunks')
        for l in heads:
            print(f'    {l[:60]}')
    for commit, label in ((REVIEWED, 'reviewed'), (HEAD, 'head')):
        text = show(commit, NEW)
        blocks, cur = [], None
        for i, line in enumerate(text.split('\n')):
            if re.match(r' *```bash$', line):
                cur = [i + 2, 0, '']
            elif re.match(r' *```$', line) and cur:
                blocks.append(cur); cur = None
            elif cur:
                cur[1] += 1; cur[2] = cur[2] or line.strip()
        print(f'fenced bash blocks of emulator-ui.md at the {label} commit ({len(text.splitlines())} lines): {len(blocks)}')
        for n, (start, count, first) in enumerate(blocks, 1):
            print(f'    block {n}: lines {start} to {start + count - 1}: {first[:80]}')
    sr, sh2 = dict(sections(show(REVIEWED, NEW))), sections(show(HEAD, NEW))
    print('sections of emulator-ui.md: sha256 at the reviewed commit, at the head')
    for name, body in sh2:
        a = h(sr[name]) if name in sr else 'absent'
        print(f'  {name}: {a} {h(body)} {"same" if a == h(body) else "CHANGED"}')
