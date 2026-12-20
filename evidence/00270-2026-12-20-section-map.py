#!/usr/bin/env python3
"""Map the sections removed from android-emulator-harness SKILL.md to where they sit at the head.

Usage: python3 00270-2026-12-20-section-map.py <base-sha> <head-sha>     (run inside a clone of the repository)

Reads both commits with `git show`; writes nothing. Prints:
  1. the files the change touches
  2. the heading outline of SKILL.md at the base and at the head
  3. every section the change says it left alone, with a SHA-256 of its text on each side
  4. every command line of the removed fenced blocks, and where that exact line is at the head
  5. named facts of the removed prose, and where each is at the head
  6. what the mask specialization says about the base, and where the base holds it at the head
  7. every file path and skill name the three changed files mention, and whether it exists
"""
import hashlib
import re
import subprocess
import sys

BASE, HEAD = sys.argv[1], sys.argv[2]
SKILL = 'skills/android-emulator-harness/SKILL.md'
PRE = 'skills/android-emulator-harness/references/prerequisites.md'
LIFE = 'skills/android-emulator-harness/references/lifecycle.md'
MASK = 'skills/android-emulator-mask-testing/SKILL.md'
HEAD_FILES = [SKILL, PRE, LIFE]


def git(*args):
    return subprocess.run(['git', *args], check=True, capture_output=True, text=True).stdout


def show(sha, path):
    return git('show', f'{sha}:{path}').split('\n')


def exists(sha, path):
    return subprocess.run(['git', 'cat-file', '-e', f'{sha}:{path}'], check=False, capture_output=True).returncode == 0


def sections(lines):
    """Ordered (heading, first line number, body lines) for each `## ` heading outside code fences."""
    out, cur, fence = [], None, False
    for n, line in enumerate(lines, 1):
        if line.lstrip().startswith('```'):
            fence = not fence
        if not fence and line.startswith('## '):
            cur = [line[3:].strip(), n, []]
            out.append(cur)
        elif cur:
            cur[2].append(line)
    return out


def heading_at(lines, n):
    fence, last = False, '(before the first heading)'
    for line in lines[:n]:
        if line.lstrip().startswith('```'):
            fence = not fence
        if not fence and line.startswith('## '):
            last = line[3:].strip()
    return last


def locate(needle, files):
    """Every (path, line number, heading) at the head where `needle` starts; whitespace and line
    wrapping are ignored, so a phrase that wraps across two lines is still found."""
    hits = []
    want = ' '.join(needle.split())
    for path, lines in files.items():
        text, starts = '', []
        for n, line in enumerate(lines, 1):
            piece = ' '.join(line.split())
            if piece:
                starts.append((len(text), n))
                text += piece + ' '
        at = text.find(want)
        while at != -1:
            n = max(ln for off, ln in starts if off <= at)
            hits.append((path.split('/')[-1], n, heading_at(lines, n)))
            at = text.find(want, at + 1)
    return hits


def fmt(hits):
    return '; '.join(f'{p}:{n} [{h}]' for p, n, h in hits) if hits else 'NOT AT THE HEAD'


def sha(text_lines):
    body = '\n'.join(text_lines).strip('\n')
    return hashlib.sha256(body.encode()).hexdigest()[:16]


base_skill = show(BASE, SKILL)
head = {p: show(HEAD, p) for p in HEAD_FILES}
mask = show(HEAD, MASK)

print(f'base {BASE}\nhead {HEAD}\n')
print('== 1. files the change touches (git diff --name-status base head)')
print(git('diff', '--name-status', BASE, HEAD).rstrip())

print('\n== 2. SKILL.md heading outline')
bs, hs = sections(base_skill), sections(head[SKILL])
print(f'-- base ({len(base_skill)} lines)')
for h, n, _ in bs:
    print(f'  {n:4}  ## {h}')
print(f'-- head ({len(head[SKILL])} lines)')
for h, n, _ in hs:
    print(f'  {n:4}  ## {h}')
for p in (PRE, LIFE):
    print(f'-- head {p.split("/")[-1]} ({len(head[p])} lines)')
    for h, n, _ in sections(head[p]):
        print(f'  {n:4}  ## {h}')

print('\n== 3. sections present on both sides: SHA-256 (first 16 hex) of the section text')
hmap = {h: body for h, _, body in hs}
for h, _, body in bs:
    if h in hmap:
        a, b = sha(body), sha(hmap[h])
        print(f'  {"IDENTICAL" if a == b else "CHANGED  "}  {a}  {b}  ## {h}')
    else:
        print(f'  REMOVED    {sha(body)}  {"-" * 16}  ## {h}')
for h, _, _ in hs:
    if h not in {x for x, _, _ in bs}:
        print(f'  ADDED      {"-" * 16}  {sha(hmap[h])}  ## {h}')

print('\n== 4. command lines of the fenced blocks in the removed sections -> exact line at the head')
removed = [s for s in bs if s[0] not in hmap]
for h, start, body in removed:
    print(f'-- base ## {h}')
    fence = False
    for off, line in enumerate(body, 1):
        if line.strip().startswith('```'):
            fence = not fence
            continue
        if fence and line.strip():
            print(f'  base:{start + off:<4} {line.strip()[:78]}')
            print(f'            -> {fmt(locate(line.strip(), head))}')

