#!/usr/bin/env python3
"""Check each documentation URL cited by the changed files against the claim hung on it.

Usage: python3 source-check.py <checkout> [head-sha]

For every claim: print the line of the changed file that makes it (read from the head
commit with `git show`), fetch the cited page live, print the page line that matches,
and say whether a match was found. docs.maestro.dev pages are read in their Markdown
form (`<url>.md`); the HTML status of the plain URL is recorded as well.
developer.android.com pages are read as HTML with tags stripped.
"""
import html
import re
import subprocess
import sys
import urllib.request

CHECKOUT = sys.argv[1]
HEAD = sys.argv[2] if len(sys.argv) > 2 else "84abde67eadba626c6817cf08b46969e18e8dae8"
UA = "Mozilla/5.0 (X11; Linux x86_64) doc-check"
DRIVING = "skills/android-emulator-harness/references/driving.md"
CAPTURE = "skills/android-emulator-harness/references/capture.md"
MOBILE = "skills/mobile-accessibility/SKILL.md"
M = "https://docs.maestro.dev/"
A = "https://developer.android.com/"

# (file, substring locating the claim line at head, url, [(label, regex on page text)])
CLAIMS = [
    (DRIVING, "Both `id` and `text` are regular expressions", M + "reference/selectors/core-selectors", [
        ("text and id are regular expressions", r"`text` and `id` are regex-based"),
        ("text selectors are regular expressions", r"All text selectors are treated as regular expressions"),
        ("shorthand string matches the whole value", r"Shorthand \(matches exactly"),
        ("partial match needs a regex", r"Regex for partial match"),
    ]),
    (DRIVING, "Maestro's documentation maps `id` to", M + "reference/selectors/core-selectors", [
        ("id maps to the Android resource ID", r"\*\*Android\*\*: Maps to the Resource ID"),
    ]),
    (DRIVING, "(`uiautomator dump` prints the same value as `content-desc`). A text selector matches", M + "reference/selectors/core-selectors", [
        ("text includes the content description", r"On Android, this includes `contentDescription`"),
    ]),
    (DRIVING, "`tapOn: \"Sign in\"` is shorthand for", M + "reference/selectors/core-selectors", [
        ("shorthand skips the key", r"\*\*Shorthand\*\*: You can skip the key"),
    ]),
    (DRIVING, "the Android resource ID, and names a React Native `testID` as what `id` selects", M + "get-started/supported-platform/react-native", [
        ("a testID is what id selects", r"`testID` property, which Maestro maps to a unique `id`"),
        ("example selects by id", r"id: \"username_input\""),
    ]),
    (DRIVING, "Inside a flow the same tap is `- tapOn: { point:", M + "reference/commands-available/tapon", [
        ("point: percentages or absolute pixels", r"relative percentages .* or absolute pixel values"),
        ("percentage example", r"point: \"50%,50%\""),
        ("absolute example", r"point: \"100,200\""),
    ]),
    (DRIVING, "**Maestro's documentation states a shorter wait**: up to 7 seconds for `assertVisible`.", M + "reference/commands-available/assertvisible", [
        ("the page states a wait and retry of up to 7 seconds", r"wait and retry for up to 7 seconds"),
    ]),
    (DRIVING, "(states a wait and retry of up to 7 seconds; the installed 2.14.0 took about 17, per the observed entry above)", M + "reference/commands-available/assertvisible", [
        ("the page states a wait and retry of up to 7 seconds", r"wait and retry for up to 7 seconds"),
    ]),
    (DRIVING, "- https://docs.maestro.dev/reference/commands-available/assertnotvisible", M + "reference/commands-available/assertnotvisible", [
        ("waits for the element to disappear", r"waits for it to disappear"),
        ("the page's own figure (driving.md hangs no figure on this page)", r"wait and retry for up to (\d+) seconds"),
    ]),
    (DRIVING, "**`extendedWaitUntil`** takes `visible` or `notVisible` and a `timeout`", M + "reference/commands-available/extendedwaituntil", [
        ("visible", r"\| `visible`\s+\|"),
        ("notVisible", r"\| `notVisible`\s+\|"),
        ("timeout in milliseconds", r"\| `timeout`\s+\| The maximum time to wait, in milliseconds"),
    ]),
    (DRIVING, "- inputText: \"battery\"", M + "reference/commands-available/inputtext", [
        ("inputText types a string", r"`inputText` command inputs a specified text string"),
        ("focus", r"works even if no text field is focused"),
        ("shorthand", r"- inputText: \"string\""),
    ]),
    (DRIVING, "clearState: true              # start signed out", M + "reference/commands-available/launchapp", [
        ("clearState clears app state before launch", r"`clearState`\s+\| \*\*Optional\.\*\* If `true`, clears the app's state before launch"),
        ("example", r"clearState: true"),
    ]),
    (DRIVING, "- takeScreenshot: searched", M + "reference/commands-available/takescreenshot", [
        ("saves a PNG", r"saves a screenshot of the current screen as a PNG file"),
        ("shorthand", r"- takeScreenshot: MainScreen"),
        ("lands in the takeScreenshot folder", r"into the `takeScreenshot` folder of the Flow's artifact bundle"),
    ]),
    (DRIVING, "**`-e NAME=value`** (long form `--env`)", M + "maestro-flows/flow-control-and-logic/parameters-and-constants", [
        ("-e NAME=value", r"maestro test -e USERNAME=user@example.com -e PASSWORD=secret flow.yaml"),
        ("${NAME}", r"access these values using the `\$\{VARIABLE_NAME\}` syntax"),
    ]),
    (DRIVING, "**A shell variable whose name starts with `MAESTRO_`**", M + "maestro-flows/flow-control-and-logic/parameters-and-constants", [
        ("MAESTRO_ prefix", r"reads shell environment variables prefixed with `MAESTRO_`"),
        ("CLI only", r"works only with the Maestro CLI"),
    ]),
    (DRIVING, "**Artifacts** go to `~/.maestro/tests/<timestamp>/<flow name>/`", M + "maestro-flows/workspace-management/test-reports-and-artifacts", [
        ("~/.maestro/tests", r"\*\*macOS and Linux\*\*: `~/.maestro/tests`"),
        ("timestamped folder per session", r"Each session gets a timestamped folder inside the output directory"),
        ("one folder per flow", r"Each Flow then gets its own folder inside that, named after the Flow"),
        ("commands.json", r"commands\.json\s+# one entry per executed step"),
        ("logs/", r"logs/\s*$"),
        ("screenshots/ only for the failing step", r"only the failing step is captured, so a passing Flow has no `screenshots/` folder"),
        ("screen-hierarchy/", r"screen-hierarchy/\s+# view hierarchy JSON on failing steps"),
        ("takeScreenshot/", r"takeScreenshot/\s+# your takeScreenshot output"),
        ("--test-output-dir", r"maestro test --test-output-dir="),
        ("manifest.json", r"manifest\.json\s+# index of every artifact"),
    ]),
    (DRIVING, "**`--format junit --output <file>`**", M + "maestro-flows/workspace-management/test-reports-and-artifacts", [
        ("--output", r"specify an output file using the `--output` flag"),
        ("status=SUCCESS on a testcase", r"<testcase [^>]*status=\"SUCCESS\""),
        ("status=ERROR (driving.md marks this observed, not documented)", r"status=\"ERROR\""),
    ]),
    (DRIVING, "`\"$MAESTRO\" studio` launches Maestro Studio", M + "maestro-studio/maestro-studio-overview", [
        ("the Studio description", r"Maestro Studio is the desktop app for writing, running, and debugging mobile UI tests visually"),
    ]),
    (CAPTURE, "\"$ADB\" exec-out screencap -p > screen.png", A + "tools/adb", [
        ("the documented command", r"adb exec-out screencap -p > screen\.png"),
        ("exec-out returns raw data", r"use 'exec-out' instead of 'shell' to get raw data"),
    ]),
    (CAPTURE, "Without `-b`, logcat reads its default buffers", A + "tools/logcat", [
        ("the buffers", r"The most relevant buffers are: main : .*? system : .*? crash : Stores crash logs"),
        ("run logcat --help for the device at hand", r"To see help for logcat specific to the device you're using, execute: adb logcat --help"),
        ("the page's own default set (capture.md's set comes from the device's help, not this page)", r"default : Reports main , system , and crash buffers"),
    ]),
    (CAPTURE, "(`E AndroidRuntime: FATAL EXCEPTION: main`, then `Process: <package>, PID: <pid>`)", A + "topic/performance/vitals/crash", [
        ("a sample trace opening with AndroidRuntime FATAL EXCEPTION", r"AndroidRuntime: FATAL EXCEPTION: main Process: \S+, PID: \d+"),
    ]),
    (CAPTURE, "**`UnsatisfiedLink`**: an `UnsatisfiedLinkError`, thrown when a method declared `native`", A + "reference/java/lang/UnsatisfiedLinkError", [
        ("the class description", r"Thrown if the Java Virtual Machine cannot find an appropriate native-language definition of a method declared native"),
    ]),
    (MOBILE, "On Android the driver is Maestro, and the same `testID` is what", M + "get-started/supported-platform/react-native", [
        ("a testID is what id selects", r"`testID` property, which Maestro maps to a unique `id`"),
        ("the page covers Android", r"React Native applications on both Android and iOS"),
    ]),
]

