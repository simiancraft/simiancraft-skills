#!/usr/bin/env python3
"""Check skills/android-emulator-harness/references/emulator-ui.md, as written at a commit, against
the documentation pages its `sources:` list names (fetched when this runs) and the installed tool
help that needs no running emulator.

Usage (inside a clone of the repository; needs network access and an Android SDK at $ANDROID_HOME
or ~/Android/Sdk):
    python3 -I 00281-2026-12-20-source-check-v2.py <commit>
Reads only: it fetches pages into memory and runs `emulator -help-*`, `emulator -version`, and
`adb help`. It starts no emulator. The home directory prints as <home>.

Parts: P pages and their status; T the toolbar table, row by row, in both directions; X the
Extended controls table, the same; Q statements of the file set beside one sentence of the page
they rest on, each tested for a word-for-word match with all white space removed, with three
control rows; K the key codes; H the installed help; D the two places the file departs from a
page; G what the pages carry that the file does not.

Version 2 follows the file as it stands at 8f4c98f. Against 00281-2026-12-20-source-check.py: in
part Q the two rows on the phrase "marks each as unsupported or failing in a headless run" (gone
from the file) are replaced by rows on the proxy quotation and the resize-display entry, the
`power health` and `-http-proxy` phrases carry their new placeholders, and fourteen rows are added
for the value table and the readback commands; part D prints four departures, not two; and a new
parts T and X read only the first table under a heading (the file now has a second table under
"Extended controls", which part V reads); part V sets every value of the file's value table beside the console page's own list. The helper
that finds a phrase spanning a line break now returns the line the phrase starts on, and part G
prints the lines its patterns match.
"""
import html, os, re, subprocess, sys, time, urllib.request

SHA = sys.argv[1]
DOC = 'skills/android-emulator-harness/references/emulator-ui.md'
BASE = 'https://developer.android.com/'
HOME = os.path.expanduser('~')


def out(s=''):
    print(s.replace(HOME, '<home>'))


def git_show(path):
    return subprocess.run(['git', 'show', f'{SHA}:{path}'], capture_output=True, text=True, check=True).stdout


doc = git_show(DOC)
doc_lines = doc.split('\n')


def fetch(url):
    last = None
    for attempt in range(1, 5):
        try:
            req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) docs-check'})
            with urllib.request.urlopen(req, timeout=60) as r:
                return r.status, r.read().decode('utf-8', 'replace'), attempt
        except Exception as e:  # noqa: BLE001
            last = e
            time.sleep(8)
    return f'failed: {last}', '', 4


def plain(markup):
    t = re.sub(r'(?is)<(script|style|noscript)\b.*?</\1>', ' ', markup)
    t = html.unescape(re.sub(r'<[^>]+>', ' ', t))
    return re.sub(r'\s+', ' ', t).strip()


def squeeze(s):
    return re.sub(r'\s+', '', s)


def where(phrase):
    """Line numbers of emulator-ui.md holding a phrase; a phrase may span a line break, and then the
    line it starts on is returned with True."""
    hits = [i + 1 for i, line in enumerate(doc_lines) if phrase in line]
    if hits:
        return hits, False
    flat, starts = '', []
    for i, line in enumerate(doc_lines):
        for word in line.split():
            starts.append((len(flat), i + 1))
            flat += word + ' '
    at = flat.find(' '.join(phrase.split()))
    if at < 0:
        return [], False
    return [max(n for pos, n in starts if pos <= at)], True


def md_table(heading):
    """Rows (first cell, second cell, line number) of the table under a `## heading`."""
    rows, inside = [], False
    for i, line in enumerate(doc_lines):
        if line.startswith('## '):
            inside = line[3:].strip() == heading
            continue
        if inside and rows and not line.startswith('|'):
            inside = False  # the first table under the heading only (the file now has a second one there)
        if inside and line.startswith('|') and not line.startswith('|---'):
            cells = [c.strip() for c in re.split(r'(?<!\\)\|', line.strip().strip('|'))]
            rows.append((cells[0], cells[1].replace('\\|', '|'), i + 1))
    return rows[1:]


def html_tables(markup):
    tables = []
    for t in re.findall(r'(?is)<table\b.*?</table>', markup):
        rows = []
        for tr in re.findall(r'(?is)<tr\b.*?</tr>', t):
            cells = re.findall(r'(?is)<t[dh]\b[^>]*>(.*?)</t[dh]>', tr)
            if cells:
                rows.append([plain(c) for c in cells])
        tables.append(rows)
    return tables


