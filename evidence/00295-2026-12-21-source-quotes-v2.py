#!/usr/bin/env python3
"""Source checks for skills/android-emulator-triage.

usage: python3 -I source-quotes.py <checkout> <head>

Part A fetches every URL in the sources: front matter of the five files at <head> (read with git show).
Part B tests sentences of the cited pages against what the references say they say.
Part C counts logcat options on developer.android.com/tools/logcat.
Part D prints the installed adb and Maestro help lines the references lean on.

Matching rule for part B: tags are stripped from the page (script and style elements dropped), character
entities decoded, curly quotes turned into straight ones, and ALL white space removed from both the page and
the phrase; the test is then a case-sensitive substring test. The form read is the HTML page at the URL as the
reference writes it, never a Markdown variant. The checkout path is printed as <checkout>, the home directory as ~.
"""
import html, os, re, subprocess, sys, time, urllib.error, urllib.request

CO, HEAD = sys.argv[1], sys.argv[2]
T = "skills/android-emulator-triage"
FILES = ["SKILL.md", "references/build-failures.md", "references/runtime-failures.md",
         "references/automation-failures.md", "references/logging.md"]
UA = "curl/8"


def show(path):
    return subprocess.run(["git", "-C", CO, "show", f"{HEAD}:{path}"], capture_output=True, check=True).stdout.decode()


def fetch(url):
    last = None
    for attempt in (1, 2, 3):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "text/html,*/*"})
            with urllib.request.urlopen(req, timeout=30) as r:
                return r.status, r.geturl(), r.read(), attempt
        except urllib.error.HTTPError as e:
            last = (e.code, e.geturl(), b"", attempt)
            if e.code in (404, 410):
                return last
        except Exception as e:  # noqa: BLE001  (a timeout or a reset; try again)
            last = (f"error {type(e).__name__}", url, b"", attempt)
        time.sleep(2 * attempt)
    return last


def page_text(raw):
    s = raw.decode("utf-8", "replace")
    s = re.sub(r"(?is)<(script|style)\b.*?</\1>", " ", s)
    s = re.sub(r"(?s)<[^>]+>", " ", s)
    s = html.unescape(s)
    return s.replace("\u2019", "'").replace("\u2018", "'").replace("\u201c", '"').replace("\u201d", '"')


def squash(s):
    return re.sub(r"\s+", "", s.replace("\u2019", "'").replace("\u2018", "'").replace("\u201c", '"').replace("\u201d", '"'))


# v2: the quotation in build-failures.md, "A failed EAS build", is cut from the file at <head>: the text between the
# first pair of double quotes after 'it names where to start:', with line breaks turned into spaces.
_m = re.search(r'it names where to start: "([^"]+)"', re.sub(r"\s+", " ", show(f"{T}/references/build-failures.md")))
EAS_QUOTE = _m.group(1) if _m else "QUOTATION NOT FOUND IN THE FILE"
print(f"source checks, v2; checkout=<checkout> head={HEAD}")
print(f"v2 differs from the first script in one row of part B (the Expo sentence is now cut from the file, whole) and in dropping the 'differs' row about that sentence's first word")
print(f"the quotation cut from build-failures.md: {EAS_QUOTE!r}")
print(f"python {sys.version.split()[0]}, urllib, User-Agent {UA!r}, timeout 30 s, up to 3 tries; read {time.strftime('%Y-%m-%d %H:%M %Z')}")
print()

# ---------------------------------------------------------------- part A
print("## A. Every URL in the sources: blocks")
cited = {}  # url -> [files]
for f in FILES:
    text = show(f"{T}/{f}")
    fm = text.split("\n---\n", 1)[0]
    for line in fm.split("\n"):
        m = re.match(r"\s+- (https?://\S+)", line)
        if m:
            cited.setdefault(m.group(1), []).append(f.rsplit("/", 1)[-1])
body_urls = sum(len(re.findall(r"https?://", show(f"{T}/{f}").split("\n---\n", 1)[1])) for f in FILES)
print(f"distinct URLs in the five sources: blocks: {len(cited)}; URLs in the text below the front matter: {body_urls}")
pages = {}
ok200 = other = 0
for url in sorted(cited):
    status, final, raw, tries = fetch(url)
    pages[url] = page_text(raw) if raw else ""
    if status == 200: ok200 += 1
    else: other += 1
    moved = "" if final.rstrip("/") == url.rstrip("/") else f"  -> answered from {final}"
    print(f"{status}  {len(raw):>7} bytes  tries {tries}  {url}{moved}")
    print(f"       cited by: {', '.join(cited[url])}")
