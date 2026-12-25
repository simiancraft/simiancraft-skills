#!/usr/bin/env python3
"""Reads the optimization smoke case's GIFs back with other tools than the case uses.

The case reads GIF blocks with its own parser and decodes frames with the ffmpeg it encodes with.
This script decodes every GIF with Pillow, reads loop and delays from Pillow, and recomputes the
case's two difference figures with numpy: the mean difference of a channel, and the share of 8 px
blocks whose average colour is more than 8 levels off in some channel ("smeared"). The source
frames are scaled to the GIF's width twice: by the ffmpeg on the PATH (lanczos, as the case
scales them, but a different build) and by Pillow's own Lanczos filter. It also finds the ball
(r > 235, g > 180, b < 60) in each frame and prints the turn between frames, the wrap included,
and reads the comparison sheet and the two browser screenshots.

usage: python3 -I gif-read-back.py <scratch>/playwright-gif-capture/smoke/optimization
"""
import hashlib
import math
import subprocess
import sys
from pathlib import Path

import numpy as np
from PIL import Image

root = Path(sys.argv[1])
FFMPEG = "ffmpeg"
print(subprocess.run([FFMPEG, "-version"], capture_output=True, text=True).stdout.split("\n")[0].split(" Copyright")[0])
print(f"Pillow {Image.__version__}, numpy {np.__version__}")