out(f'commit under proof: {SHA}; {time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}')

# ---------------------------------------------------------------- P
out('\n######## P  the pages named in the sources list of emulator-ui.md')
front = doc.split('---')[1]
entries = [l.strip()[2:] for l in front.split('\n') if l.strip().startswith('- ')]
urls = [re.match(r'(https?://\S+)', e).group(1) for e in entries if e.startswith('http')]
out(f'sources entries: {len(entries)}; of them URLs: {len(urls)}; tool-output entries: {len(entries) - len(urls)}')
body_urls = sorted(set(re.findall(r'https?://[^\s)`"]+', doc.split('---', 2)[2])))
out(f'URLs in the body below the front matter: {len(body_urls)}')
pages = {}
for u in urls:
    status, markup, attempt = fetch(u)
    pages[u[len(BASE):]] = markup
    out(f'GET {u} -> HTTP {status} ({len(markup)} characters, try {attempt})')
hosts = sorted({re.match(r'https?://([^/]+)', u).group(1) for u in urls})
out(f'hosts: {", ".join(hosts)}')

EMU, EXT, SEP = 'studio/run/emulator', 'studio/run/emulator-extended-controls', 'studio/run/emulator-launch-separate-window'
CLI, CON, REC = 'studio/run/emulator-commandline', 'studio/run/emulator-console', 'studio/run/emulator-record-screen'
SNAP, ADBP, KEY = 'studio/run/emulator-snapshots', 'tools/adb', 'reference/android/view/KeyEvent'


def kind(cell):
    return 'names an adb or console command' if '`$ADB' in cell else 'names no adb or console command'


def coverage(part, page, marker, heading, simplify):
    table = next(t for t in html_tables(pages[page]) if any(r[0] == marker for r in t))
    names = [r[0] for r in table if r[0] != 'Feature']
    rows = md_table(heading)
    out(f'page table (the one with a "{marker}" row): {len(names)} rows; file table under "## {heading}": {len(rows)} rows')
    out('\npage row -> file row [line] (kind): the file\'s "Without the window" cell')
    missing = 0
    for name in names:
        key = simplify(name)
        hit = next((r for r in rows if re.search(r'(?i)(^|[ ,])' + re.escape(key) + r'($|[ ,(])', r[0])), None)
        if hit:
            out(f'  {name}  ->  "{hit[0]}" [{hit[2]}] ({kind(hit[1])}): {hit[1]}')
            continue
        lines, _ = where(key)
        if lines:
            out(f'  {name}  ->  no table row; named in prose at line {lines[0]}: {doc_lines[lines[0] - 1].strip()}')
        else:
            missing += 1
            out(f'  {name}  ->  NOT NAMED IN THE FILE')
    out(f'page rows the file does not name: {missing}')
    out('\nfile row -> is every control it names a row of the page table?')
    simple = [simplify(n).lower() for n in names]
    for first, _, line in rows:
        bare = re.sub(r'\(.*?\)', '', first).strip()
        parts = [bare] if bare.lower() in simple else [p.strip() for p in re.split(r',| and ', bare) if p.strip()]
        absent = [p for p in parts if p.lower() not in simple]
        out(f'  "{first}" [{line}]: ' + ('yes' if not absent else f'not in this page table: {", ".join(absent)}'))
    return names, rows


# ---------------------------------------------------------------- T
out('\n######## T  "Toolbar actions" against Table 2 of ' + BASE + EMU)
coverage('T', EMU, 'Take screenshot', 'Toolbar actions', lambda n: re.sub(r'\s*\(.*?\)', '', n).strip())

# ---------------------------------------------------------------- X
out('\n######## X  "Extended controls" against Table 1 of ' + BASE + EXT)
coverage('X', EXT, 'Battery', 'Extended controls', lambda n: n.split(' > ')[0].strip())

