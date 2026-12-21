"""Read a GIF with Pillow, independently of the change's own reader: size, frame count, loop
count, per-frame durations, and where the yellow shape sits in each frame.

  python3 -I read_gif.py <file.gif>           the shape's centre in each frame
  python3 -I read_gif.py <file.gif> --orbit   also its angle about the image centre, and the turn
                                              from the frame before (the last line wraps to frame 0)
"""
import hashlib
import math
import sys

from PIL import Image

path = sys.argv[1]
orbit = "--orbit" in sys.argv
data = open(path, "rb").read()
print(f"file: {len(data)} bytes, sha256 {hashlib.sha256(data).hexdigest()}")
at = data.find(b"NETSCAPE2.0")
print(f"NETSCAPE2.0 block at byte {at}; the sub-block after it: {data[at + 11:at + 16].hex(' ')}")
image = Image.open(path)
durations, places = [], []
for index in range(image.n_frames):
    image.seek(index)
    durations.append(image.info.get("duration"))
    rgb = image.convert("RGB")
    width, height = rgb.size
    pixels = rgb.load()
    count = sum_x = sum_y = 0
    for y in range(height):
        for x in range(width):
            r, g, b = pixels[x, y]
            # The ball's own colour, tightly, for an orbit; the block's, loosely, otherwise.
            hit = (r > 235 and g > 180 and b < 60) if orbit else (r > 180 and g > 140 and b < 100)
            if hit:
                count += 1
                sum_x += x
                sum_y += y
    places.append((sum_x / count, sum_y / count) if count else None)
print(f"size: {image.size[0]}x{image.size[1]}, frames: {image.n_frames}, loop: {image.info.get('loop')}")
print(f"durations (ms): {sorted(set(durations))}, total {sum(durations)} ms")
width, height = image.size
angles = [
    math.degrees(math.atan2(y - (height - 1) / 2, x - (width - 1) / 2)) if orbit else None
    for x, y in places
]
print("yellow shape centre per frame (x, y), in GIF pixels" + (", angle, turn since the frame before" if orbit else "") + ":")
for index, (x, y) in enumerate(places):
    line = f"  frame {index:2d}: ({x:6.1f}, {y:6.1f})"
    if orbit:
        turn = (angles[index] - angles[index - 1] + 540) % 360 - 180
        line += f"  {angles[index]:8.2f} deg  {turn:6.2f}" + ("  (from the last frame)" if index == 0 else "")
    print(line)
if orbit:
    turns = [(angles[i] - angles[i - 1] + 540) % 360 - 180 for i in range(len(angles))]
    print(f"turns: least {min(turns):.2f}, most {max(turns):.2f} degrees over {len(turns)} pairs, wrap included")
else:
    xs = [round(x, 1) for x, _ in places]
    tail = next(i for i in range(len(xs)) if all(v == xs[-1] for v in xs[i:]))
    print(f"the shape sits at one x from frame {tail} to frame {len(xs) - 1}: {len(xs) - tail} frames, {sum(durations[tail:])} ms of the {sum(durations)} ms loop")
