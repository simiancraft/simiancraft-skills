#!/usr/bin/env python3
"""Source check for skills/android-emulator-flow-evidence: fetch every cited page live and test each
quoted or stated documentation fact for the page's own words; then print the host-side installed
help the skill cites.

usage: python3 -I 00294-2026-12-21-source-quotes.py <checkout> <head> [cache-dir]
Reads the five new files from <head> with git show; never the working tree. Standard library only;
pages are fetched with curl (full HTML, up to 3 tries) and kept in the cache directory. A phrase is
tested with markup stripped and ALL white space removed from both sides (backticks and asterisks
removed, curly quotes straightened). Case-sensitive. Host commands only; no device is touched.
"""
import datetime
import difflib
import html
import os
import re
import subprocess
import sys

CHECKOUT, HEAD = sys.argv[1], sys.argv[2]
CACHE = sys.argv[3] if len(sys.argv) > 3 else 'pages'
os.makedirs(CACHE, exist_ok=True)
NEW = 'skills/android-emulator-flow-evidence/'
FILES = {'S': 'SKILL.md', 'AC': 'references/artifact-contract.md', 'FM': 'references/flow-manifest.md',
         'SS': 'references/screenshots.md', 'V': 'references/video.md'}
HOME = os.path.expanduser('~')

def sh(*a, **k):
    return subprocess.run(a, capture_output=True, text=True, **k)

def red(s):
    return s.replace(os.path.realpath(CHECKOUT), '<checkout>').replace(CHECKOUT, '<checkout>').replace(HOME, '~')

text = {k: sh('git', '-C', CHECKOUT, 'show', f'{HEAD}:{NEW}{v}').stdout for k, v in FILES.items()}
tally = {'FOUND': 0, 'NOT FOUND': 0}
notfound = []

print("# Source check: each cited page fetched live with curl, then each quoted or stated documentation fact tested for the page's own words.")
print(f'# head {HEAD}  files read with git show from the head; checkout printed as <checkout>, the home directory as ~')
print(f'# {datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")}  '
      f'{sh("git", "--version").stdout.strip()}  {sh("curl", "--version").stdout.splitlines()[0]}  Python {sys.version.split()[0]}')
print()

A = 'https://developer.android.com/tools/adb'
ACC = 'https://developer.android.com/studio/run/emulator-acceleration'
CON = 'https://developer.android.com/studio/run/emulator-console'
WM = 'https://developer.android.com/reference/android/view/WindowManager.LayoutParams'
JQ = 'https://jqlang.org/manual/'

cited = {}
for k, t in text.items():
    fm = re.match(r'(?s)---\n(.*?)\n---\n', t).group(1)
    for m in re.finditer(r'https?://[^\s)"]+', fm):
        cited.setdefault(m.group(0), []).append(FILES[k])
urls = sorted(cited)
print(f'== 1. the {len(urls)} distinct URLs in the sources: blocks of the five files, fetched live (curl -sL, up to 3 tries)')
for u in urls:
    print(f'  cited: {u}   by {cited[u]}')
check_urls = [A, ACC, CON, WM, JQ]
print(f'  the URLs this script tests: {check_urls}')
print(f'  cited but not tested here: {[u for u in urls if u not in check_urls]};  tested but not cited: {[u for u in check_urls if u not in urls]}')

def fetch(u):
    name = re.sub(r'[^A-Za-z0-9.-]+', '_', u.split('://', 1)[1]) + '.html'
    path = os.path.join(CACHE, name)
    code, tries = '000', 0
    for tries in range(1, 4):
        r = sh('curl', '-sL', '--max-time', '60', '-A', 'curl-source-check', '-o', path, '-w', '%{http_code} %{num_redirects} %{url_effective}', u)
        code = r.stdout.split(' ')[0] if r.stdout else '000'
        if code == '200':
            break
    body = open(path, encoding='utf-8', errors='replace').read() if os.path.exists(path) else ''
    return code, tries, r.stdout, body

