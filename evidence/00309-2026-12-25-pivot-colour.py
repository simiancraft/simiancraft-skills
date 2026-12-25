#!/usr/bin/env python3
"""Reads the fixture's pivot (the near-white dot at the centre of the canvas) in every frame of a GIF.

The case's smear figure averages over 8 px blocks and takes a share of a frame, so a small mark
that changes colour barely moves it. This prints the centre pixel of each GIF over all its frames,
beside the same pixel of the source frames.

usage: python3 -I pivot-colour.py <dir> <source frames dir> <gif> [<gif> ...]   (gif paths relative to <dir>)
"""
import sys
from pathlib import Path

from PIL import Image

root, frames = Path(sys.argv[1]), Path(sys.argv[2])
source = {Image.open(p).convert("RGB").getpixel((480, 270)) for p in sorted(frames.glob("f*.png"))}
print(f"source frames ({len(list(frames.glob('f*.png')))}), pixel (480, 270) of 960x540: {sorted(source)}")
for name in sys.argv[3:]:
    im = Image.open(root / name)
    centre = (im.size[0] // 2, im.size[1] // 2)
    seen = set()
    for index in range(im.n_frames):
        im.seek(index)
        seen.add(im.convert("RGB").getpixel(centre))
    print(f"{name}: {im.size[0]}x{im.size[1]}, {im.n_frames} frames, pixel {centre}: {sorted(seen)}")