_cache = {}


def fetch(url):
    if url in _cache:
        return _cache[url]
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    try:
        with urllib.request.urlopen(req, timeout=40) as r:
            out = (r.status, r.read().decode("utf-8", "replace"))
    except Exception as e:  # noqa: BLE001
        out = (getattr(e, "code", "ERR " + type(e).__name__), "")
    _cache[url] = out
    return out


def strip(page):
    page = re.sub(r"(?is)<(script|style)\b.*?</\1>", " ", page)
    page = re.sub(r"(?s)<[^>]+>", " ", page)
    return re.sub(r"\s+", " ", html.unescape(page))


def head_file(path):
    return subprocess.run(["git", "-C", CHECKOUT, "show", f"{HEAD}:{path}"],
                          capture_output=True, text=True, check=True).stdout.splitlines()


def cited_urls(path):
    urls, in_front, n = [], False, 0
    for line in head_file(path):
        if line.strip() == "---":
            n += 1
            if n == 2:
                break
            continue
        m = re.search(r"https?://\S+", line)
        if m:
            urls.append(m.group(0))
    return urls


print(f"head: {HEAD}")
print("User-Agent:", UA)
print()
print("== 1. Every URL in the sources blocks, fetched live ==")
all_urls = []
for f in (DRIVING, CAPTURE, MOBILE):
    for u in cited_urls(f):
        all_urls.append((f, u))
