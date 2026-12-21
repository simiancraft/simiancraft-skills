#!/usr/bin/env python3
# Read-only tally over sequence-walk transcripts: per image, delay, and starting state, how many trials exited 0 with
# the expected step statuses, the assertion completed, and the first screen up afterward; the one-flow control per
# delay; the no-line cases; the seconds each block took; and each transcript's own closing tally.
# usage: python3 -I 00293-2026-12-21-sequence-tally.py <transcript>...
import sys, re, collections
rows = collections.OrderedDict(); one = collections.OrderedDict(); notes = []
for path in sys.argv[1:]:
    t = open(path).read(); name = path.split('/')[-1]
    api = re.search(r'image (\d+) ', t).group(1)
    commit = re.search(r'Commit under proof: ([0-9a-f]{40})', t).group(1)
    cur = None
    for l in t.split('\n'):
        m = re.match(r'\s+(menu-due|nothing-over|onboarding|one-flow)\.(\d+)\.(\d+) before: (.*)', l)
        if m: cur = {'kind': m.group(1), 'd': int(m.group(2)), 't': m.group(3), 'before': m.group(4), 'lines': [], 'checks': []}; continue
        if cur is None: continue
        cur['lines'].append(l)
        m = re.search(r'\[the block exit (\d+), ([\d.]+) s after it started; Bundled lines gained (\d+)\]\s+after: (.*)', l)
        if m: cur.update(exit=int(m.group(1)), secs=float(m.group(2)), gained=int(m.group(3)), after=m.group(4))
        m = re.search(r'\[maestro exit (\d+), ([\d.]+) s after the flow started; Bundled lines gained during the flow (\d+)\]\s+at the end: (.*)', l)
        if m: cur.update(exit=int(m.group(1)), secs=float(m.group(2)), gained=int(m.group(3)), after=m.group(4))
        m = re.search(r'menu when the flow ended: (menu=\d); menu (\d+) s later: (menu=\d)', l)
        if m: cur.update(menu_end=m.group(1), menu_later=m.group(3))
        m = re.search(r'CHECK (pass|FAIL): [a-z-]+\.\d+\.\d+: (.*) \((.*)\)$', l)
        if m: cur['checks'].append((m.group(1), m.group(2), m.group(3)))
        last = (cur['kind'] == 'one-flow' and ('the menu is up afterward' in l or 'the menu step ran' in l)) or (cur['kind'] != 'one-flow' and 'afterward the first screen' in l) or (cur['kind'] != 'one-flow' and 'nothing over it afterward' in l)
        if last:
            steps = ' '.join(re.findall(r'Run flow when .*\.\.\. (COMPLETED|SKIPPED|FAILED)', '\n'.join(cur['lines'])))
            a = re.findall(r'Assert that .*\.\.\. (COMPLETED|FAILED)', '\n'.join(cur['lines']))
            cur['steps'] = steps; cur['assert'] = a[-1] if a else 'none'
            (one if cur['kind'] == 'one-flow' else rows).setdefault((api, cur['d'], cur['kind']), []).append(cur); cur = None
    for l in t.split('\n'):
        if re.search(r'checks passed|bundle times|no-line|flows it ran|DevLauncherActivity t<n>|held \d+ ms|before this walk', l): notes.append(f'{name}: {l.strip()}')
    notes.append(f'{name}: commit {commit}, API {api}')
want = {'menu-due': 'SKIPPED COMPLETED', 'nothing-over': 'SKIPPED SKIPPED', 'onboarding': 'COMPLETED COMPLETED'}
print('== the sequence (launch.yaml, the wait, checks.yaml)')
print('API | delay s | starting state | trials | exit 0 | steps as the text says | assertVisible completed | first screen up, no onboarding, no menu | seconds per run')
tot = [0, 0]
for (api, d, kind), tr in sorted(rows.items(), key=lambda kv: (kv[0][0], kv[0][1], ['menu-due', 'nothing-over', 'onboarding'].index(kv[0][2]))):
    n = len(tr); e = sum(x.get('exit') == 0 for x in tr); s = sum(x['steps'] == want[kind] for x in tr); a = sum(x['assert'] == 'COMPLETED' for x in tr)
    f = sum(('first-screen=1' in x.get('after', '') and 'onboarding=0 menu=0' in x.get('after', '')) for x in tr)
    good = sum(x.get('exit') == 0 and x['steps'] == want[kind] and x['assert'] == 'COMPLETED' and 'first-screen=1' in x.get('after', '') and 'onboarding=0 menu=0' in x.get('after', '') for x in tr)
    tot[0] += good; tot[1] += n
    print(f"{api} | {d} | {kind} | {n} | {e} | {s} ({want[kind]}) | {a} | {f} | {', '.join('%.1f' % x.get('secs', -1) for x in tr)}")
print(f'   in all: {tot[0]} of {tot[1]} runs of the sequence passed with the steps the text names')
tools = collections.Counter(re.search(r'tools=\d', x.get('after', 'tools=?')).group(0) for tr in rows.values() for x in tr)
print(f'   tools button after the sequence: {dict(tools)}')
print('== the control (one flow: launchApp, the two conditional steps, assertVisible)')
print('API | delay s | trials | flow failed | steps | Assertion is false printed | menu when the flow ended | menu afterward | seconds per run')
for (api, d, kind), tr in sorted(one.items()):
    n = len(tr); f = sum(x.get('exit') != 0 for x in tr)
    print(f"{api} | {d} | {n} | {f} | {'; '.join(x['steps'] for x in tr)} | {sum('Assertion is false' in chr(10).join(x['lines']) for x in tr)} | {'; '.join(x.get('menu_end', 'n/a') for x in tr)} | {'; '.join(x.get('menu_later', 'n/a') for x in tr)} | {', '.join('%.1f' % x.get('secs', -1) for x in tr)}")
print('== lines of each transcript: closing tally, bundle times, relay, and the no-line cases')
for n in notes: print('   ' + n)
