#!/usr/bin/env python3
"""Reads the stored screenshots again with Pillow and numpy, sharing no code with the kit.
usage: reread.py <dir with green-ball-camera.png, person-{feed,mask,out}.png,
       empty-scene-{feed,mask,out,strip}.png, moving-subject-strip.png>"""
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