def strip_html(s):
    s = re.sub(r'(?is)<(script|style|noscript|svg)\b.*?</\1>', ' ', s)
    s = re.sub(r'(?s)<!--.*?-->', ' ', s)
    s = re.sub(r'(?s)<[^>]+>', ' ', s)
    return re.sub(r'\s+', ' ', html.unescape(s))

def norm(s):
    s = html.unescape(s)
    for a, b in (('\u2018', "'"), ('\u2019', "'"), ('\u201c', '"'), ('\u201d', '"'), ('\u00a0', ' '), ('\u200b', '')):
        s = s.replace(a, b)
    s = re.sub(r'[`*]', '', s)
    return re.sub(r'\s+', '', s)

raw, flat = {}, {}
for u in check_urls:
    code, tries, meta, body = fetch(u)
    raw[u] = strip_html(body)
    flat[u] = norm(raw[u])
    print(f'  {code}  tries {tries}  bytes {len(body.encode())}  text characters {len(raw[u])}  {u}  ({meta})')
print()

def sentences(u):
    return [s.strip() for s in re.split(r'(?<=[.!?])\s+', raw[u]) if 20 < len(s.strip()) < 400]

def nearest(u, phrase):
    best = difflib.get_close_matches(phrase, sentences(u), n=1, cutoff=0.0)
    return best[0] if best else '(none)'

def where(k, needle):
    t = text[k]
    flat_lines = []
    for i, l in enumerate(t.splitlines(), 1):
        flat_lines.append((i, l))
    n = norm(needle)
    hits = []
    lines = t.splitlines()
    for i in range(len(lines)):
        for span in (1, 2, 3):
            if n in norm(' '.join(lines[i:i + span])):
                hits.append(i + 1)
                break
    # keep the first line of each run
    out = []
    for h in hits:
        if not out or h > out[-1] + 2:
            out.append(h)
    return out

def row(label, u, phrase, files, expect=True, count=True):
    """Test one phrase against one page. files: keys of the new files that carry it (line numbers printed)."""
    ok = norm(phrase) in flat[u]
    k = 'FOUND' if ok else 'NOT FOUND'
    if count:
        tally[k] += 1
        if not ok:
            notfound.append(label)
    at = '; '.join(f'{FILES[f]}:{where(f, phrase) or "paraphrased"}' for f in files) if files else 'no file quotes it'
    print(f'  {k:<9}  {label}')
    print(f'             page: {u}')
    print(f'             tested: "{phrase}"   in the skill at: {at}')
    if not ok:
        print(f'             nearest sentence on the page: "{nearest(u, phrase)}"')
    return ok

def show(u, pat, w=0, maxn=2, label=None):
    """Print the page's own sentence(s) matching a pattern."""
    n = 0
    for s in sentences(u) + []:
        if re.search(pat, s):
            print(f'             page says: "{s}"')
            n += 1
            if n >= maxn:
                break
    if n == 0:
        for m in list(re.finditer(pat, raw[u]))[:maxn]:
            print(f'             page text around the match: "...{raw[u][max(0, m.start() - 160):m.end() + 200]}..."')
            n += 1
    if n == 0:
        print(f'             page has no text matching /{pat}/')
    return n

print('== 2. sentences the skill puts in double quotes and attributes to the Android documentation')
quoted = []
for k, t in text.items():
    body = re.sub(r'(?s)^---\n.*?\n---\n', '', t)
    for m in re.finditer(r'"([^"\n]*(?:\n[^"\n]*){0,3})"', body):
        q = re.sub(r'\s+', ' ', m.group(1)).strip()
        if len(q) > 25 and not q.startswith(('index', 'flow', 'device', 'steps', 'action', 'artifact', 'expected', 'verified', 'gap', 'video')):
            quoted.append((k, body.count('\n', 0, m.start()), q))
print(f'  every double-quoted run longer than 25 characters in the bodies of the five files (JSON keys aside): {len(quoted)}')
for k, _, q in quoted:
    print(f'    {FILES[k]}: "{q}"')
