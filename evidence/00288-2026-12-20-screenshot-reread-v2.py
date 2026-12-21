#!/usr/bin/env python3
"""Reads the stored screenshots again with Pillow and numpy, sharing no code with the kit.
Version 2 adds the slip between successive masks of the moving strip, the same read on the strip
committed as a test fixture (with its masks shifted, too), and the dead-feed control screenshots.
usage: reread-v2.py <dir with green-ball-camera.png, person-{feed,mask,out}.png,
       empty-scene-{feed,mask,out,strip}.png, moving-subject-strip.png>
       <committed moving-subject-strip.png> [dead-feed control feed.png ...]"""
import sys, hashlib
from pathlib import Path
import numpy as np
from PIL import Image

d = Path(sys.argv[1])
GROUND = np.array([205, 208, 212]); MAGENTA = np.array([255, 0, 255])
def load(name):
    p = d / name
    a = np.asarray(Image.open(p).convert('RGB')).astype(int)
    print(f"{name}: {a.shape[1]}x{a.shape[0]} sha256 {hashlib.sha256(p.read_bytes()).hexdigest()[:16]}")
    return a
def near(a, colour, tol): return (np.abs(a - colour).max(axis=2) <= tol)
def core(subject, depth):
    c = subject.copy()
    c[:, :depth] = False; c[:, -depth:] = False; c[:depth, :] = False; c[-depth:, :] = False
    c[:, depth:] &= subject[:, :-depth]; c[:, :-depth] &= subject[:, depth:]
    c[depth:, :] &= subject[:-depth, :]; c[:-depth, :] &= subject[depth:, :]
    return c
def read(frame, mask, depth):
    subject = ~near(frame, GROUND, 24)
    c = core(subject, depth)
    edge = ((subject != mask) & ~c).sum() / subject.sum()
    xs = np.nonzero(subject)[1]
    return subject, int(subject.sum()), int(mask.sum()), xs.mean(), (mask & c).sum() / c.sum(), edge

print("== green-ball ==")
cam = load('green-ball-camera.png')
green = (cam[:, :, 1] - np.maximum(cam[:, :, 0], cam[:, :, 2]) >= 60).sum()
print(f"green px (green leads red and blue by 60): {green} of {cam.shape[0] * cam.shape[1]}")

print("\n== person ==")
feed, mask, out = load('person-feed.png'), load('person-mask.png'), load('person-out.png')
m = near(mask, np.array([255, 255, 255]), 8)
subject, area, kept, cx, interior, edge = read(feed, m, 6)
print(f"subject {area} px, mask {kept} px, interior kept {interior * 100:.1f}%, edge disagreement {edge * 100:.1f}%")
replaced = near(out, MAGENTA, 8)
print(f"subject kept: {(subject & ~replaced).sum()} of {area}")
print(f"ground replaced: {(~subject & replaced).sum()} of {(~subject).sum()}")
print(f"kept px that differ from the feed by more than 2: {((np.abs(out - feed).max(axis=2) > 2) & ~replaced).sum()}")
print(f"px that are neither mask-white nor replaced: {(~m & ~replaced).sum()}; both: {(m & replaced).sum()}")
print(f"mask px that are neither pure black nor pure white: {(~near(mask, np.array([0,0,0]), 0) & ~near(mask, np.array([255,255,255]), 0)).sum()}")