# ---------------------------------------------------------------- Q
out('\n######## Q  statements of the file beside the page sentence they rest on')
Q = [
    ('a panel on the right side of a separate window', EMU, "the panel on the right side, if you're running the emulator in a window outside of Android Studio"),
    ("that the toolbar's **More** button opens", EXT, 'To open the Extended controls window, click More in the emulator panel.'),
    ('some Extended controls are absent', EXT, 'some of these extended control options are only available when you run the emulator in a separate window, outside of Android Studio'),
    ("Studio's default", SEP, 'The Android Emulator runs inside Android Studio by default.'),
    ('it adds `-qt-hide-window` and gRPC flags', CLI, 'The arguments -qt-hide-window -grpc-use-token -idle-grpc-timeout 300 are only used to run the emulator window within Android Studio.'),
    ('"You can access', CLI, 'Disables graphical window display on the emulator.'),
    ('"You can access', CLI, 'You can access the emulator through adb or the console.'),
    ('window title that shows the console port', CON, 'The emulator window title lists the console port number when running in a separate window but not when running in a tool window.'),
    ('Control+M for Menu', EMU, 'Press Control+M (Command+M on macOS) to simulate the Menu button.'),
    ('F1 for the shortcut list', EMU, 'For a complete list of shortcuts in the emulator, press F1'),
    ('the mouse gestures on the display', EMU, 'Gestures for navigating the emulator'),
    ('Rotate left is three calls', EMU, 'Rotate the device 90 degrees counterclockwise.'),
    ('Rotate left, Rotate right', EMU, 'Rotate the device 90 degrees clockwise.'),
    ('| Power |', EMU, 'Click to turn the screen on or off.'),
    ('"counterclockwise in 45 degree increments"', CON, 'rotate: Rotates the AVD counterclockwise in 45 degree increments.'),
    ('the installed tool is the', CON, 'rotate Rotates the screen clockwise by 90 degrees'),
    ('`console_out/`', CON, "file will be saved under your AVD's content directory in the console_out/ folder (for example, ~/.android/avd/avd_name.avd/console_out/file)."),
    ('`.webm` extension', CON, 'the mandatory .webm extension'),
    ('"Proxy set operations fail in headless', CON, 'Note: Proxy set operations fail in headless execution environments.'),
    ('A console command that the Android documentation marks', CON, 'Resolution adjustments are unsupported in headless configurations.'),
    ('scripts one with `event send`', CON, 'Simulating a Pinch-to-Zoom Gesture'),
    ('`$ADB emu geo fix <longitude> <latitude>`', CON, 'geo fix longitude latitude [altitude] [satellites] [velocity]'),
    ('`fix`, `nmea`, and `gnss`', CON, 'geo nmea sentence'),
    ('`$ADB emu avd snapshot list`', CON, 'avd snapshot {list| save name| load name| delete name}'),
    ('`power health <health>`', CON, 'power health {unknown| good| overheat| dead| overvoltage| failure}'),
    ('`power status <status>`', CON, 'power status {unknown| charging| discharging| not-charging| full}'),
    ('`network status` reads back the speed and latency', CON, 'network status : Checks the network status and current delay and speed characteristics.'),
    ('`gsm status` the voice and data registration', CON, 'gsm status : Reports the current GSM voice and data state.'),
    ('a number of kilobits per second, or `<up>:<down>`', CON, 'up:down : Sets exact rates in kilobits per second for upload and download separately.'),
    ('a number of milliseconds, or `<min>:<max>`', CON, 'min:max : Emulates the specified latency range.'),
    ('its names are the', CON, 'edge : EDGE/EGPRS, which uses a latency range of 80 minimum and 400 maximum.'),
    ('the documentation gives for `umts`', CON, 'umts : UMTS/3G, which uses a latency range of 35 minimum and 200 maximum.'),
    ('not its 150 to 550', CON, 'gprs : GPRS, which uses a latency range of 150 minimum and 550 maximum.'),
    ('rssi 0 to 31, ber 0 to 7; 99 is unknown for either', CON, 'rssi : range is 0 through 31 and 99 for unknown.'),
    ('rssi 0 to 31, ber 0 to 7; 99 is unknown for either', CON, 'ber : range is 0 through 7 and 99 for unknown.'),
    ('`gsm data <state>`, `gsm voice <state>` |', CON, 'gsm {data| voice} state'),
    ('`unregistered`, `home`, `roaming`, `searching`, `denied`, `off`, `on`', CON, 'off : Same as unregistered.'),
    ('`$ADB emu virtualscene-image <wall\\|table> [<image-path>]`', CON, 'virtualscene-image {wall| table} image_path'),
    ('`$ADB emu proxy set <host>:<port>`', CON, 'proxy {set| clear}'),
    ('`multidisplay del <index>`', CON, 'multidisplay {add| del}'),
    ('| Record and Playback |', REC, 'The screen recording controls are in the Record and Playback tab'),
    ('`$ADB emu screenrecord start <file>.webm`', REC, 'adb emu screenrecord start --time-limit 10 [path to save video]/sample_video.webm'),
    ('| Snapshots |', SNAP, 'the Snapshots pane is in the Extended controls window'),
    ('`$ADB exec-out screencap -p > shot.png`', ADBP, 'adb exec-out screencap -p > screen.png'),
    ('stops at three', ADBP, 'stops automatically at three minutes or the time limit set by --time-limit'),
    ('records no audio', ADBP, 'Audio is not recorded with the video file.'),
    ('Voice Assist is `input keyevent KEYCODE_ASSIST`', EXT, 'Pressing it sends the KEYCODE_ASSIST key event'),
    ('the panel only displays a version', EXT, 'this displays the Google Play services version information'),
    ('Screenshot save location setting', EXT, 'Screenshot save location : Click the folder icon to specify a location to save screenshots of the emulator screen.'),
    ('the window theme, shortcut routing, and window frame', EXT, 'Show window frame around device'),
    ("About's values", EXT, 'See which adb port the emulator uses as well as the Android and emulator version numbers.'),
    ('Drag-and-drop install', EXT, 'drag-and-drop app installation'),
    ('a proxy is `-http-proxy <proxy>` at launch', CLI, 'Makes all TCP connections through a specified HTTP/HTTPS proxy.'),
]
CONTROLS = [
    ('control, a true sentence', CLI, 'You can access the emulator through adb or the console.', True),
    ('control, one word changed', CLI, 'You can access the emulator through adb or the toolbar.', False),
    ('control, the wrong page', SNAP, 'You can access the emulator through adb or the console.', False),
]
text_of = {k: squeeze(plain(v)) for k, v in pages.items()}
bad = 0
for phrase, page, sentence in Q:
    lines, spans = where(phrase)
    found = squeeze(sentence) in text_of[page]
    bad += (not found) or (not lines)
    at = f'line {lines[0]}' + (' (spans a line break)' if spans else '') if lines else 'PHRASE NOT IN THE FILE'
    out(f'  [{"on the page" if found else "NOT ON THE PAGE"}] file {at}: {phrase}\n      {page}: {sentence}')