print('\n== 5. named facts of the removed prose -> where each is at the head')
FACTS = [
    ('Environment gotchas: KVM group', ['sudo gpasswd -a $USER kvm', 'needs a real terminal for the password', 'sg kvm -c "..."', 'emulation currently requires hardware acceleration!']),
    ('Environment gotchas: sg may not be installed', ['`sg` may not be installed', 'Ubuntu 22.04 ships `sg` and `newgrp`', '`login`', 'util-linux-extra', 'sg: command not found', 'command -v sg', 'drop the wrapper when', 'sudo -u "$USER" -g kvm <cmd>', '`ANDROID_AVD_HOME` through `env`']),
    ('Environment gotchas: JDK 17', ['ERROR: Java 17 or higher is required', 'reads the `java` on PATH', 'exporting `JAVA_HOME` alone is not enough', 'JAVA_HOME']),
    ('Environment gotchas: EAS', ['install `eas-cli`', 'mcp__expo-mcp__*']),
    ('Environment gotchas: GPU', ['Under WSL there is usually no GPU passthrough', '/dev/dri', 'software GLES', 'software renderer', 'MediaPipe', '`swangle` override']),
    ('Environment gotchas: resolve binaries', ["don't trust a stale PATH", 'do not trust a stale PATH', 'java -version', '$MAESTRO --version', '"$MAESTRO" --version', '"$ADB" version']),
    ('1. Create an AVD', ['Default to **x86_64**', 'faster under KVM, widest native-lib coverage', 'ONLY when a required native lib lacks an x86_64 variant', 'pixel_3 is safe on older SDKs', 'must exist in this SDK']),
    ('2. Boot headless under KVM', ['Snapshot the warmed device once for fast restarts', 'future runs reuse the snapshot']),
]
everything = {**head}
for title, needles in FACTS:
    print(f'-- {title}')
    for needle in needles:
        in_base = bool(locate(needle, {SKILL: base_skill}))
        print(f'  {"base" if in_base else "new "}  {needle!r}')
        print(f'            -> {fmt(locate(needle, everything))}')

print('\n== 6. what the mask specialization says about the base -> where the base holds it at the head')
MASK_POINTS = [
    ("Use a 32-bit `x86` system image, NOT the base's `x86_64`", ['Default to **x86_64**', 'system-images;android-34;google_apis;x86_64" -d pixel_6']),
    ("Boot with `-gpu swangle_indirect`, NOT the base's `swiftshader_indirect`", ['-gpu swiftshader_indirect \\']),
    ('Full launch (base boot + the three overrides)', ['sg kvm -c "nohup $EMU -avd harness \\']),
    ('then base boot-wait', ['$ADB wait-for-device', 'sys.boot_completed 2>/dev/null']),
    ("Add these to the base's HARD logcat gate", ['**HARD (gate the run), logcat:**']),
    ('and teardown', ['$ADB -s emulator-5554 emu kill']),
]
for said, needles in MASK_POINTS:
    where = locate(said, {MASK: mask})
    print(f'-- mask skill: {said!r}  ({fmt(where)})')
    for needle in needles:
        print(f'     base holds {needle!r}\n            -> {fmt(locate(needle, head))}')
print('-- mask skill file at base and head: ' + ('IDENTICAL' if show(BASE, MASK) == mask else 'CHANGED'))

print('\n== 7. file paths and skill names the three changed files mention')
all_skills = {p.split('/')[1] for p in git('ls-tree', '-r', '--name-only', HEAD, 'skills/').split('\n') if p.endswith('/SKILL.md') and p.count('/') == 2}
bad = 0
for path, lines in head.items():
    here = path.rsplit('/', 1)[0]
    root = 'skills/android-emulator-harness'
    seen = set()
    for n, line in enumerate(lines, 1):
        for ref in re.findall(r'`((?:\.\./)?(?:references/)?[A-Za-z0-9_-]+\.md)`', line):
            cands = [f'{here}/{ref}', f'{root}/{ref}']
            ok = next((c for c in cands if exists(HEAD, re.sub(r'[^/]+/\.\./', '', c))), None)
            key = (ref, bool(ok))
            if key in seen:
                continue
            seen.add(key)
            bad += 0 if ok else 1
            print(f'  {"resolves" if ok else "DANGLING"}  {path.split("/")[-1]}:{n}  `{ref}` -> {ok or cands[0]}')
        for name in re.findall(r'\*\*([a-z][a-z0-9]*(?:-[a-z0-9]+)+)\*\*', line):
            key = (name, name in all_skills)
            if key in seen:
                continue
            seen.add(key)
            bad += 0 if name in all_skills else 1
            print(f'  {"resolves" if name in all_skills else "DANGLING"}  {path.split("/")[-1]}:{n}  **{name}** -> skills/{name}/SKILL.md')
print(f'\ndangling references: {bad}')
