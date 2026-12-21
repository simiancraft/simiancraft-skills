#!/usr/bin/env python3
# Compare a new transcript with the stored transcript of the same script from an earlier commit, after replacing
# the fields that differ from run to run: times, dates, commit ids, ports, serials, bounds, process and record ids,
# sizes in bytes, and temporary names. Prints the count of lines only in the old and only in the new, and the lines.
# usage: python3 -I 00293-2026-12-21-compare-transcripts.py <label> <old file> <new file> [max lines to print]
import sys, re, difflib
label, old, new = sys.argv[1:4]; cap = int(sys.argv[4]) if len(sys.argv) > 4 else 60
SUBS = [
    (r'\b[0-9a-f]{40}\b', '<commit>'), (r'\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(\.\d+)?Z', '<date>'), (r'\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d+)?', '<date>'),
    (r'emulator-55\d\d', 'emulator-<port>'), (r'(?<![0-9a-zA-Z])55\d\d(?!\d)', '<port>'), (r'(?<!\d)46\d{3}(?!\d)', '<mport>'), (r'adb-<port>|maestro-<port>', '<wrapper>'),
    (r'^\s*\d+ ms\b', '<t> ms'), (r'\b\d+(\.\d+)? ?ms\b', '<n> ms'), (r'\b\d+(\.\d+)? s\b', '<n> s'), (r'about \d+(\.\d+)? s', 'about <n> s'),
    (r'bounds=\[\d+,\d+\]\[\d+,\d+\]', 'bounds=<b>'), (r'\[\d+,\d+\]\[\d+,\d+\]', '<b>'), (r'\bpid[= ]\d+', 'pid=<n>'), (r'\b(kill|TotalTime:|WaitTime:|ThisTime:) \d+', r'\1 <n>'),
    (r'ActivityRecord\{[0-9a-f]+', 'ActivityRecord{<id>'), (r'\bt\d+\}', 't<n>}'), (r'\b\d+ bytes\b', '<n> bytes'), (r'host-\d+', 'host-<n>'),
    (r'\(\d+ nodes with', '(<n> nodes with'), (r'Bundled <n> ms [^ ]+ \(\d+ modules?\)', 'Bundled <n> ms <entry> (<n> modules)'), (r'rose \d+ -> \d+', 'rose <a> -> <b>'),
    (r'bundle lines \d+ -> \d+', 'bundle lines <a> -> <b>'), (r'\b\d{2}:\d{2}:\d{2}\.\d{3}\b', '<clock>'), (r'\b\d{2}-\d{2} <clock>\s+\d+\s+\d+', '<logcat stamp>'),
    (r'xflg=0x[0-9a-f]+', 'xflg=<x>'), (r'0x[0-9a-f]{6,}', '0x<hex>'), (r'/data/app/~~[^ /]+(/[^ /]+)?', '/data/app/<dir>'), (r'/tmp/proof-231|<scratch>', '<scratch>'), (r'lines=\d+ \(was \d+\)', 'lines=<a> (was <b>)'), (r'\b\d{10,13}\b', '<epoch>'),
]
def norm(path):
    out = []
    for l in open(path, errors='replace').read().split('\n'):
        for a, b in SUBS: l = re.sub(a, b, l)
        out.append(l.rstrip())
    return out
a, b = norm(old), norm(new)
d = [l for l in difflib.unified_diff(a, b, lineterm='', n=0) if not l.startswith(('---', '+++', '@@'))]
minus, plus = [l for l in d if l.startswith('-')], [l for l in d if l.startswith('+')]
print(f'== {label}: {len(a)} lines in the earlier transcript, {len(b)} in the new one; after normalising, {len(minus)} lines only in the earlier and {len(plus)} only in the new')
for l in d[:cap]: print('   ' + l[:300])
if len(d) > cap: print(f'   ... {len(d) - cap} more differing lines not printed')