for f, u in all_urls:
    st, body = fetch(u)
    line = f"HTTP {st}  {len(body):>8} bytes  {u}   (cited by {f})"
    if u.startswith(M):
        st2, body2 = fetch(u + ".md")
        line += f"\n            Markdown form {u}.md: HTTP {st2}, {len(body2)} bytes"
    print(line)
print()

print("== 2. Each claim against its page ==")
found = missing = 0
misses = []
claimed_urls = set()
for path, needle, url, pats in CLAIMS:
    claimed_urls.add(url)
    lines = head_file(path)
    where = [i + 1 for i, l in enumerate(lines) if needle in l]
    print("-" * 78)
    if where:
        print(f"claim  {path}:{where[0]}: {lines[where[0] - 1].strip()}")
    else:
        print(f"claim  {path}: LINE NOT LOCATED for needle {needle!r}")
    if url.startswith(M):
        st, body = fetch(url + ".md")
        form = "Markdown form"
        page_lines = body.splitlines()
    else:
        st, raw = fetch(url)
        form = "HTML, tags stripped"
        body = strip(raw)
        page_lines = None
    print(f"page   {url}  ({form}, HTTP {st})")
    for label, rx in pats:
        hit = None
        if page_lines is not None:
            for i, l in enumerate(page_lines):
                if re.search(rx, l):
                    hit = f"line {i + 1}: {l.strip()[:300]}"
                    break
        else:
            m = re.search(rx, body)
            if m:
                a, b = max(0, m.start() - 90), min(len(body), m.end() + 90)
                hit = "..." + body[a:b].strip() + "..."
        if hit:
            found += 1
            print(f"  FOUND    [{label}]\n           {hit}")
        else:
            missing += 1
            misses.append((path, label, url))
            print(f"  NO MATCH [{label}]  pattern: {rx}")
print()
print("== 3. Tally ==")
print(f"patterns found: {found}; patterns with no match: {missing}")
for m in misses:
    print("  no match:", m)
uncl = [u for _, u in all_urls if u not in claimed_urls]
print(f"cited URLs with no claim checked in section 2: {len(uncl)}")
for u in uncl:
    print("  ", u)
