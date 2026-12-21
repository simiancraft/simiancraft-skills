"""Re-reads, with Pillow, the screenshots the flow cases wrote: each pixel a case noted, the size of
every screenshot, and, for the screenshots of the home page, where each of the three panels sits
(the bounding box of every pixel of exactly that panel's colour), from which the columns follow.
usage: python3 -I pixel-reread.py <run transcript> <dir of screenshots named <case>-<name>.png>"""
import re, sys
from pathlib import Path
from PIL import Image

transcript, shots = Path(sys.argv[1]).read_text().split('\n'), Path(sys.argv[2])
PANELS = {'one (200, 40, 40)': (200, 40, 40), 'two (40, 160, 60)': (40, 160, 60), 'three (40, 80, 200)': (40, 80, 200)}
case, read, same = None, 0, 0
for line in transcript:
    m = re.match(r'^(?:ok  |FAIL)  playwright-harness/smoke/flow-([\w-]+)', line)
    if m:
        case = m.group(1); continue
    if line.startswith('8 cases:'): break  # the first run in the transcript is the one the screenshots came from
    m = re.match(r'^ {6}(\S+\.png) \((\d+)x(\d+)\) pixel \((\d+), (\d+)\) is rgb\((\d+), (\d+), (\d+)\)$', line)
    if not (m and case): continue
    name, w, h, x, y = m.group(1), int(m.group(2)), int(m.group(3)), int(m.group(4)), int(m.group(5))
    noted = tuple(int(m.group(n)) for n in (6, 7, 8))
    image = Image.open(shots / f'{case}-{name}').convert('RGB')
    pillow = image.getpixel((x, y))
    read += 1; ok = pillow == noted and image.size == (w, h); same += ok
    print(f'{case}-{name}: the case noted {w}x{h} and {noted} at ({x}, {y}); Pillow reads {image.width}x{image.height} and {pillow}{"" if ok else "  DIFFERENT"}')
print(f'\n{read} noted pixels re-read; {same} are the size and value the case noted')

print('\nwhere each panel sits, home-page screenshots (left, top, right, bottom in screenshot pixels; exact colour only):')
for name in ['responsive-sweep-desktop.png', 'responsive-sweep-tablet.png', 'responsive-sweep-mobile.png', 'mobile-emulation-iphone-13.png']:
    image = Image.open(shots / name).convert('RGB')
    print(f'  {name} {image.width}x{image.height}')
    boxes = []
    for label, rgb in PANELS.items():
        mask = image.point(lambda v: v).convert('RGB')
        px = mask.load()
        xs, ys, n = [], [], 0
        for yy in range(0, image.height):
            for xx in range(0, image.width):
                if px[xx, yy] == rgb:
                    xs.append(xx); ys.append(yy); n += 1
        box = (min(xs), min(ys), max(xs) + 1, max(ys) + 1) if n else None
        boxes.append(box)
        print(f'    panel {label}: box {box}, {n} pixels' + (f', {box[2] - box[0]} wide and {box[3] - box[1]} tall' if box else ''))
    tops = sorted({b[1] for b in boxes if b})
    rows = [[i for i, b in enumerate(boxes) if b and b[1] == top] for top in tops]
    print(f'    rows by shared top edge: {rows}; columns in the widest row: {max(len(r) for r in rows)}')