print(f"tally A: {ok200} of {len(cited)} answered 200; other: {other}")
print()
print("-- the Maestro pages, as written and with a .md suffix (the references write them without it):")
for url in sorted(u for u in cited if "docs.maestro.dev" in u):
    s1 = 200 if pages[url] else "not 200"
    s2, f2, raw2, _ = fetch(url + ".md")
    print(f"as written: {s1}   with .md: {s2} ({len(raw2)} bytes)   {url}")
print()

# ---------------------------------------------------------------- part B
A = "https://developer.android.com"
G = "https://docs.gradle.org/current/userguide"
E = "https://docs.expo.dev"
M = "https://docs.maestro.dev"
ROWS = [
    # (reference file, what the reference says, URL, a sentence or term of the page)
    ("build-failures.md", "--stacktrace prints the stack trace \"also for user exceptions (e.g. compile error)\"",
     f"{G}/command_line_interface.html", "Print out the stacktrace also for user exceptions (e.g. compile error)."),
    ("build-failures.md", "--info raises the log level", f"{G}/command_line_interface.html", "--info Set log level to info."),
    ("build-failures.md", "--console=plain turns off color and rich output", f"{G}/command_line_interface.html",
     "Set to plain to generate plain text only. This option disables all color and other rich output in the console output."),
    ("build-failures.md", "--scan \"captures your build metadata and sends it to the Build Scan Service\"",
     f"{G}/build_scans.html", "Gradle captures your build metadata and sends it to the Build Scan Service"),
    ("build-failures.md", "--scan ... may prompt for agreement to its terms", f"{G}/build_scans.html",
     "You may be prompted to agree to the terms to use Build Scan."),
    ("build-failures.md", "sources: --scan is listed on the command-line page", f"{G}/command_line_interface.html",
     "--scan Create a Build Scan with fine-grained information about all aspects of your Gradle build."),
    ("build-failures.md", "sources: running Gradle tasks through the wrapper", f"{A}/build/building-cmdline", "./gradlew task-name"),
    ("build-failures.md", "sources: where the APK lands", f"{A}/build/building-cmdline", "All APKs you build are saved in project_name/module_name/build/outputs/apk/"),
    ("build-failures.md", "Gradle uses the JDK that JAVA_HOME names when it is set", f"{A}/build/jdks",
     "the JAVA_HOME environment variable (if set) determines which JDK runs the Gradle scripts"),
    ("build-failures.md", "the Android Gradle Plugin has a minimum (8.x requires JDK 17)", f"{A}/build/jdks",
     "the Android Gradle Plugin version 8.x requires JDK 17"),
    ("build-failures.md", "Expo adds android/ to .gitignore in a new project", f"{E}/workflow/continuous-native-generation/",
     "The android and ios directories are automatically added to .gitignore when you create a new project"),
    ("build-failures.md", "--clean deletes the existing native directories before generating", f"{E}/workflow/continuous-native-generation/",
     "The --clean option deletes any existing native directories before generating."),
    ("build-failures.md", "without it, prebuild layers changes on top of the files that are there", f"{E}/workflow/continuous-native-generation/",
     "without the --clean option will layer changes on top of the existing files"),
    ("build-failures.md", "npx expo run:android runs prebuild once by itself when the directory is absent", f"{E}/more/expo-cli/",
     "If your project does not have the corresponding native directories, the npx expo prebuild command will run once to generate the respective directory before building."),
    ("build-failures.md", "expand the failed phases", f"{E}/build-reference/troubleshooting/", "expand any failed build phases by clicking on them"),
    ("build-failures.md", "the sentence the reference quotes whole, between double quotes, in 'A failed EAS build' (v2: the whole sentence, read from the file at <head>)", f"{E}/build-reference/troubleshooting/",
     EAS_QUOTE),
    ("build-failures.md", "Expo's troubleshooting page writes the task as :app:bundleReleaseJsAndAssets", f"{E}/build-reference/troubleshooting/",
     "Task :app:bundleReleaseJsAndAssets FAILED"),
    ("build-failures.md", "npx expo export builds the production bundle alone", f"{E}/build-reference/troubleshooting/",
     "You can build the production bundle locally by running npx expo export to bypass all of the other build steps"),
    ("build-failures.md", "building the same variant on your own machine (npx expo run:android --variant release)", f"{E}/build-reference/troubleshooting/",
     "npx expo run:android --variant release"),
    ("SKILL.md, logging.md, runtime-failures.md", "a crash is an unexpected exit caused by an unhandled exception or signal", f"{A}/topic/performance/vitals/crash",
     "An Android app crashes whenever there's an unexpected exit caused by an unhandled exception or signal."),
    ("logging.md", "sources: logcat once the crash reproduces", f"{A}/topic/performance/vitals/crash",
     "Once you are able to reproduce the crash, you can use a tool like logcat to get more information."),
    ("runtime-failures.md", "an input dispatch ANR: the main thread did not respond to an input event", f"{A}/topic/performance/anrs/diagnose-and-fix-anrs",
     "Input dispatch ANRs occur when the app's main thread doesn't respond to an input event, such as a swipe or key press, in time."),
    ("runtime-failures.md, logging.md", "the timeout, 5 seconds by default", f"{A}/topic/performance/anrs/diagnose-and-fix-anrs", "Default timeout period: 5 seconds."),
    ("logging.md", "adb bugreport", f"{A}/studio/debug/bug-report", "$ adb bugreport E:\\Reports\\MyBugReports"),
    ("logging.md", "bugreport-<build>-<date>.txt, which Android's documentation calls its most important file", f"{A}/studio/debug/bug-report",
     "the most important file is bugreport-BUILD_ID-DATE.txt"),
    ("logging.md", "sources: the FS folder", f"{A}/studio/debug/bug-report",
     "copies files from the device's file system into the zip file under the FS folder"),
    ("logging.md, runtime-failures.md", "the tombstone opens with the *** *** *** header", "https://source.android.com/docs/core/tests/debug/native-crash",
     "*** *** *** *** *** *** *** *** *** *** *** *** *** *** *** *** Build fingerprint:"),
    ("logging.md, runtime-failures.md", "the >>> <package> <<< line", "https://source.android.com/docs/core/tests/debug/native-crash",
     "pid: 1656, tid: 1656, name: crasher >>> crasher <<<"),
    ("runtime-failures.md", "backtrace lines in the form #00 pc <address> <library> (<function>+<offset>)", "https://source.android.com/docs/core/tests/debug/native-crash",
     "#00 pc 00042c98 /system/lib/libc.so (tgkill+12)"),
    ("runtime-failures.md", "Android keeps up to ten tombstones, numbered 00 to 09", "https://source.android.com/docs/core/tests/debug/native-crash",
     "debuggerd will keep up to 10 tombstones, cycling through the numbers 00 to 09"),
    ("runtime-failures.md", "Tombstone written to: tombstone_00 (the log line)", "https://source.android.com/docs/core/tests/debug/native-crash",
     "Tombstone written to: /data/tombstones/tombstone_06"),
    ("logging.md", "React Native's documentation gives the filter adb logcat \"*:S\" ReactNative:V ReactNativeJS:V for an Android app", "https://reactnative.dev/docs/debugging-native-code",
     "adb logcat \"*:S\" ReactNative:V ReactNativeJS:V in a terminal while an Android app is running on a device or emulator"),
    ("runtime-failures.md", "React Native documents that LogBox is disabled in release builds", "https://reactnative.dev/docs/debugging",
     "Debugging features, such as the Dev Menu, LogBox, and React Native DevTools are disabled in release (production) builds."),
    ("runtime-failures.md, logging.md", "sources: native logs show what Metro and React Native DevTools do not", f"{E}/debugging/runtime-issues/",
     "Native logs from Android and iOS can reveal crash reasons, native module errors, and system-level warnings that don't surface in the Metro bundler or React Native DevTools."),
    ("runtime-failures.md", "sources: a production crash carries little information", f"{E}/debugging/runtime-issues/",
     "mainly because you have less context around the error"),
    ("runtime-failures.md", "Expo Go ... does not include the native code for every library", f"{E}/workflow/using-libraries/",
     "It does not include all of the native code required to support every library"),
    ("runtime-failures.md", "sources: a development build does", f"{E}/workflow/using-libraries/",
     "It includes all of the native code that your project needs to run."),
    ("SKILL.md, logging.md", "sources: the buffers, the crash buffer", f"{A}/tools/logcat", "crash: Stores crash logs."),
    ("logging.md", "a filterspec: each <tag>:<priority> lets one back in at that priority and above", f"{A}/tools/logcat",
     "A filter expression follows this format tag:priority ..., where tag indicates the tag of interest and priority indicates the minimum level of priority to report for that tag."),
    ("logging.md", "the priorities (V, D, I, W, E, F)", f"{A}/tools/logcat",
     "V: Verbose (lowest priority) D: Debug I: Info W: Warning E: Error F: Fatal S: Silent"),
    ("automation-failures.md", "Android documents offline as not connected to adb or not responding", f"{A}/tools/adb",
     "offline: The device is not connected to adb or is not responding."),
    ("automation-failures.md", "Maestro's documentation states \"up to 7 seconds\" for assertVisible", f"{M}/reference/commands-available/assertvisible",
     "it will automatically wait and retry for up to 7 seconds"),
    ("automation-failures.md", "extendedWaitUntil waits until an element is visible or not", f"{M}/reference/commands-available/extendedwaituntil",
     "pauses the test flow until a specified element becomes visible or not visible on the screen"),
    ("automation-failures.md", "extendedWaitUntil: timeout in milliseconds", f"{M}/reference/commands-available/extendedwaituntil",
     "timeout The maximum time to wait, in milliseconds."),
    ("automation-failures.md", "sources: tapOn retryTapIfNoChange", f"{M}/reference/commands-available/tapon",
     "retryTapIfNoChange Boolean If true, Maestro retries the tap if the UI hierarchy does not change after the initial tap."),
    ("automation-failures.md", "sources: tapOn waitToSettleTimeoutMs", f"{M}/reference/commands-available/tapon",
     "waitToSettleTimeoutMs Integer The maximum time in milliseconds that Maestro waits for the screen to settle before executing the next command."),
    ("automation-failures.md", "sources: launchApp stops the running app before launching it again", f"{M}/reference/commands-available/launchapp",
     "By default, this command stops the running app before launching it again."),
    ("automation-failures.md", "sources: launchApp stopApp, clearState", f"{M}/reference/commands-available/launchapp",
     "clearState Optional. If true, clears the app's state before launch."),
    ("automation-failures.md, logging.md", "the --device flag goes before the test command", f"{M}/maestro-flows/flow-control-and-logic/specify-and-start-devices",
     "use the --device flag. This flag must be provided before the test command."),
    ("automation-failures.md", "a React Native testID is what Maestro maps to id", f"{M}/get-started/supported-platform/react-native",
     "use the testID property, which Maestro maps to a unique id"),
    ("logging.md", "every run writes a folder of artifacts under ~/.maestro/tests/ by default", f"{M}/maestro-flows/workspace-management/test-reports-and-artifacts",
     "macOS and Linux: ~/.maestro/tests"),
    ("logging.md", "commands.json: each step with its status and its duration", f"{M}/maestro-flows/workspace-management/test-reports-and-artifacts",
     "Each carries the command, its status, duration, sequenceNumber, and any error"),
    ("logging.md", "logs/device-logcat.txt: the device log for the flow", f"{M}/maestro-flows/workspace-management/test-reports-and-artifacts",
     "Android writes device-logcat.txt"),
    ("logging.md", "screenshots on a failed step only; a passing run left neither folder", f"{M}/maestro-flows/workspace-management/test-reports-and-artifacts",
     "only the failing step is captured, so a passing Flow has no screenshots/ folder at all"),
    ("logging.md", "screen-hierarchy/...json, the view hierarchy at the moment the step failed", f"{M}/maestro-flows/workspace-management/test-reports-and-artifacts",
     "The view hierarchy as JSON, named to match the screenshot of the same step"),
]
CONTROLS = [
    ("control 1: a sentence that is on the page (expect found)", f"{G}/command_line_interface.html",
     "Print out the stacktrace also for user exceptions (e.g. compile error).", True),
    ("control 2: the same sentence with one word changed (expect NOT found)", f"{G}/command_line_interface.html",
     "Print out the stacktrace also for user exceptions (e.g. linker error).", False),
    ("control 3: the true sentence tested against another page (expect NOT found)", f"{G}/build_scans.html",
     "Print out the stacktrace also for user exceptions (e.g. compile error).", False),
]
DIFFERS = [
    # sentences of a cited page that read differently from what a reference reports from the installed tool
    ("logging.md", "the reference: with --debug-output <dir> --flatten-debug-output, commands.json, logs/device-logcat.txt, screenshots/, and screen-hierarchy/ were left under <dir>/<flow>/ (Maestro 2.14.0)",
     f"{M}/maestro-flows/workspace-management/test-reports-and-artifacts",
     "--debug-output only maestro.log, while screenshots, video, commands.json, and AI Reports go to the default test output tree."),
    ("logging.md", "the reference names the failed-step files step-<n>-<command>-<selector>.png; the page writes the pattern as",
     f"{M}/maestro-flows/workspace-management/test-reports-and-artifacts", "named step-<NNN>-<type>-<detail>.png"),
    ("logging.md", "the reference lists maestro.log, commands.json, logs/device-logcat.txt, screenshots/, and screen-hierarchy/; the page also lists",
     f"{M}/maestro-flows/workspace-management/test-reports-and-artifacts", "manifest.json An index of everything in the folder."),
    ("logging.md", "the page also describes a crash file the reference does not mention",
     f"{M}/maestro-flows/workspace-management/test-reports-and-artifacts", "A crash lands here as crash-report.txt on both platforms"),
    ("automation-failures.md", "the reference: a failed assertVisible gave up after 17.0 seconds on Maestro 2.14.0; the page (which the reference quotes and marks as differing)",
     f"{M}/reference/commands-available/assertvisible", "If you expect an element to take longer than 7 seconds to appear, use the extendedWaitUntil command."),
]