print("\n== empty-scene ==")
feed, mask, out, strip = (load(f'empty-scene-{n}.png') for n in ('feed', 'mask', 'out', 'strip'))
luma = 0.299 * feed[:, :, 0] + 0.587 * feed[:, :, 1] + 0.114 * feed[:, :, 2]
print(f"feed brightness spread {luma.std():.1f}")
print(f"mask px not exactly black: {(mask.max(axis=2) != 0).sum()} of {mask.shape[0] * mask.shape[1]}")
print(f"composite px not exactly rgb(255, 0, 255): {(np.abs(out - MAGENTA).max(axis=2) != 0).sum()} of {out.shape[0] * out.shape[1]}")
lower = strip[strip.shape[0] // 2:]
print(f"strip lower half (twelve masks) px not exactly black: {(lower.max(axis=2) != 0).sum()} of {lower.shape[0] * lower.shape[1]}")
upper = strip[:strip.shape[0] // 2]
print("strip upper half, brightness spread per tile: " + ", ".join(f"{(0.299*t[:,:,0]+0.587*t[:,:,1]+0.114*t[:,:,2]).std():.1f}" for t in np.split(upper, 12, axis=1)))

print("\n== moving-subject ==")
strip = load('moving-subject-strip.png')
h = strip.shape[0] // 2
print("frame  subject x  subject px  mask px  interior  edge  mask/subject")
rows = []
for i in range(12):
    f = strip[:h, i * 320:(i + 1) * 320]; k = near(strip[h:, i * 320:(i + 1) * 320], np.array([255, 255, 255]), 127)
    _, area, kept, cx, interior, edge = read(f, k, 3)
    rows.append((cx, kept / area, edge))
    print(f"{i:5d}  {cx:9.1f}  {area:10d}  {kept:7d}  {interior * 100:7.1f}%  {edge * 100:4.1f}%  {kept / area:.4f}")
cxs = [r[0] for r in rows]
print(f"subject travel {max(cxs) - min(cxs):.1f} tile px (limit: at least 20)")
print(f"largest jump in mask size between successive frames {max(abs(a[1] - b[1]) for a, b in zip(rows, rows[1:])) * 100:.1f}% of the subject (limit 8.0)")
print(f"largest jump in the edge figure between successive frames {max(abs(a[2] - b[2]) for a, b in zip(rows, rows[1:])) * 100:.1f} points (limit 8.0)")
print(f"lowest interior and highest edge are in the table above (limits 97.0% and 20.0%)")

import math
def tiles(strip):
    h = strip.shape[0] // 2
    return [(~near(strip[:h, i * 320:(i + 1) * 320], GROUND, 24), near(strip[h:, i * 320:(i + 1) * 320], np.array([255, 255, 255]), 127)) for i in range(12)]
def shifted(mask, dx):
    out = np.zeros_like(mask)
    if dx > 0: out[:, dx:] = mask[:, :-dx]
    elif dx < 0: out[:, :dx] = mask[:, -dx:]
    else: out = mask.copy()
    return out
def slips(pairs):
    """Per tile: the share of the subject's area on which this mask and the one before differ once
    this one is slid back by the whole-pixel move of the subject's mean x (halves round up)."""
    found, before = [], None
    for subject, mask in pairs:
        cx = np.nonzero(subject)[1].mean()
        if before is None: found.append(0.0)
        else:
            slide = math.floor(cx - before[1] + 0.5)
            w = mask.shape[1]
            if slide >= 0: a, b = before[0][:, :w - slide], mask[:, slide:]
            else: a, b = before[0][:, -slide:], mask[:, :w + slide]
            found.append((a != b).sum() / subject.sum())
        before = (mask, cx)
    return found
def show(label, pairs):
    s = slips(pairs)
    print(f"{label}\n   slip %: " + " ".join(f"{v * 100:.1f}" for v in s))
    rest = s[1:]
    print(f"   over the 11 pairs: {min(rest) * 100:.1f} to {max(rest) * 100:.1f}; {sum(v > 0.16 for v in rest)} of 11 over 16.0")
print()
show("slip between successive masks, the run's strip", tiles(strip))

print("\n== the strip committed as a test fixture ==")
p = Path(sys.argv[2]); pinned = np.asarray(Image.open(p).convert('RGB')).astype(int)
print(f"{pinned.shape[1]}x{pinned.shape[0]}, {p.stat().st_size} bytes, sha256 {hashlib.sha256(p.read_bytes()).hexdigest()}")
print(f"pixels that differ from the run's strip above: {(np.abs(pinned - strip).max(axis=2) > 0).sum()}")
base = tiles(pinned)
show("as it is", base)
for n in (2, 1, 3):
    show(f"masks {n} px right on even tiles, {n} px left on odd tiles", [(s, shifted(m, n if i % 2 == 0 else -n)) for i, (s, m) in enumerate(base)])
show("masks 2 px right on every tile", [(s, shifted(m, 2)) for s, m in base])

if len(sys.argv) > 3: print("\n== dead-feed control screenshots ==")
for name in sys.argv[3:]:
    p = Path(name); a = np.asarray(Image.open(p).convert('RGB')).astype(int)
    luma = 0.299 * a[:, :, 0] + 0.587 * a[:, :, 1] + 0.114 * a[:, :, 2]
    print(f"{p.name}: {a.shape[1]}x{a.shape[0]}, brightness spread {luma.std():.1f}, distinct colours {len(np.unique(a.reshape(-1, 3), axis=0))}")
