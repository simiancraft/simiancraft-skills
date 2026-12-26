#!/usr/bin/env python3
"""scene-compare-v3.py <scenes over main's production files> <scenes at the reviewed commit> <scenes at the head>
One Markdown row a scene from three outputs of the scene probe (v3). Per output: what stood after the
last start and whether a start changed its index, the rescue refs after the last start, the lines each
start logged, and, for each ref, how much of the work tree and of the index it holds and what the
documented recovery (`git stash apply --index <ref>`, then `git read-tree <ref>^2`, in a checkout of
`<ref>^1`) gave back. "exact" means both commands exit 0, the status and the index entries are the
lane's as they stood, every file is back byte for byte, and no other file came with them."""
import sys, re
def load(p):
    d = {}; cur = None
    for l in open(p).read().split('\n'):
        if l.startswith('## '): cur = l[3:6]; d[cur] = {'title': l[7:], 'lines': []}
        elif cur and l: d[cur]['lines'].append(l)
    return d
def brief(sc):
    L = sc['lines']
    last = max(int(m.group(1)) for l in L if (m := re.match(r'after (\d)  rescue refs', l)))
    lanes = [re.sub(r'^after \d  (\S+): (stands|gone).*', r'\1 \2', l) for l in L if l.startswith(f'after {last}  issue-')]
    changed = [int(m.group(1)) for l in L if (m := re.match(r'after (\d)  issue-\S+: stands.*CHANGED by this start', l))]
    scratch = any('scratch in its git directory: ' in l and not l.endswith('none') for l in L if l.startswith(f'after {last}  issue-'))
    refs = [int(l.rsplit(': ', 1)[1]) for l in L if l.startswith(f'after {last}  rescue refs')][0]
    logs = '/'.join(m.group(1) for l in L if (m := re.match(r'start \d log \((\d+) line', l)))
    out = '; '.join(lanes)
    if changed: out += f"; **index changed by start {', '.join(map(str, sorted(set(changed))))}**"
    if scratch: out += '; scratch left in the git directory'
    out += f'; {refs} ref(s)' if refs else '; no ref'
    out += f'; lines logged at each start: {logs}'
    why = sorted(set(m.group(1) for l in L if (m := re.search(r'leaving \S+: its uncommitted work could not be kept under a ref \((.*)\)$', l))))
    if why: out += '; refused: ' + '; '.join(re.sub(r"lstat '.*'", 'lstat <path>', w) for w in why)
    marks = [m.group(1) for l in L if l.startswith('before  ') and (m := re.search(r'; marks \[(.*)\]$', l))]
    if marks: out = f'marks before the first start: {marks[0]}; ' + out
    # per-ref facts are read from the block after the last start
    tail = L[max(i for i, l in enumerate(L) if l.startswith(f'after {last}  rescue refs')):]
    wt = [m.group(1) for l in tail if (m := re.search(r'work tree of \S+ as it stood before start 1: (\d+ of \d+)', l))]
    nothold = sorted(set(re.sub(r'.*not held: ', '', l) for l in tail if 'not held:' in l))
    idx = [m.group(1) for l in tail if (m := re.search(r"index of \S+ as it stood [^:]*: (\d+ of \d+) entr", l))]
    noidx = any('no second parent holds it' in l for l in tail)
    rec = []
    for l in tail:
        m = re.search(r'recovery to (\S+) as it stood ([^:]*): (.*)', l)
        if not m: continue
        r = m.group(3)
        files = re.search(r'(\d+) of (\d+) file', r)
        exact = r.startswith('stash apply --index exit 0,') and 'read-tree exit 0' in r and 'status as it was' in r and 'index entries as they were' in r and files and files.group(1) == files.group(2) and 'extra:' not in r
        if 'not a stash-like commit' in r: r = 'refused (not a stash-like commit)'
        rec.append((m.group(1) + ' ' + m.group(2), 'exact' if exact else r))
    if wt: out += '; work tree held: ' + ', '.join(wt) + (f" (not held: {'; '.join(nothold)})" if nothold else '')
    if idx: out += '; index held: ' + ', '.join(idx)
    elif noidx: out += '; index held by no commit'
    if rec:
        ex = [w for w, r in rec if r == 'exact']
        ne = [(w, r) for w, r in rec if r != 'exact']
        if ex: out += f"; recovery exact ({len(ex)} ref(s))"
        seen = set()
        for w, r in ne:
            if (w, r) in seen: continue
            seen.add((w, r)); out += f'; recovery of {w}: {r}'
    for l in tail:
        if l.startswith(f'after {last}  the text that was in the index alone'):
            out += '; staged-only text: ' + ('**lost (held by no ref and no index)**' if 'lists it' in l else ("in the lane's index" if "in the lane's index" in l else 'held by a ref'))
    return out.replace('|', '\\|')
m, r, h = (load(p) for p in sys.argv[1:4])
print('| Scene | Over `main`\'s production files | At the reviewed commit | At the head |'); print('|---|---|---|---|')
n_mr = n_rh = n_mh = 0
for k in h:
    e_mr = m[k]['lines'] == r[k]['lines']; e_rh = r[k]['lines'] == h[k]['lines']; e_mh = m[k]['lines'] == h[k]['lines']
    n_mr += e_mr; n_rh += e_rh; n_mh += e_mh
    print(f"| {k} {h[k]['title']} | {brief(m[k])} | {'same lines as over `main`' if e_mr else brief(r[k])} | {'same lines as over `main`' if e_mh else 'same lines as at the reviewed commit' if e_rh else brief(h[k])} |")
print(f'\n{len(h)} scenes. Same lines over `main` and at the head: {n_mh}. Same lines at the reviewed commit and at the head: {n_rh}. Same lines over `main` and at the reviewed commit: {n_mr}.')
# Tallies, a column: read from each scene's own lines, not from the cells above.
def tally(d):
    t = {'a rescue ref and every work tree file in it': [], 'a rescue ref that misses a work tree file': [], 'no ref, lane stands': [], 'no ref, lane gone': [], 'recovery exact': [], 'recovery not exact': [], 'refused to keep the work': []}
    for k, sc in d.items():
        b = brief(sc)
        primary = b.split(';')[1] if b.startswith('marks before') else b.split(';')[0]
        if 'no ref' in b: t['no ref, lane stands' if ' stands' in primary else 'no ref, lane gone'].append(k)
        elif '(not held:' in b: t['a rescue ref that misses a work tree file'].append(k)
        else: t['a rescue ref and every work tree file in it'].append(k)
        if 'recovery of' in b: t['recovery not exact'].append(k)
        elif 'recovery exact' in b: t['recovery exact'].append(k)
        if '; refused: ' in b: t['refused to keep the work'].append(k)
    return t
for name, d in (("over `main`'s production files", m), ('at the reviewed commit', r), ('at the head', h)):
    print(f'\nTally {name}:')
    for what, ks in tally(d).items(): print(f"- {what}: {len(ks)}{' (' + ', '.join(ks) + ')' if ks else ''}")
print('\nScenes whose lines differ between the reviewed commit and the head: ' + ', '.join(k for k in h if r[k]['lines'] != h[k]['lines']))