out(f'rows: {len(Q)}; rows whose sentence is not on the page or whose phrase is not in the file: {bad}')
for label, page, sentence, expect in CONTROLS:
    found = squeeze(sentence) in text_of[page]
    out(f'  {label} ({page}): {"on the page" if found else "not on the page"}; expected {"on" if expect else "not on"} the page: {"as expected" if found == expect else "UNEXPECTED"}')

# ---------------------------------------------------------------- K
out('\n######## K  the key codes the file names, on ' + BASE + KEY)
codes = sorted(set(re.findall(r'KEYCODE_[A-Z_]+', doc)))
expanded = set()
for c in codes:
    expanded.add(c)
if 'KEYCODE_DPAD_UP' in expanded:
    expanded |= {'KEYCODE_DPAD_DOWN', 'KEYCODE_DPAD_LEFT', 'KEYCODE_DPAD_RIGHT', 'KEYCODE_DPAD_CENTER'}
key_text = plain(pages[KEY])
for c in sorted(expanded):
    m = re.search(re.escape(c) + r'\b.{0,400}?Constant Value: (\d+)', key_text)
    out(f'  {c}: ' + (f'Constant Value: {m.group(1)}' if m else 'NOT FOUND'))
out('the file\'s "key code 82":')
for n in where('key code 82')[0]:
    out(f'  emulator-ui.md:{n}: {doc_lines[n - 1]}')

# ---------------------------------------------------------------- H
out('\n######## H  installed help that needs no running emulator')
sdk = os.environ.get('ANDROID_HOME') or os.path.join(HOME, 'Android/Sdk')
emu, adb = os.path.join(sdk, 'emulator/emulator'), os.path.join(sdk, 'platform-tools/adb')


