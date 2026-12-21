"""Re-reads, with Pillow, every pixel the five interactions cases reported, from the screenshots
the same run wrote, and counts each fixture colour over each whole screenshot.
usage: python3 -I pixel-reread.py <run transcript> <dir of screenshots named <case>-<name>.png>"""
import re, sys
from pathlib import Path
from PIL import Image

transcript, shots = Path(sys.argv[1]).read_text().split('\n'), Path(sys.argv[2])
COLOURS = {'target at rest (220, 220, 220)': (220, 220, 220), 'marked (0, 128, 0)': (0, 128, 0), 'cover (200, 120, 0)': (200, 120, 0), 'banner (200, 0, 100)': (200, 0, 100)}
case, read, same, seen = None, 0, 0, {}
for line in transcript:
    m = re.match(r'^(?:ok  |FAIL)  playwright-harness/smoke/interactions-(\w+)', line)
    if m:
        if case == 'patterns': break  # the first run in the transcript is the one the screenshots came from
        case = m.group(1); continue
    m = re.match(r'^ {6}(\S+\.png) pixel \((\d+), (\d+)\), inside (.+), is rgb\((\d+), (\d+), (\d+)\)$', line)
    if not (m and case): continue
    name, x, y, label = m.group(1), int(m.group(2)), int(m.group(3)), m.group(4)
    noted = tuple(int(m.group(n)) for n in (5, 6, 7))
    file = shots / f'{case}-{name}'
    image = seen.setdefault(file, Image.open(file).convert('RGB'))
    pillow = image.getpixel((x, y))
    read += 1; same += pillow == noted
    print(f'{file.name} ({x}, {y}) {label}: the case noted {noted}, Pillow reads {pillow}{"" if pillow == noted else "  DIFFERENT"}')
print(f'\n{read} pixels re-read from {len(seen)} screenshots; {same} are the value the case noted')
print('\npixels of each fixture colour, whole screenshot:')
for file in sorted(shots.glob('*.png')):
    image = Image.open(file).convert('RGB'); counts = image.getcolors(image.width * image.height)
    by = {colour: n for n, colour in counts}
    print(f'  {file.name} {image.width}x{image.height}: ' + '; '.join(f'{name}: {by.get(rgb, 0)}' for name, rgb in COLOURS.items()))
