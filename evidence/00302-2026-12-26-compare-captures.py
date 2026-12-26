#!/usr/bin/env python3
"""Compares transcripts stored on the evidence branch, read with git show; nothing is written.

  python3 <this file> <evidence commit>      from any clone that holds that commit

Part 1: each transcript captured on 2026-12-26 beside the one captured on 2026-12-25 for the same
probe at the commit that held the same staleness.ts, with the five header lines and the closing exit
line left out and 40-character commit ids replaced by a word. Part 2: between two commits of one
capture, the scenes or rows whose printed lines differ (a line's "returned" answer or its log).
"""
import re
import subprocess
import sys

rev = sys.argv[1]


def read(name):
    text = subprocess.run(['git', 'show', f'{rev}:evidence/{name}'], capture_output=True, text=True, check=True).stdout
    lines = text.split('\n')[5:]
    lines = [re.sub(r'[0-9a-f]{40}', '<commit>', line) for line in lines if not re.fullmatch(r'\[?exit \d+\]?', line)]
    while lines and lines[-1] == '':
        lines.pop()
    return lines


def blocks(lines, word):
    found, key = {}, None
    for line in lines:
        m = re.match(rf'{word} (\d+)\s', line)
        if m:
            key = m.group(1)
            found[key] = []
        if key:
            found[key].append(line)
    return found


print(f'evidence commit {rev}')
print('\n1. The same probe, captured on 2026-12-25 and on 2026-12-26')
pairs = [(p, old, new) for p in ['freshness-scenes-v3', 'catch-up-probe', 'operand-table-v3', 'real-load', 'escaped-quote-load'] for old, new in [('3cda604', '109267b'), ('9b2dd0a', '43e26be'), ('751d9d8', '751d9d8')]]
for probe, old, new in pairs:
    a, b = f'00302-2026-12-25-{probe}-at-{old}.txt', f'00302-2026-12-26-{probe}-at-{new}.txt'
    try:
        x, y = read(a), read(b)
    except subprocess.CalledProcessError:
        continue
    differing = sum(1 for i in range(max(len(x), len(y))) if (x[i] if i < len(x) else None) != (y[i] if i < len(y) else None))
    print(f'  {probe:22} {old} ({len(x)} lines) against {new} ({len(y)} lines): {differing} differing lines')

print('\n2. Between commits, in the capture of 2026-12-26')
for probe, word, left, right in [
    ('freshness-scenes-v3', 'scene', '43e26be', '109267b'),
    ('freshness-scenes-v3', 'scene', '751d9d8', '109267b'),
    ('catch-up-probe', 'scene', '43e26be', '109267b'),
    ('catch-up-probe', 'scene', '751d9d8', '109267b'),
    ('operand-table-v3', 'row', '751d9d8', '109267b'),
    ('real-load', 'row', '751d9d8', '109267b'),
]:
    try:
        x = blocks(read(f'00302-2026-12-26-{probe}-at-{left}.txt'), word)
        y = blocks(read(f'00302-2026-12-26-{probe}-at-{right}.txt'), word)
    except subprocess.CalledProcessError:
        print(f'  {probe}: no transcript at {left} or {right}')
        continue
    whole = [k for k in y if x.get(k) != y[k]]
    answer = [k for k in y if [l for l in x.get(k, []) if 'returned' in l or 'reported' in l or 'followed' in l] != [l for l in y[k] if 'returned' in l or 'reported' in l or 'followed' in l]]
    print(f'  {probe:22} {left} against {right}: {len(y)} {word}s; {len(whole)} differ in any line; {len(answer)} differ in an answer line')
    print(f'      any line: {" ".join(whole) or "none"}')
    if answer != whole:
        print(f'      answer line: {" ".join(answer) or "none"}')