print('  (the rows below test the ones attributed to the Android documentation; the ones attributed to installed help or to this')
print('   skill\'s own examples are for the device transcripts, not this script)')
print()
row('no audio', A, 'Audio is not recorded with the video file.', ['V'])
row('rotation', A, 'Rotation of the screen during recording is not supported. If the screen does rotate during recording, some of the screen is cut off in the recording.', ['V'])
row('API level', A, 'for recording the display of devices running Android 4.4 (API level 19) and higher', ['V'])
row('a shell utility (video.md: "which the Android documentation describes as a shell utility")', A, 'The screenrecord command is a shell utility for recording the display of devices running Android 4.4 (API level 19) and higher.', [])
row('runs best', ACC, "runs best if it can use your machine's hardware", ['S'])
row('FLAG_SECURE', WM, 'preventing it from appearing in screenshots or from being viewed on non-secure displays', ['S'])
print()

print('== 3. documentation-attributed claims that are not direct quotes: the page\'s own sentence, then a test of a phrase from it')
print('  video.md:10 and :107 "the three-minute limit" / "The Android documentation still gives 180 as the maximum"')
row('time limit, option row', A, 'Set the maximum recording time, in seconds. The default and maximum value is 180 (3 minutes).', [])
row('time limit, prose', A, 'Otherwise, the recording stops automatically at three minutes or the time limit set by --time-limit', [])
row('maximum length', A, 'with a maximum length of three minutes', [])
print('  video.md:10 "screenrecord writes MPEG-4"')
row('MPEG-4', A, 'The utility records screen activity to an MPEG-4 file.', [])
print('  video.md:10 "Control+C"')
row('Control+C', A, 'Stop the screen recording by pressing Control+C.', [])
print('  video.md:10 "adb pull" (retrieval)')
row('pull', A, 'Then, run the pull command to download the video from the device to the host computer.', [])
print('  screenshots.md:8 "screencap; exec-out for raw data"')
row('screencap', A, 'The screencap command is a shell utility for taking a screenshot of a device display.', [])
row('exec-out comment', A, "use 'exec-out' instead of 'shell' to get raw data", [])
row('exec-out command', A, 'adb exec-out screencap -p > screen.png', [])
row('standard output', A, 'if you omit the filename, screencap writes the image to standard output', [])
print('  the other limitations the page lists beside the two the skill quotes (printed for the reader; not counted):')
for extra in ('Video recording is not available for devices running Wear OS.', 'Some devices might not be able to record at their native display resolution.'):
    row('another listed limitation', A, extra, [], count=False)
print(f'    lines of the five files naming Wear OS: {sum(len(re.findall("Wear OS", t)) for t in text.values())}')
print('  SKILL.md "Device performance or frame rate": what the acceleration page says about software rendering')
row('pure software', ACC, 'rather than running as pure software', [])
show(ACC, r'software mode|software rendering', maxn=3)
row('software mode', ACC, 'you might need to use software mode if your computer is not compatible', [])
print('  the page\'s option list for -gpu, as text around "swiftshader" (the harness boots -gpu swiftshader_indirect):')
show(ACC, r'swiftshader', maxn=3)
print('  SKILL.md "A carrier, a radio, or a real place": calls, SMS, location, and sensor values "reach the emulator as simulated input from its console"')
print('  the page writes the call command as `gsm {call|accept|cancel|busy} phonenumber`; the literal string "gsm call" on the page:')
for m in list(re.finditer(r'gsm call', raw[CON]))[:3]:
    print(f'             "...{raw[CON][max(0, m.start() - 60):m.end() + 60]}..."')
for cmd, desc in (('gsm call', 'call : Simulates an inbound phone call from phonenumber.'),
                  ('sms send', 'sms send sender-phone-number textmessage Generates an emulated incoming SMS.'),
                  ('geo fix', 'geo fix longitude latitude [altitude] [satellites] [velocity] : Sends a GPS fix to the emulator.'),
                  ('sensor set', 'sensor set sensor-name value-x:value-y:value-z : Sets the values for sensor-name.')):
    row(f'console command {cmd}: the page\'s own description', CON, desc, [])