def test(url, phrase):
    if url not in pages:
        status, final, raw, tries = fetch(url)
        pages[url] = page_text(raw) if raw else ""
    return squash(phrase) in squash(pages[url])


print("## B. Sentences of the cited pages")
found = missing = 0
for i, (ref, claim, url, phrase) in enumerate(ROWS, 1):
    hit = test(url, phrase)
    cited_here = url in cited
    found += hit; missing += (not hit)
    print(f"{'FOUND    ' if hit else 'NOT FOUND'} {i:>2}. [{ref}] {claim}")
    print(f"             page: {url}{'' if cited_here else '   (NOT in any sources: block)'}")
    print(f"             sentence tested: {phrase}")
print(f"tally B: {found} of {len(ROWS)} found; not found: {missing}")
print()
print("-- controls (the test can fail):")
cok = 0
for label, url, phrase, want in CONTROLS:
    hit = test(url, phrase)
    cok += (hit == want)
    print(f"{'as expected' if hit == want else 'UNEXPECTED '}  {label}: {'found' if hit else 'not found'}")
print(f"controls as expected: {cok} of {len(CONTROLS)}")
print()
print("-- where a cited page reads differently from, or says more than, the reference (each sentence below IS on the page):")
dfound = 0
for i, (ref, note, url, phrase) in enumerate(DIFFERS, 1):
    hit = test(url, phrase)
    dfound += hit
    print(f"{'ON PAGE    ' if hit else 'NOT ON PAGE'} d{i}. [{ref}] {note}")
    print(f"             page: {url}")
    print(f"             the page's words: {phrase}")
