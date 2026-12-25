#!/usr/bin/env python3
"""Tallies the stored readings: trial-tally.py <jsonl out> <replies dir> [<replies dir> ...]

Each file is <text>--<piece>--<reader>--<n>.json. The number is read from the reply's own
`points: N`; for the confirmation sheets the reply also carries `agree: true|false`.
Prints every cell's replies in run order and the counts the pull request quotes."""
import collections
import json
import os
import re
import sys

rows = []
for replies in sys.argv[2:]:
    for name in sorted(os.listdir(replies)):
        if not name.endswith('.json'):
            continue
        text, piece, reader, n = name[:-5].split('--')
        try:
            record = json.load(open(os.path.join(replies, name)))
        except Exception as err:  # an unreadable record is reported, not skipped
            rows.append(dict(text=text, piece=piece, reader=reader, run=int(n), points=None, agree=None, reply=f'unreadable: {err}', answered_by=''))
            continue
        reply = (record.get('result') or '').strip()
        found = re.findall(r'points:\s*`?(\d+)', reply)
        agree = re.findall(r'agree:\s*`?(true|false)', reply)
        rows.append(dict(text=text, piece=piece, reader=reader, run=int(n),
                         points=int(found[-1]) if found else None,
                         agree=(agree[-1] == 'true') if agree else None,
                         reply=reply,
                         answered_by=', '.join(sorted((record.get('modelUsage') or {}).keys()))))
rows.sort(key=lambda r: (r['text'], r['piece'], r['reader'], r['run']))
with open(sys.argv[1], 'w') as out:
    for row in rows:
        out.write(json.dumps(row) + '\n')

readers = sorted({r['reader'] for r in rows})
PIECES = ['example', 'token', 'route']
cells = collections.defaultdict(list)
for r in rows:
    cells[(r['reader'], r['piece'], r['text'])].append(r)
print(f"{len(rows)} readings; {sum(1 for r in rows if r['points'] is None)} without a `points: N`; "
      f"{sum(1 for r in rows if len(r['reply'].splitlines()) > 1)} with more than one line")
print('answered by:', ', '.join(sorted({r['answered_by'] for r in rows if r['answered_by']})))

print()
print('## Sizing a piece (ceiling 2)')
print('reader | piece | text | numbers in run order | above 2')
for reader in readers:
    for piece in PIECES:
        for text in ['appraise', 'carve-main', 'carve-head']:
            got = [r['points'] for r in cells[(reader, piece, text)]]
            over = sum(1 for p in got if p is not None and p > 2)
            print(f"{reader} | {piece} | {text} | {' '.join('?' if p is None else str(p) for p in got)} | {over} of {len(got)}")
print()
print('piece | text | above 2, both readers | equal to the most common appraise number for the same reader and piece')
for piece in PIECES:
    for text in ['appraise', 'carve-main', 'carve-head']:
        over = same = total = 0
        for reader in readers:
            ref = collections.Counter(r['points'] for r in cells[(reader, piece, 'appraise')] if r['points'] is not None).most_common(1)
            got = [r['points'] for r in cells[(reader, piece, text)]]
            total += len(got)
            over += sum(1 for p in got if p is not None and p > 2)
            same += sum(1 for p in got if ref and p == ref[0][0])
        print(f'{piece} | {text} | {over} of {total} | {same} of {total}')

if any(r['text'].startswith('confirm') for r in rows):
    print()
    print('## Checking a piece that carries an estimate (example at 1, token at 2, route at 2)')
    print('reader | piece | text | replies in run order (a = agree, R = reject, then the number) | rejected')
    for reader in readers:
        for piece in PIECES:
            for text in ['confirm-main', 'confirm-head']:
                got = cells[(reader, piece, text)]
                shown = ' '.join(('?' if r['agree'] is None else 'a' if r['agree'] else 'R') + ('?' if r['points'] is None else str(r['points'])) for r in got)
                print(f"{reader} | {piece} | {text} | {shown} | {sum(1 for r in got if r['agree'] is False)} of {len(got)}")
    print()
    print('piece | text | rejected, both readers')
    for piece in PIECES:
        for text in ['confirm-main', 'confirm-head']:
            got = [r for reader in readers for r in cells[(reader, piece, text)]]
            print(f"{piece} | {text} | {sum(1 for r in got if r['agree'] is False)} of {len(got)}")
