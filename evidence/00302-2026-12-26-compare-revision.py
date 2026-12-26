#!/usr/bin/env python3
"""Compares transcripts stored on the evidence branch, read with git show; nothing is written.

  python3 <this file> <evidence commit>      from any clone that holds that commit

For each probe, the transcript captured at one commit beside the transcript captured at another,
with the five header lines and the closing exit line left out and 40-character commit ids replaced
by a word. It prints how many lines differ, and which scenes or rows differ: in any printed line,
and in an answer line (a "returned" answer, or a walk's "reported" and "followed" line).
"""
import re
import subprocess
import sys

rev = sys.argv[1]


def read(name):
    text = subprocess.run(['git', 'show', f'{rev}:evidence/{name}'], capture_output=True, text=True, check=True).stdout
    lines = text.split('\n')[5:]
    lines = [re.sub(r'[0-9a-f]{40}', '<commit>', line) for line in lines if not re.fullmatch(r'\[exit \d+\]|# exit: \d+', line)]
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
        if key and not re.match(r'\d+ (scenes|rows)', line) and not re.match(r'\s+\d+  \w', line):
            found[key].append(line)
    return found


def answers(block):
    return [line for line in block if 'returned' in line or 'reported' in line or 'followed' in line]


D = '00302-2026-12-26-'
pairs = [
    # The scripts stored before this revision, at the reviewed commit and at the head.
    ('freshness-scenes-v3', 'scene', 'freshness-scenes-v3-at-109267b', 'freshness-scenes-v3-at-1052cc1'),
    ('catch-up-probe', 'scene', 'catch-up-probe-at-109267b', 'catch-up-probe-at-1052cc1'),
    ('operand-table-v3', 'row', 'operand-table-v3-at-109267b', 'operand-table-v3-at-1052cc1'),
    ('real-load', 'row', 'real-load-at-109267b', 'real-load-at-1052cc1'),
    ('real-load-added', 'row', 'real-load-added-at-109267b-02', 'real-load-added-at-1052cc1'),
    ('escaped-quote-load', 'row', 'escaped-quote-load-at-109267b', 'escaped-quote-load-at-1052cc1'),
    # The scripts written for this revision.
    ('freshness-scenes-v4', 'scene', 'freshness-scenes-v4-at-109267b', 'freshness-scenes-v4-at-1052cc1'),
    ('freshness-scenes-v4', 'scene', 'freshness-scenes-v4-at-43e26be', 'freshness-scenes-v4-at-1052cc1'),
    ('catch-up-probe-v2', 'scene', 'catch-up-probe-v2-at-109267b', 'catch-up-probe-v2-at-1052cc1'),
    ('catch-up-probe-v2', 'scene', 'catch-up-probe-v2-at-43e26be', 'catch-up-probe-v2-at-1052cc1'),
    ('spread-load', 'row', 'spread-load-at-109267b', 'spread-load-at-1052cc1'),
]
print(f'evidence commit {rev}')
for probe, word, left, right in pairs:
    x, y = read(f'{D}{left}.txt'), read(f'{D}{right}.txt')
    differing = sum(1 for i in range(max(len(x), len(y))) if (x[i] if i < len(x) else None) != (y[i] if i < len(y) else None))
    bx, by = blocks(x, word), blocks(y, word)
    whole = [k for k in by if bx.get(k) != by[k]]
    answer = [k for k in by if answers(bx.get(k, [])) != answers(by[k])]
    print(f'\n{probe}: {left} ({len(x)} lines) against {right} ({len(y)} lines)')
    print(f'  {differing} lines differ at the same line number; {len(by)} {word}s, {len(whole)} differ in any line, {len(answer)} in an answer line')
    print(f'  any line:    {" ".join(whole) or "none"}')
    if answer != whole:
        print(f'  answer line: {" ".join(answer) or "none"}')
    for k in whole:
        was = ' / '.join(line.strip() for line in bx.get(k, [])[1:])
        now = ' / '.join(line.strip() for line in by[k][1:])
        if len(whole) <= 12:
            print(f'    {word} {k}  {by[k][0].split(None, 2)[2] if len(by[k][0].split(None, 2)) > 2 else ""}')
            print(f'        left:  {was}')
            print(f'        right: {now}')