def sh(args, keep=None, head=None):
    r = subprocess.run(args, capture_output=True, text=True)
    lines = [l for l in (r.stdout + r.stderr).split('\n') if l.strip()]
    if keep:
        lines = [l for l in lines if re.search(keep, l)]
    out('$ ' + ' '.join(a.replace(sdk, '$SDK') for a in args) + (f'   (lines matching {keep})' if keep else ''))
    for l in lines[:head]:
        out('    ' + l)


sh([emu, '-version'], head=1)
for flag in ('-help-no-window', '-help-qt-hide-window', '-help-save-path', '-help-no-snapshot', '-help-no-audio'):
    sh([emu, flag])
sh([emu, '-help-http-proxy'], head=3)
sh([emu, '-help'], keep=r'^\s+-(no-window|qt-hide-window|save-path|http-proxy|no-audio|no-snapshot) ')
sh([adb, 'help'], keep=r'^ (emu COMMAND|exec-out|bugreport|-s SERIAL)')

# ---------------------------------------------------------------- D
out('\n######## D  where the file departs from a page, and says so')
for phrase in ('the installed tool is the', 'on emulator 37.3.10 it landed in the emulator', 'not its 150 to 550', 'effect: a listener on the host'):
    lines, _ = where(phrase)
    for n in lines:
        out(f'  emulator-ui.md:{n - 1}: {doc_lines[n - 2]}\n  emulator-ui.md:{n}: {doc_lines[n - 1]}')
out('the console page carries both readings of rotate (see part Q): its listing of the help output says clockwise')
out('by 90 degrees and its command reference says counterclockwise in 45 degree increments.')

# ---------------------------------------------------------------- V
out('\n######## V  the value table of the file: each value beside the console page')
rows_v = [(i + 1, l) for i, l in enumerate(doc_lines) if l.startswith('| `') and ('<' in l.split('|')[1])]
con_text = plain(pages[CON])
for n, line in rows_v:
    cells = [c.strip() for c in re.split(r'(?<!\\)\|', line.strip().strip('|'))]
    names = re.findall(r'`([a-z0-9-]+)`', cells[1])
    out(f'  emulator-ui.md:{n}: {cells[0]}')
    out(f'      values named in the file: {", ".join(names) if names else "(none in code form)"}')
    out(f'      example: {cells[2]}')
    if not names:
        continue
    verb = re.match(r'`([a-z-]+ [a-z]+)', cells[0])
    for name in names:
        as_item = re.search(r'(?<![A-Za-z0-9])' + re.escape(name) + r' : ', con_text) is not None
        in_braces = re.search(r'\{[^}]*(?<![a-z-])' + re.escape(name) + r'(?![a-z-])[^}]*\}', con_text) is not None
        out(f'        {name}: ' + ('on the console page' + (' as a list item' if as_item else '') + (' in a {a| b} list' if in_braces else '') if (as_item or in_braces) else 'NOT ON THE CONSOLE PAGE (the file takes it from the installed help)'))
out('the installed help for these commands needs a running emulator; it is printed by the review-points probe, step 8.')

# ---------------------------------------------------------------- G
out('\n######## G  controls on the pages that the file has no line for (page sentence; matches in the file)')
G = [
    (EXT, 'Simulate Insert Headset', r'(?i)headset'),
    (EXT, 'Virtual microphone attached', r'(?i)virtual microphone'),
    (EXT, 'Graphics Acceleration', r'(?i)graphics acceleration|-gpu'),
    (EXT, 'OpenGL ES API level', r'(?i)OpenGL'),
    (EXT, 'Load GPX/KML', r'(?i)GPX|KML'),
    (EXT, 'When to send crash reports', r'(?i)crash report'),
    (EXT, 'Use detected ADB location', r'(?i)detected ADB'),
    (EXT, 'Hold Call', r'(?i)hold'),
    (EMU, 'Click and hold to turn the device on or off.', r'(?i)longpress|click and hold|hold'),
]
for page, sentence, pattern in G:
    on = squeeze(sentence) in text_of[page]
    n = sum(1 for l in doc_lines if re.search(pattern, l))
    out(f'  {page}: "{sentence}" ({"on the page" if on else "NOT ON THE PAGE"}); lines of the file matching /{pattern}/: {n}')
    for i, l in enumerate(doc_lines):
        if re.search(pattern, l):
            out(f'      emulator-ui.md:{i + 1}: {l.strip()}')
