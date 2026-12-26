#!/usr/bin/env python3
"""scene-compare.py <scenes over main's production files> <scenes at the head>
Prints one Markdown row a scene from two outputs of the scene probe: what stood after the first
start, how many rescue refs the issue had after the last start, how many files of the work tree the
ref held, and how many lines the second start logged."""
import sys, re
def load(p):
    d = {}; cur = None
    for l in open(p).read().split('\n'):
        if l.startswith('## '): cur = l[3:6]; d[cur] = {'title': l[7:], 'lines': []}
        elif cur and l: d[cur]['lines'].append(l)
    return d
def brief(sc):
    L = sc['lines']
    lanes = [re.sub(r'^after 1  (\S+): (stands|gone).*', r'\1 \2', l) for l in L if l.startswith('after 1  issue-')]
    staged = any(l.startswith('after 1  issue-') and re.search(r'\[A\.', l) for l in L)
    last = max(int(m.group(1)) for l in L if (m := re.match(r'after (\d)  rescue refs', l)))
    refs = [int(l.rsplit(': ', 1)[1]) for l in L if l.startswith(f'after {last}  rescue refs')][0]
    held = sorted(set(re.sub(r'.*work tree of (\S+) as it stood before start 1: (\d+ of \d+).*', r'\2 of \1', l)
                      for l in L if 'as it stood before start 1' in l and 'not held' not in l))
    nothold = sorted(set(re.sub(r'.*not held: ', '', l) for l in L if 'not held:' in l and re.search(r'work tree of (\S+) as', l)))
    second = [int(m.group(1)) for l in L if (m := re.match(r'start 2 log \((\d+) line', l))][0]
    out = '; '.join(lanes) + ('; everything staged' if staged else '')
    out += f'; {refs} ref(s)' if refs else '; no ref'
    if held: out += '; holds ' + ', '.join(held) + ' file(s)'
    out += f'; start 2 logs {second} line(s)'
    return out
b, h = load(sys.argv[1]), load(sys.argv[2])
print('| Scene | Over `main`\'s production files | At the head |'); print('|---|---|---|')
same = 0
for k in h:
    eq = b[k]['lines'] == h[k]['lines']; same += eq
    print(f"| {k} {h[k]['title']} | {brief(b[k])} | {'same output, line for line' if eq else brief(h[k])} |")
print(f'\n{same} of {len(h)} scenes print the same lines at both; {len(h) - same} differ.')
