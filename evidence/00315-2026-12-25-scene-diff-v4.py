#!/usr/bin/env python3
"""scene-diff-v4.py <scenes at an earlier commit> <scenes at the head> [label of the earlier] [label of the head]
Reads two outputs of the scene probe and prints how many scenes each holds, which scenes read
differently, and for each of those the lines that say what happened at each start: what was logged,
whether the lane stands, how many rescue refs there are, the tree of each ref, and how much of the
working tree a ref holds. A scene's trailing blank line is not compared."""
import sys, re
def load(p):
    d = {}; cur = None
    for l in open(p).read().split('\n'):
        if l.startswith('## '): cur = l[3:6]; d[cur] = [l]
        elif cur is not None and l: d[cur].append(l)
    return d
a, b = load(sys.argv[1]), load(sys.argv[2])
la = sys.argv[3] if len(sys.argv) > 3 else 'earlier'
lb = sys.argv[4] if len(sys.argv) > 4 else 'head'
differ = [k for k in b if a.get(k) != b[k]]
print(f'scenes: {len(a)} at {la}, {len(b)} at {lb}; same lines in {len(b) - len(differ)}; different in {len(differ)}: {" ".join(differ)}')
keep = re.compile(r'^(before|start \d log|      leaving|    reconcile: #|after \d  issue|after \d  rescue refs|      tree:|      work tree of|      index of|      recovery|between)')
for k in differ:
    print(f'\n{b[k][0]}')
    for tag, d in ((la, a), (lb, b)):
        for l in d.get(k, ['', '(no such scene)'])[1:]:
            if keep.match(l): print(f'  {tag:8} | {l.strip()}')
