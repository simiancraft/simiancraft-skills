"""Counts the scenes whose answers differ between two outputs of a consumer probe.

python3 <this file> <first output> <second output> [any third word lists each differing scene].
Version 2: scene numbers of any width (the fourth probe runs past 99), and the groups are the
probe's versions: 01 to 51, 52 to 89, 90 on.
"""
import re
import sys


def load(path):
    scenes = {}
    for row in open(path):
        match = re.match(r'^(\d+)   (before the catch-up|after the catch-up): +(.*)$', row.rstrip('\n'))
        if match:
            scenes.setdefault(match.group(1), {})[match.group(2)[:6].strip()] = match.group(3)
    return scenes


first, second = load(sys.argv[1]), load(sys.argv[2])
differ = [key for key in sorted(first, key=int) if first[key] != second.get(key)]
groups = [('01 to 51', 1, 51), ('52 to 89', 52, 89), ('90 on', 90, 10**6)]
parts = []
for name, low, high in groups:
    held = [key for key in differ if low <= int(key) <= high]
    parts.append(f'among {name}: {len(held)} ({" ".join(held)})')
print(f'{sys.argv[1]} against {sys.argv[2]}: {len(first)} scenes, {len(differ)} differ; ' + '; '.join(parts))
if len(sys.argv) > 3:
    for key in differ:
        was, now = first[key], second.get(key, {})
        print(' ', key, '|', was.get('before'), '/', was.get('after'), '=>', now.get('before'), '/', now.get('after'))