print(f"tally of differing rows on the page: {dfound} of {len(DIFFERS)}")
print()

# ---------------------------------------------------------------- part C
print("## C. logcat options on developer.android.com/tools/logcat")
print("logging.md's sources: line rests -b, -c, -d, -t, -T, --pid, -s, -e, and -g on `adb logcat --help`; this counts each on the documentation page.")
lt = pages[f"{A}/tools/logcat"]
for opt in ["-b", "-c", "-d", "-t", "-T", "--pid", "-s", "-e", "-g", "-v"]:
    n = len(re.findall(r"(?<![\w-])" + re.escape(opt) + r"(?![\w-])", lt))
    print(f"  {opt:<6} {n} occurrences as a separate word")
print(f"  (page text: {len(lt)} characters after tags are stripped)")
print()

# ---------------------------------------------------------------- part D
print("## D. Installed help text (host side; `adb logcat --help` and `am help` run on a device and are not read here)")
home = os.path.expanduser("~")


def run(cmd):
    r = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
    return (r.stdout + r.stderr).replace(home, "~"), r.returncode


def section(title, cmd, pattern, context=0):
    out, rc = run(cmd)
    out = re.sub(r"\x1b\[[0-9;]*[A-Za-z]", "", out)
    lines = out.split("\n")
    print(f"$ {' '.join(c.replace(home, '~') for c in cmd)}    (exit {rc}; lines matching /{pattern}/)")
    keep = set()
    for i, l in enumerate(lines):
        if re.search(pattern, l):
            keep.update(range(i, min(len(lines), i + 1 + context)))
    for i in sorted(keep):
        print(f"  {i + 1:>3}: {lines[i].rstrip()[:200]}")
    if not keep:
        print("  (no line matched)")
    print()


adb = os.path.join(home, "Android/Sdk/platform-tools/adb")
mae = os.path.join(home, ".maestro/bin/maestro")
section("adb version", [adb, "version"], r"Version|version")
section("adb help", [adb, "help"], r"bugreport|-s SERIAL")
section("maestro version", [mae, "--version"], r"\d")
section("maestro --help", [mae, "--help"], r"--device|--udid|check-syntax|hierarchy|^\s+test\b", 1)
section("maestro test --help", [mae, "test", "--help"], r"--debug-output|--flatten-debug-output|--test-output-dir|^Usage", 2)

print(f"closing tally: URLs answering 200: {ok200} of {len(cited)}; sentences found: {found} of {len(ROWS)}; controls as expected: {cok} of {len(CONTROLS)}; differing rows on the page: {dfound} of {len(DIFFERS)}")
