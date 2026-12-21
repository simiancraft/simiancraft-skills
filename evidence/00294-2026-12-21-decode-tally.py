#!/usr/bin/env python3
"""Counts, over the transcripts given, every recording that was pulled and decoded: each place a
transcript prints nb_frames (what the container lists) followed by nb_read_frames (what ffprobe
decoded). Lines quoted from the reference (they start with "    |") are left out. A pull that
could not be opened prints no nb_frames line and is counted apart by its "moov atom" line.

usage: python3 -I 00294-2026-12-21-decode-tally.py <transcript>...
"""
import os, re, sys
tot = eq = ne = moov = first = 0
for p in sys.argv[1:]:
    lines = [l for l in open(p, encoding='utf-8', errors='replace').read().splitlines() if not l.startswith('    |')]
    text = '\n'.join(lines)
    pairs = [(int(a), int(b)) for a, b in re.findall(r'nb_frames=(\d+)\s+nb_read_frames=(\d+)', text)]
    m = text.count('moov atom not found')
    e = sum(1 for a, b in pairs if a == b)
    f = 0
    if 'first-boot-trial' in os.path.basename(p):
        # the first recording of the boot that produced a file
        f = 1 if pairs else 0
    tot += len(pairs); eq += e; ne += len(pairs) - e; moov += m; first += f
    bad = [f'{b} of {a}' for a, b in pairs if a != b]
    print(f'{os.path.basename(p)}: {len(pairs)} decoded, {e} with equal counts' + (f'; UNEQUAL: {", ".join(bad)}' if bad else '') + (f'; {m} pull(s) that could not be opened' if m else ''))
print(f'\ntotal: {tot} recordings decoded; {eq} with nb_read_frames equal to nb_frames; {ne} unequal; {moov} pulls made before the stop could not be opened (expected; section F of the probes)')
print(f'first file of a first boot among them: {first} (the first-boot trial transcripts, one each)')
