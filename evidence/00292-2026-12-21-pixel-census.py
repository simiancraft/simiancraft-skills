"""Re-reads, with Pillow, the canvas screenshots the WebGL cases wrote. Not two pixels but all of
them: the size, how many pixels hold each exact colour, the box the rectangle's colour fills, and
whether any pixel is some other colour (the page behind the canvas is magenta). Also compares each
pixel the case noted in the run transcript with what Pillow reads there.
usage: python3 -I pixel-census.py <run transcript> <dir of screenshots named <case>-canvas.png>"""
import re, sys
from collections import Counter
from pathlib import Path
from PIL import Image

transcript, shots = Path(sys.argv[1]).read_text().split('\n'), Path(sys.argv[2])
FIELD, RECTANGLE = (0, 0, 128), (0, 128, 0)
case, read, same, seen = None, 0, 0, []
for line in transcript:
    m = re.match(r'^(?:ok  |FAIL)  (\S+)', line)
    if m:
        case = m.group(1).split('/')[-1]
        if not case.startswith('webgl'): case = None; continue  # another skill's case, in the whole-suite run
        if case in seen: break  # later runs in the transcript repeat the cases; the screenshots are from the first
        seen.append(case); continue
    m = re.match(r'^ {6}(\S+\.png) \((\d+)x(\d+)\) pixel \((\d+), (\d+)\) is rgb\((\d+), (\d+), (\d+)\)$', line)
    if not (m and case): continue
    name, w, h, x, y = m.group(1), int(m.group(2)), int(m.group(3)), int(m.group(4)), int(m.group(5))
    noted = tuple(int(m.group(n)) for n in (6, 7, 8))
    image = Image.open(shots / f'{case}-{name}').convert('RGB')
    pillow = image.getpixel((x, y))
    read += 1; ok = pillow == noted and image.size == (w, h); same += ok
    print(f'{case}-{name}: the case noted {w}x{h} and {noted} at ({x}, {y}); Pillow reads {image.width}x{image.height} and {pillow}{"" if ok else "  DIFFERENT"}')
print(f'\n{read} noted pixels re-read; {same} are the size and value the case noted\n')

for case in seen:
    raw = Image.open(shots / f'{case}-canvas.png')
    image = raw.convert('RGBA')
    px = image.load()
    counts = Counter(px[x, y] for y in range(image.height) for x in range(image.width))
    box = lambda rgb: (lambda pts: (min(p[0] for p in pts), min(p[1] for p in pts), max(p[0] for p in pts) + 1, max(p[1] for p in pts) + 1) if pts else None)(
        [(x, y) for y in range(image.height) for x in range(image.width) if px[x, y][:3] == rgb])
    rect = box(RECTANGLE)
    solid = rect and all(px[x, y][:3] == RECTANGLE for y in range(rect[1], rect[3]) for x in range(rect[0], rect[2]))
    other = {colour: n for colour, n in counts.items() if colour[:3] not in (FIELD, RECTANGLE)}
    print(f'{case}-canvas.png: {image.width}x{image.height}, PNG mode {raw.mode}, {image.width * image.height} pixels')
    print(f'  exactly rgb{FIELD} (the field): {sum(n for c, n in counts.items() if c[:3] == FIELD)}')
    print(f'  exactly rgb{RECTANGLE} (the rectangle): {sum(n for c, n in counts.items() if c[:3] == RECTANGLE)}; box (left, top, right, bottom) {rect}; every pixel inside the box is that colour: {solid}')
    print(f'  any other colour: {sum(other.values())} pixels {dict(list(other.items())[:6]) if other else ""}')
    print(f'  alpha values present: {sorted({c[3] for c in counts})}')