def decode(gif):
    im = Image.open(gif)
    frames, delays = [], []
    for index in range(im.n_frames):
        im.seek(index)
        delays.append(im.info.get("duration", 0) // 10)
        frames.append(np.asarray(im.convert("RGB")).astype(np.int16))
    return frames, delays, im.info.get("loop"), im.size


def source_ffmpeg(directory, width, height):
    raw = subprocess.run(
        [FFMPEG, "-v", "error", "-framerate", "1", "-i", str(directory / "f%04d.png"), "-vf",
         f"scale={width}:-1:flags=lanczos", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
        capture_output=True, check=True).stdout
    return list(np.frombuffer(raw, dtype=np.uint8).reshape(-1, height, width, 3).astype(np.int16))


def source_pillow(directory, width, height):
    return [np.asarray(Image.open(p).convert("RGB").resize((width, height), Image.LANCZOS)).astype(np.int16)
            for p in sorted(directory.glob("f*.png"))]


def difference(frame, reference):
    off = frame - reference
    mean = np.abs(off).mean()
    h, w = (frame.shape[0] // 8) * 8, (frame.shape[1] // 8) * 8
    blocks = off[:h, :w].reshape(h // 8, 8, w // 8, 8, 3).mean(axis=(1, 3))
    return mean, (np.abs(blocks) > 8).any(axis=2).mean()


def angle(frame):
    r, g, b = frame[..., 0], frame[..., 1], frame[..., 2]
    ys, xs = np.nonzero((r > 235) & (g > 180) & (b < 60))
    if len(xs) == 0:
        return None
    h, w = frame.shape[:2]
    return math.degrees(math.atan2(ys.mean() - (h - 1) / 2, xs.mean() - (w - 1) / 2))


def turn(a, b):
    return (b - a + 540) % 360 - 180


def turns(frames):
    angles = [angle(frame) for frame in frames]
    if any(a is None for a in angles):
        return "no ball in a frame"
    steps = [turn(a, angles[(i + 1) % len(angles)]) for i, a in enumerate(angles)]
    return f"ball turns {min(steps):.2f} to {max(steps):.2f} deg a frame, wrap included"


rows = [
    ("baseline/baseline.gif", "baseline/frames"),
    ("gifsicle/o3.gif", "baseline/frames"),
    ("gifsicle/o3-lossy80.gif", "baseline/frames"),
    ("gifsicle/o3-colors64.gif", "baseline/frames"),
    ("gifsicle/resized-480.gif", "baseline/frames"),
    ("gifski.gif", "baseline/frames"),
    ("magick.gif", "baseline/frames"),
    ("magick-optimized.gif", "baseline/frames"),
    ("magick-fuzz5.gif", "baseline/frames"),
    ("budget/version-0.gif", "budget/16fps-4s"),
    ("budget/version-1.gif", "budget/16fps-4s"),
    ("budget/version-2.gif", "baseline/frames"),
    ("budget/version-3.gif", "budget/12fps-2s"),
    ("budget/version-4.gif", "budget/12fps-2s"),
    ("budget/version-5.gif", "budget/12fps-2s"),
    ("budget/final.gif", "budget/12fps-2s"),
    ("budget/deep-fried.gif", "budget/12fps-2s"),
]
decoded = {}
for name, frames_dir in rows:
    path = root / name
    data = path.read_bytes()
    frames, delays, loop, (width, height) = decode(path)
    decoded[name] = frames
    refs = source_ffmpeg(root / frames_dir, width, height)
    refs_pil = source_pillow(root / frames_dir, width, height)
    assert len(refs) == len(frames) == len(refs_pil), (name, len(refs), len(frames))
    diffs = [difference(f, r) for f, r in zip(frames, refs)]
    diffs_pil = [difference(f, r) for f, r in zip(frames, refs_pil)]
    distinct = len({f.tobytes() for f in frames})
    colours = max(len(np.unique(f.reshape(-1, 3), axis=0)) for f in frames)
    print(
        f"{name}: {len(data)} bytes, sha256 {hashlib.sha256(data).hexdigest()[:16]}, {width}x{height}, "
        f"{len(frames)} frames ({distinct} distinct), delays {sorted(set(delays))} cs ({sum(delays)} cs in all), loop {loop}, "
        f"at most {colours} colours in a frame\n"
        f"    against its source scaled by ffmpeg: worst frame {max(d[0] for d in diffs):.2f} levels, {max(d[1] for d in diffs) * 100:.2f}% of blocks smeared; "
        f"scaled by Pillow: {max(d[0] for d in diffs_pil):.2f} levels, {max(d[1] for d in diffs_pil) * 100:.2f}% smeared\n"
        f"    {turns(frames)}"
    )

# -O3 is documented as lossless: the same pixels, frame for frame.
same = all((a == b).all() for a, b in zip(decoded["baseline/baseline.gif"], decoded["gifsicle/o3.gif"]))
print(f"gifsicle/o3.gif against baseline/baseline.gif: {'every frame the same pixels' if same else 'PIXELS DIFFER'}")
same = all((a == b).all() for a, b in zip(decoded["budget/version-5.gif"], decoded["budget/final.gif"]))
print(f"budget/final.gif against budget/version-5.gif: {'every frame the same pixels' if same else 'PIXELS DIFFER'}")

# The comparison sheet: three columns, the source above the final GIF, frames 0, 8, and 16.
sheet = np.asarray(Image.open(root / "final-against-source.png").convert("RGB")).astype(np.int16)
final = decoded["budget/final.gif"]
h, w = final[0].shape[:2]
refs = source_ffmpeg(root / "budget/12fps-2s", w, h)
print(f"final-against-source.png: {sheet.shape[1]}x{sheet.shape[0]}")
for column, index in enumerate((0, 8, 16)):
    top = sheet[0:h, column * w:(column + 1) * w]
    bottom = sheet[h:2 * h, column * w:(column + 1) * w]
    print(
        f"    column {column}: top differs from source frame {index} in {int((top != refs[index]).any(axis=2).sum())} pixels "
        f"(by at most {int(np.abs(top - refs[index]).max())} levels); bottom differs from final GIF frame {index} in "
        f"{int((bottom != final[index]).any(axis=2).sum())} pixels; bottom against the next frame ({index + 1}): "
        f"{int((bottom != final[index + 1]).any(axis=2).sum())} pixels"
    )

# The browser: two screenshots of the <img> half a second apart.
shots = [np.asarray(Image.open(root / f"final-playing-{n}.png").convert("RGB")).astype(np.int16) for n in (1, 2)]
angles = [angle(shot) for shot in shots]
centre = shots[0][shots[0].shape[0] // 2, shots[0].shape[1] // 2]
print(
    f"final-playing-1.png and -2.png: {shots[0].shape[1]}x{shots[0].shape[0]}, centre pixel rgb{tuple(int(v) for v in centre)}, "
    f"ball at {angles[0]:.1f} and {angles[1]:.1f} deg, a turn of {turn(angles[0], angles[1]):.1f} deg; "
    f"the two screenshots differ in {int((shots[0] != shots[1]).any(axis=2).sum())} pixels"
)