words = {w: len(re.findall(rf'(?i)\b{w}\w*', raw[CON])) for w in ('simulat', 'emulat', 'fake', 'mock', 'virtual')}
print(f'  word-stem counts on the console page: {words}')
for cmd, pat in (('gsm', r'(?i)simulat\w+[^.]{0,80}(call|inbound)'), ('sms', r'(?i)(simulat|emulat)\w+[^.]{0,60}SMS|SMS[^.]{0,80}(simulat|emulat)'), ('geo', r'(?i)(geo|location)[^.]{0,120}(simulat|mock|emulat)|(simulat|mock|emulat)[^.]{0,120}(geo|location)'), ('sensor', r'(?i)sensor[^.]{0,160}')):
    print(f'  the page on {cmd}:')
    show(CON, pat, maxn=2)
print()

print('== 4. jq manual (flow-manifest.md cites it for the check)')
ok = len(raw[JQ]) > 1000
print(f'  {"FOUND" if ok else "NOT FOUND":<9}  {JQ} resolves with {len(raw[JQ])} text characters')
tally['FOUND' if ok else 'NOT FOUND'] += 1
for f in ('test(', 'strings', 'any(', 'has(', 'select(', '--arg'):
    print(f'    the manual mentions {f!r}: {f in raw[JQ]}')
print()

print('== 5. controls (not counted in the tally)')
c1 = row('control 1: a true quote on its own page', A, 'Audio is not recorded with the video file.', [], count=False)
c2 = row('control 2: the same with one word changed (video -> image)', A, 'Audio is not recorded with the image file.', [], count=False)
c3 = row('control 3: a true quote tested against the wrong page', ACC, 'Audio is not recorded with the video file.', [], count=False)
print(f'  controls behave as intended (FOUND, NOT FOUND, NOT FOUND): {c1 and not c2 and not c3}')
print()

print('== 6. host-side installed help the skill cites (host commands; no device is touched)')
EMU = os.path.join(HOME, 'Android/Sdk/emulator/emulator')
ADB = os.path.join(HOME, 'Android/Sdk/platform-tools/adb')
for cmd in ([EMU, '-version'], [ADB, 'version']):
    r = sh(*cmd)
    print(f'$ {red(" ".join(cmd))}   [exit {r.returncode}]')
    for l in (r.stdout + r.stderr).splitlines()[:3]:
        print('  ' + red(l))
for opt in ('-help-camera-back', '-help-netspeed', '-help-gpu'):
    r = sh(EMU, opt)
    print(f'$ {red(EMU)} {opt}   [exit {r.returncode}]')
    for l in (r.stdout + r.stderr).splitlines():
        print('  ' + red(l))
r = sh(ADB, 'help')
print(f'$ {red(ADB)} help | grep -n -i -E \'get-serialno|exec-out|pull|emu \'   [adb help exit {r.returncode}]')
for i, l in enumerate((r.stdout + r.stderr).splitlines(), 1):
    if re.search(r'(?i)get-serialno|exec-out|pull|emu ', l):
        print(f'  {i}:{red(l)}')
helptext = r.stdout + r.stderr
print(f'  lines of adb help containing "exec-out": {sum("exec-out" in l for l in helptext.splitlines())};  containing "screencap": {sum("screencap" in l for l in helptext.splitlines())};  total lines {len(helptext.splitlines())}')
print('  how the skill words each of these:')
for k, pat in (('S', r'help-camera-back|help-netspeed|swiftshader'), ('FM', r'get-serialno|emu avd name'), ('SS', r'exec-out')):
    for i, l in enumerate(text[k].splitlines(), 1):
        if re.search(pat, l):
            print(f'    {FILES[k]}:{i}: {l.strip()}')
print()
print(f'== tally (parts 2 to 4): FOUND {tally["FOUND"]}  NOT FOUND {tally["NOT FOUND"]}')
for n in notfound:
    print(f'  NOT FOUND  {n}')
