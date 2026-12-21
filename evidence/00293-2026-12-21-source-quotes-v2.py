#!/usr/bin/env python3
"""Source check for skills/expo-android-emulator, second version: fetch every cited page live and test
each quoted or stated documentation fact for the page's own words.

usage (from the repository root): python3 -I 00293-2026-12-21-source-quotes-v2.py <base> <head>
Rows Q1 to Q7 and F1 to F86 and controls C1 to C3 are the first version's, unchanged. New in this
version: the two Maestro pages the revision cites (keys mav and mcond), rows F87 to F98 for the
facts the revision added, six more sweep needles, and section 5 (installed adb help).
Reads the five new files from <head> with git show; never the working tree. Standard library only;
pages are fetched with curl. A phrase is tested with markup stripped and ALL white space removed
from both sides (backticks, asterisks, and backslashes removed too; Markdown links reduced to
their text; curly quotes straightened). Case-sensitive first, then case-insensitive.
"""
import datetime
import html
import re
import subprocess
import sys

BASE, HEAD = sys.argv[1], sys.argv[2]
NEW = 'skills/expo-android-emulator/'
FILES = {'S': 'SKILL.md', 'LK': 'references/launch-kinds.md', 'DB': 'references/development-builds.md',
         'EG': 'references/expo-go.md', 'KP': 'references/known-prompts.md'}

def sh(*a):
    return subprocess.run(a, capture_output=True, text=True)

text = {k: sh('git', 'show', f'{HEAD}:{NEW}{v}').stdout for k, v in FILES.items()}

print('# Source check: each cited page fetched live with curl, then each quoted or stated documentation fact tested for the page\'s own words.')
print(f'# base {BASE}  head {HEAD}  files read with git show from the head')
print(f'# {datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")}  '
      f'{sh("git", "--version").stdout.strip()}  {sh("curl", "--version").stdout.splitlines()[0]}  Python {sys.version.split()[0]}')
print()

# ---- the cited URLs, from the sources: blocks
cited = {}
for k, t in text.items():
    fm = re.match(r'(?s)---\n(.*?)\n---\n', t).group(1)
    for m in re.finditer(r'https?://[^\s)"]+', fm):
        cited.setdefault(m.group(0), []).append(k)
urls = sorted(cited)
print(f'== 1. the {len(urls)} distinct URLs in the sources: blocks, fetched live (curl -L, up to 3 tries)')

def fetch(u):
    last = None
    for attempt in range(1, 4):
        r = subprocess.run(['curl', '-sL', '--max-time', '40', '-A', 'curl-source-check', '-w', '\n%{http_code} %{num_redirects} %{url_effective}', u],
                           capture_output=True)
        out = r.stdout.decode('utf-8', 'replace')
        body, _, meta = out.rpartition('\n')
        parts = meta.split(' ', 2)
        last = (parts[0] if parts else '000', parts[1] if len(parts) > 1 else '?', parts[2] if len(parts) > 2 else '', body, attempt)
        if last[0] == '200':
            break
    return last

def strip_html(s):
    s = re.sub(r'(?is)<(script|style|noscript|svg)\b.*?</\1>', ' ', s)
    s = re.sub(r'(?s)<!--.*?-->', ' ', s)
    s = re.sub(r'(?s)<[^>]+>', ' ', s)
    return html.unescape(s)

def norm(s):
    s = html.unescape(s)
    s = re.sub(r'\[([^\]]*)\]\((?:[^()]|\([^)]*\))*\)', r'\1', s)   # [text](url) -> text
    for a, b in (('\u2018', "'"), ('\u2019', "'"), ('\u201c', '"'), ('\u201d', '"'), ('\u00a0', ' '), ('\u200b', '')):
        s = s.replace(a, b)
    s = re.sub(r'[`*\\]', '', s)
    return re.sub(r'\s+', '', s)

pages = {}   # url -> list of (form, normalized text, raw text)
ok200 = 0
for u in urls:
    code, nred, eff, body, tries = fetch(u)
    ok200 += code == '200'
    forms = []
    if code == '200':
        forms.append(('html', norm(strip_html(body)), strip_html(body)))
    line = f'  {code}  tries {tries}  redirects {nred}  {u}'
    if eff and eff != u:
        line += f'  -> final {eff}'
    print(line + f'   cited by {",".join(cited[u])}')
    if 'docs.expo.dev' in u or 'docs.maestro.dev' in u:
        for mu in (u.rstrip('/') + '.md', u.rstrip('/') + '/index.md'):
            c2, _, _, b2, _ = fetch(mu)
            if c2 == '200' and not b2.lstrip().lower().startswith('<!doctype') and '<html' not in b2[:300].lower():
                forms.insert(0, ('md', norm(b2), b2))
                print(f'       Markdown form read: {mu}  ({len(b2)} bytes)')
                break
        else:
            print('       no Markdown form answered 200; the stripped HTML is used')
    pages[u] = forms
print(f'  {ok200} of {len(urls)} answered 200')
print('  Redirects were read with curl (num_redirects and url_effective above); the GitHub API cannot read other hosts.')
print('  The Markdown form of an Expo page carries a block addressed to automated readers; it is page content and was not acted on.')

E = 'https://docs.expo.dev/'
P = {
    'faq': E + 'develop/development-builds/faq/',
    'intro': E + 'develop/development-builds/introduction/',
    'use': E + 'develop/development-builds/use-development-builds/',
    'wf': E + 'develop/development-builds/development-workflows/',
    'dc': E + 'versions/latest/sdk/dev-client/',
    'cli': E + 'more/expo-cli/',
    'local': E + 'guides/local-app-development/',
    'tools': E + 'debugging/tools/',
    'setup': E + 'get-started/set-up-your-environment/',
    'ase': E + 'workflow/android-studio-emulator/',
    'linkin': E + 'linking/into-your-app/',
    'linkov': E + 'linking/overview/',
    'net': 'https://developer.android.com/studio/run/emulator-networking-address',
    'rndbg': 'https://reactnative.dev/docs/debugging',
    'rndev': 'https://reactnative.dev/docs/running-on-device',
    'mrn': 'https://docs.maestro.dev/get-started/supported-platform/react-native',
    'mla': 'https://docs.maestro.dev/reference/commands-available/launchapp',
    'mol': 'https://docs.maestro.dev/reference/commands-available/openlink',
    'mav': 'https://docs.maestro.dev/reference/commands-available/assertvisible',
    'mcond': 'https://docs.maestro.dev/maestro-flows/flow-control-and-logic/conditions',
}
missing = [k for k, v in P.items() if v not in pages]
if missing:
    print('  page keys not among the cited URLs:', missing)

def locate(fk, phrase):
    """Line of the first match of phrase in the head file, white space flexible."""
    rx = r'\s+'.join(re.escape(w) for w in phrase.split())   # a line break and its indentation count as white space
    m = re.search(rx, text[fk])
    return (text[fk].count('\n', 0, m.start()) + 1) if m else None

EXACT_ONLY = {'developmentClient', '--android', 'testID'}   # short keys where ignoring case or spaces would match ordinary prose

def test(page_key, phrase):
    forms = pages.get(P[page_key], [])
    n = norm(phrase)
    if phrase in EXACT_ONLY:
        for form, _, raw in forms:
            if phrase in raw:
                return f'found ({form}, exact case, white space kept)'
        return 'NOT FOUND'
    for form, body, _ in forms:
        if n in body:
            return f'found ({form}, exact case)'
    for form, body, _ in forms:
        if n.lower() in body.lower():
            return f'found ({form}, case-insensitive)'
    return 'NOT FOUND'

def nearest(page_key, word):
    out = []
    for form, _, raw in pages.get(P[page_key], []):
        for l in raw.splitlines():
            if word.lower() in l.lower():
                out.append(re.sub(r'\s+', ' ', l).strip()[:260])
        if out:
            break
    return out[:3]

# id, kind (Q = a sentence the file puts in double quotes; F = a stated fact), file, phrase in the file,
# page, the page's words tested, a word to show the nearest page line when not found, note when it differs
ROWS = [
 ('Q1', 'Q', 'LK', 'is shipped with the app itself', 'faq', 'is shipped with the app itself', 'shipped', None),
 ('Q2', 'Q', 'LK', 'is live reloaded from your local machine', 'faq', 'is live reloaded from your local machine', 'reloaded', None),
 ('Q3', 'Q', 'LK', 'disabled in release (production) builds', 'rndbg', 'are disabled in release (production) builds', 'release', None),
 ('Q4', 'Q', 'DB', 'compiles and installs the native binary', 'local', 'compiles and installs the native binary on your device or emulator, then starts the Metro bundler', 'compiles', None),
 ('Q5', 'Q', 'DB', 'Special alias to your host loopback interface', 'net', 'Special alias to your host loopback interface', 'alias', None),
 ('Q6', 'Q', 'EG', 'comes with a fixed set of native libraries built in', 'faq', 'comes with a fixed set of native libraries built in', 'fixed set', None),
 ('Q7', 'Q', 'EG', 'you cannot use `launchApp` with a custom `appId`', 'mrn', 'you cannot use `launchApp` with a custom `appId` because your app runs inside the Expo container', 'launchApp', None),
 ('F1', 'F', 'KP', 'shell input keyevent 82', 'tools', 'adb shell input keyevent 82', 'keyevent', None),
 ('F2', 'F', 'KP', 'Expo and React Native both document this command', 'rndbg', 'adb shell input keyevent 82', 'keyevent', None),
 ('F3', 'F', 'KP', '`Cmd+M` / `Ctrl+M` shortcut', 'tools', 'Press Cmd ⌘ + M or Ctrl + M.', 'Ctrl', None),
 ('F4', 'F', 'KP', '`Cmd+M` / `Ctrl+M` shortcut', 'rndbg', 'Cmd ⌘ + M (macOS) or Ctrl + M (Windows and Linux)', 'Ctrl', None),
 ('F5', 'F', 'KP', 'M in the Expo CLI terminal', 'tools', 'you can open this menu by pressing M in the terminal where Expo CLI has started the development server', 'pressing M', None),
 ('F6', 'F', 'KP', 'M in the terminal UI opens the menu', 'cli', '| M | Open the dev menu on any connected native device (web not supported). |', 'dev menu', None),
 ('F7', 'F', 'DB', 'defaults to 8081', 'cli', '`--port`: Port to start the dev server on', '--port', None),
 ('F8', 'F', 'DB', 'defaults to 8081', 'cli', 'to automatically use the first available port. Default: **8081**.', 'Default', None),
 ('F9', 'F', 'DB', 'always targets a development build', 'cli', '`--dev-client`: Always launch the app in a development build.', '--dev-client', None),
 ('F10', 'F', 'EG', '`--go` always targets Expo Go', 'cli', '`--go`: Always launch the app in Expo Go.', '--go', None),
 ('F11', 'F', 'DB', 'picks a development build when `expo-dev-client` is installed', 'cli', 'automatically launches the app in a development build if `expo-dev-client` is installed in the project. Otherwise, it launches the app in Expo Go.', 'Otherwise', None),
 ('F12', 'F', 'DB', "turns off Expo CLI's interactive functionality", 'cli', 'When enabled, the CLI will disable interactive functionality, skip optional prompts, and fail on non-optional prompts.', 'interactive functionality', None),
 ('F13', 'F', 'KP', 'EXPO_NO_DEV_MENU defaults to 1 when the CLI is not interactive', 'cli', 'Defaults to `1` when Expo CLI is not interactive, such as in CI or without a TTY.', 'EXPO_NO_DEV_MENU', None),
 ('F14', 'F', 'DB', 'because Expo CLI was not interactive, the link already carried', 'wf', 'Expo CLI does this by default when it is not interactive, such as in CI or without a TTY.', 'not interactive', None),
 ('F15', 'F', 'DB', 'Expo CLI serves the link it would open itself', 'cli', 'The dev server exposes `/_expo/open` so external tools', '_expo/open', None),
 ('F16', 'F', 'DB', '`GET` is a dry run', 'cli', '| `GET` | Dry run: returns the deep link as JSON.', 'Dry run', None),
 ('F17', 'F', 'DB', 'The same endpoint accepts `POST`', 'cli', '| `POST` | Opens the project locally', 'POST', None),
 ('F18', 'F', 'DB', 'the way pressing A in the terminal', 'cli', 'equivalent to pressing I / A / W in the **Terminal UI**', 'equivalent', None),
 ('F19', 'F', 'DB', '_expo/open?platform=android"', 'cli', '`platform` (or `expo-platform` header): `ios`, `android`, or `web`.', 'expo-platform', None),
 ('F20', 'F', 'EG', 'platform=android&runtime=expo', 'cli', '`expo`: force the Expo Go deep link (`exp://', 'force the Expo Go', None),
 ('F21', 'F', 'DB', "`url` is the link, `scheme`", 'cli', '`url`: the deep link', 'the deep link', None),
 ('F22', 'F', 'DB', "`appId` the Android package from the project config", 'cli', '`appId`: the iOS bundle identifier or Android package name resolved from the project config (or native files).', 'appId', None),
 ('F23', 'F', 'DB', '| 58 and later | `<scheme>://?__expo_url=<encoded Metro URL>` |', 'wf', 'In SDK 58 and later, the URL has the following form:', 'SDK 58', None),
 ('F24', 'F', 'DB', '| 58 and later | `<scheme>://?__expo_url=<encoded Metro URL>` |', 'wf', '{scheme}://?__expo_url={manifestUrl}', '__expo_url', None),
 ('F25', 'F', 'DB', '| 57 and earlier |', 'wf', 'SDK 57 and earlier support only the legacy form `{scheme}://expo-development-client/?url={manifestUrl}`.', 'SDK 57', None),
 ('F26', 'F', 'DB', 'Expo documents the older form as still working on SDK 58 and later', 'wf', 'parameters placed next to `url` keep working in SDK 58 and later', 'keep working', None),
 ('F27', 'F', 'DB', '`expo-dev-client` registers `exp+<slug>` by default', 'wf', 'defaults to `exp+{slug}` where', 'exp+', None),
 ('F28', 'F', 'DB', '`slug` from the app config', 'wf', 'is the value set in the app config', 'app config', None),
 ('F29', 'F', 'DB', '`__expo_disable_onboarding=1` skips the first-launch onboarding', 'wf', '| `__expo_disable_onboarding=1` | Skips the onboarding screen that appears on the first launch of a development build after installation. |', '__expo_disable_onboarding', None),
 ('F30', 'F', 'DB', '`__expo_disable_auto_launch=1` keeps the developer menu closed at start', 'wf', '| `__expo_disable_auto_launch=1` | Prevents the dev menu from opening when the app starts, for this launch. |', '__expo_disable_auto_launch', None),
 ('F31', 'F', 'DB', '`__expo_disable_fab=1` hides the tools button', 'wf', '| `__expo_disable_fab=1` | Hides the Tools button (the floating button that opens the dev menu) for this launch. |', '__expo_disable_fab', None),
 ('F32', 'F', 'DB', 'the last two apply to the launched process only', 'wf', '`__expo_disable_fab` and `__expo_disable_auto_launch` apply to the launched process only and never change the saved dev menu settings.', 'launched process', None),
 ('F33', 'F', 'DB', 'onboarding stays dismissed once skipped', 'wf', 'Onboarding stays dismissed', 'onboarding', 'the workflows page does not carry this sentence; see F34'),
 ('F34', 'F', 'DB', 'onboarding stays dismissed once skipped', 'cli', 'Onboarding stays dismissed.', 'stays dismissed', None),
 ('F35', 'F', 'DB', 'The older form takes `disableOnboarding=1`', 'wf', 'The legacy form and its `disableOnboarding=1`, `disableFab=1`, and `disableAutoLaunch=1` parameters placed next to `url`', 'disableOnboarding', None),
 ('F36', 'F', 'DB', 'is a reserved path on the app\'s scheme', 'wf', 'Avoid using `expo-development-client` in your app-specific deep links in the path, as it is a reserved path used for launching an updated URL.', 'reserved path', None),
 ('F37', 'F', 'DB', '`launchMode` defaults to `most-recent`', 'dc', '| `launchMode` | `"most-recent"` |', 'launchMode', None),
 ('F38', 'F', 'DB', 'launchMode, addGeneratedScheme, toolsButton, skipOnboarding, showMenuAtLaunch', 'dc', '| `addGeneratedScheme` | `true` | By default, `expo-dev-client` will register a custom URL scheme to open a project.', 'addGeneratedScheme', None),
 ('F39', 'F', 'KP', '`showMenuAtLaunch` defaults to `true`', 'dc', '| `showMenuAtLaunch` | `true` | Show the developer menu immediately after launching the app. |', 'showMenuAtLaunch', None),
 ('F40', 'F', 'DB', 'takes `showMenuAtLaunch`, `skipOnboarding`, and `toolsButton`', 'dc', '| `skipOnboarding` | `false` | Skip the onboarding screen that shows in the dev menu on the first launch of the app. |', 'skipOnboarding', None),
 ('F41', 'F', 'DB', 'takes `showMenuAtLaunch`, `skipOnboarding`, and `toolsButton`', 'dc', '| `toolsButton` | `true` | Whether to show the floating tools button by default.', 'toolsButton', None),
 ('F42', 'F', 'LK', '`embeddedBundle`); for one of those', 'dc', '| `embeddedBundle` | `false` | Whether to enable loading an embedded JavaScript bundle from the launcher.', 'embeddedBundle', None),
 ('F43', 'F', 'DB', 'include `--device`, `--port`, and `--no-bundler`', 'cli', '`--no-bundler`: Skip starting the dev server.', '--no-bundler', None),
 ('F44', 'F', 'DB', 'include `--device`, `--port`, and `--no-bundler`', 'cli', '`-d, --device [device]`: Device name or ID to build the app on.', '--device', None),
 ('F45', 'F', 'DB', 'include `--device`, `--port`, and `--no-bundler`', 'cli', '`-p, --port <port>`: Port to start the development server.', '--port <port>', None),
 ('F46', 'F', 'LK', 'the debug, debugOptimized, and release variants', 'cli', '##### `debug` variant', 'variant', None),
 ('F47', 'F', 'LK', 'the debug, debugOptimized, and release variants', 'cli', '##### `debugOptimized` variant', 'debugOptimized', None),
 ('F48', 'F', 'LK', 'the debug, debugOptimized, and release variants', 'cli', '##### `release` variant', 'release', None),
 ('F49', 'F', 'DB', 'a build profile with `developmentClient: true`', 'dc', 'set `developmentClient` to `true` on a build profile in your **eas.json**', 'developmentClient', None),
 ('F50', 'F', 'DB', 'a build profile with `developmentClient: true`', 'intro', 'developmentClient', 'eas.json', 'the introduction page names a development profile in eas.json, not the developmentClient key; the dev-client page (also cited by this file) carries it, see F49'),
 ('F51', 'F', 'DB', 'adb reverse tcp:8081 tcp:8081', 'rndev', 'adb reverse tcp:8081 tcp:8081', 'adb reverse', None),
 ('F52', 'F', 'DB', '`stopApp` defaults to `true`', 'mla', 'as `stopApp` defaults to `true`', 'stopApp', None),
 ('F53', 'F', 'DB', 'opens a deep link on the device', 'mol', 'Opens a URL or deep link on the target device.', 'deep link', None),
 ('F54', 'F', 'EG', "the port in Maestro's own example is not Expo CLI's default", 'mrn', '- openLink: exp://127.0.0.1:19000', 'openLink', None),
 ('F55', 'F', 'EG', 'should use `openLink` with the development URL', 'mrn', 'Instead, use the `openLink` command with your development URL.', 'development URL', None),
 ('F56', 'F', 'EG', 'the Play Store id host.exp.exponent', 'setup', 'play.google.com/store/apps/details?id=host.exp.exponent', 'host.exp.exponent', None),
 ('F57', 'F', 'EG', 'installs Expo Go on the emulator by itself when you press A', 'setup', 'press A to open the Android Emulator. Expo CLI will install Expo Go automatically.', 'install Expo Go automatically', None),
 ('F58', 'F', 'EG', '(or start it with `--android`)', 'ase', 'npx expo start --android', 'expo start', None),
 ('F59', 'F', 'EG', '(or start it with `--android`)', 'cli', '--android', 'npx expo start', 'the Expo CLI page, which the file cites for the launch target, does not print the --android flag; the Android Studio Emulator page does (F58), as the command that opens the app to install the required Expo Go'),
 ('F60', 'F', 'EG', 'bunx expo-go download android <sdk-version>', 'ase', 'npx expo-go download android latest', 'expo-go download', None),
 ('F61', 'F', 'EG', 'bunx expo-go download android <sdk-version>', 'ase', 'by passing an SDK version, or use `latest` for the latest SDK version', 'SDK version', None),
 ('F62', 'F', 'EG', 'writes Expo-Go-<version>.apk to the current directory', 'ase', 'This command downloads the Expo Go app to the current directory', 'current directory', None),
 ('F63', 'F', 'EG', "The link is on Expo Go's `exp://` scheme", 'linkin', 'By default, Expo Go uses the `exp://` scheme.', 'exp://', None),
 ('F64', 'F', 'EG', 'support for incoming links in Expo Go is limited', 'linkov', 'Support for incoming links in Expo Go is limited.', 'incoming links', None),
 ('F65', 'F', 'EG', 'recommends a development build for testing them', 'linkov', "We recommend using Development builds to test your app's linking strategies.", 'recommend', None),
 ('F66', 'F', 'KP', 'Expo documents it for the first launch after installation', 'wf', 'the onboarding screen that appears on the first launch of a development build after installation', 'first launch', None),
 ('F67', 'F', 'KP', 'after an unrecoverable error such as a syntax error', 'rndbg', 'When an unrecoverable error occurs, such as a JavaScript syntax error, LogBox will open with the location of the error.', 'unrecoverable', None),
 ('F68', 'F', 'KP', 'LogBox stays until the code is fixed', 'rndbg', 'In this state, LogBox is not dismissable since your code cannot be executed.', 'dismissable', None),
 ('F69', 'F', 'KP', "LogBox is React Native's in-app display of logged errors", 'rndbg', 'LogBox is an in-app tool that displays when warnings or errors are logged by your app.', 'in-app tool', None),
 ('F70', 'F', 'LK', 'Expo Go is a pre-built app', 'faq', 'Expo Go is a pre-built native app', 'pre-built', None),
 ('F71', 'F', 'EG', 'cannot be changed after it is installed', 'faq', "it can't be changed after you install it", "can't be changed", None),
 ('F72', 'F', 'EG', 'or its own app name and icon, needs a development build', 'faq', 'To add new native libraries or change things like your app name and icon, you need to build your own native app (a development build).', 'app name and icon', None),
 ('F73', 'F', 'LK', 'a debug build with expo-dev-client is a development build', 'local', 'then a debug build of your project will include the `expo-dev-client` UI and tooling, and we call these development builds', 'development builds', None),
 ('F74', 'F', 'LK', 'expo-dev-client adds the launcher UI to debug builds', 'dc', '`expo-dev-client` adds various useful development tools to your debug builds:', 'debug builds', None),
 ('F75', 'F', 'LK', 'expo-dev-client adds the launcher UI to debug builds', 'dc', 'A configurable launcher UI', 'launcher UI', None),
 ('F76', 'F', 'DB', 'Launched from the home screen it shows a launcher', 'use', "If you launch the development build from your device's Home screen, you will see your launcher screen", 'launcher screen', None),
 ('F77', 'F', 'EG', 'The automation parameters work here too', 'wf', 'The same parameters work on Expo Go launch URLs, for example `exp://192.168.1.10:8081?__expo_disable_auto_launch=1`.', 'Expo Go launch URLs', None),
 ('F78', 'F', 'KP', 'keeping the menu closed at launch', 'tools', 'EXPO_NO_DEV_MENU=1 npx expo start', 'EXPO_NO_DEV_MENU', None),
 ('F79', 'F', 'KP', 'the __expo_disable_ parameters and what each prevents; EXPO_NO_DEV_MENU', 'wf', 'Set `EXPO_NO_DEV_MENU=1` when you start Expo CLI to add these parameters to every launch URL, QR code, and redirect for that session.', 'EXPO_NO_DEV_MENU', None),
 ('F80', 'F', 'DB', 'npx expo run:android; npx expo start targets the development build', 'intro', '`npx expo run:android`', 'run:android', None),
 ('F81', 'F', 'DB', 'npx expo run:android; npx expo start targets the development build', 'intro', 'Start the development server with `npx expo start` once the build is installed.', 'npx expo start', None),
 ('F82', 'F', 'S', 'what a development build is; expo-dev-client', 'intro', 'It includes the `expo-dev-client` library, which augments the built-in React Native development tooling.', 'expo-dev-client', None),
 ('F83', 'F', 'DB', 'alias to the host loopback interface', 'net', '(127.0.0.1 on your development machine)', '127.0.0.1', None),
 ('F84', 'F', 'KP', 'A release build', 'rndbg', 'are disabled in release (production) builds', 'release', None),
 ('F85', 'F', 'EG', 'Get the matching Expo Go', 'ase', 'to install the matching version of Expo Go', 'matching version', None),
 ('F86', 'F', 'EG', 'Get the matching Expo Go', 'ase', 'How do I install a specific version of Expo Go?', 'specific version', None),
 ('F87', 'F', 'DB', "A bare string is Maestro's shorthand for the `text` selector", 'mav', 'You can specify the selector as a single string (shorthand for the `text` property) or as a YAML object with multiple properties.', 'shorthand', None),
 ('F88', 'F', 'DB', 'a bare string is shorthand for the text selector; id is its own field', 'mav', '| `id` | The ID of the element. |', 'The ID', None),
 ('F89', 'F', 'DB', 'so it matches visible copy', 'mav', '| `text` | The text content of the element. |', 'text content', None),
 ('F90', 'F', 'DB', 'To assert by `testID`, name the field:', 'mav', 'or as a YAML object with multiple properties', 'YAML object', None),
 ('F91', 'F', 'DB', 'misses a `testID` that differs from the label', 'mav', 'testID', 'ID of the element', 'the assertVisible page never uses the word testID and has no example with id; it lists id as "The ID of the element". That a React Native testID is what Maestro reads as id, and that the bare string misses it, rest on the file\'s own sample run, not on this page; the React Native page, which expo-go.md cites and this file does not, carries the mapping (F98)'),
 ('F92', 'F', 'EG', 'The bare string matches visible text.', 'mav', 'This example asserts that an element containing the text `My Button` is visible on the screen.', 'containing the text', None),
 ('F93', 'F', 'KP', 'runFlow with when and visible runs its commands only when the selector is visible', 'mcond', '| `visible` | Executed if the element matching the selector is visible.', 'Executed if', None),
 ('F94', 'F', 'KP', 'and is skipped when it is not', 'mcond', 'If the condition inside the `when` block evaluates to `true`, Maestro executes the command; otherwise, Maestro simply skips that command and moves on to the next one.', 'skips', None),
 ('F95', 'F', 'KP', 'step 2 is `runFlow` with a `when: visible` condition', 'mcond', 'You combine `runFlow` and `when`:', 'combine', None),
 ('F96', 'F', 'KP', '    commands:\n      - tapOn: "Continue"', 'mcond', 'You can use the `commands` list to define multiple actions inline.', 'inline', None),
 ('F97', 'F', 'KP', 'visible: "This is the developer menu.*"', 'mcond', 'regular expression', 'Selectors', 'the flow\'s first condition ends in `.*`, which works only if the text selector is read as a regular expression; neither the conditions page nor the assertVisible page says so, and the Selectors page they link to is not among the cited sources'),
 ('F98', 'F', 'EG', 'To assert by `testID`, use the `id` field', 'mrn', 'The best practice is to use the `testID` property, which Maestro maps to a unique `id`.', 'testID', None),
]

print('\n== 2. the table: id | kind | file:line at the head | page | tested words | result')
print('   kind Q = a sentence the file puts in double quotes and credits to documentation; F = a stated documentation fact, tested by the page\'s own sentence')
res = {}
for rid, kind, fk, phrase, pk, tested, word, note in ROWS:
    ln = locate(fk, phrase)
    r = test(pk, tested)
    res[rid] = (r, kind, fk, ln, phrase, pk, tested, note)
    page = P[pk].replace('https://', '')
    print(f'  {rid} | {kind} | {FILES[fk]}:{ln if ln else "phrase not in file"} | {page} | {tested!r} | {r}')
    if r == 'NOT FOUND':
        for l in nearest(pk, word):
            print(f'        nearest on the page ({word!r}): {l}')

print('\n== 3. sweep: flags and keys the files name, on every cited page (Markdown form when read, else stripped HTML; exact case, white space kept)')
for needle in ('--android', 'developmentClient', 'expo-go download', 'runtime=expo', '19000', 'keyevent 82', '__expo_disable_', 'debugOptimized', 'adb reverse',
               'testID', 'regular expression', '7 seconds', 'shorthand', 'optional: true', 'regex'):
    hits = []
    for u in urls:
        forms = pages.get(u, [])
        if forms and needle in forms[0][2]:
            hits.append(u.replace('https://', ''))
    print(f'  {needle!r}: on {len(hits)} of {len(urls)} pages: {hits}')

print('\n== 4. controls')
ctl = [
 ('C1', 'a true quote on its page', 'faq', 'is shipped with the app itself', True),
 ('C2', 'the same quote with one word changed', 'faq', 'is shipped with the application itself', False),
 ('C3', 'the true quote tested against the wrong page', 'rndbg', 'is shipped with the app itself', False),
]
cok = 0
for cid, what, pk, phrase, expect in ctl:
    r = test(pk, phrase)
    good = (r != 'NOT FOUND') == expect
    cok += good
    print(f'  {cid} | {what} | {P[pk].replace("https://", "")} | {phrase!r} | {r} | {"as expected" if good else "UNEXPECTED"}')

print('\n== 5. the installed adb: version and the reverse lines of `adb help` (the non-URL source the revision added)')
import os
adb = os.path.expanduser('~/Android/Sdk/platform-tools/adb')
v = sh(adb, 'version').stdout.splitlines()
for l in v:
    print('  ' + (l if not l.startswith('Installed as') else 'Installed as <sdk>/platform-tools/adb'))
hp = sh(adb, 'help')
helptext = (hp.stdout + hp.stderr).splitlines()
for i, l in enumerate(helptext, 1):
    if 'reverse' in l:
        print(f'  adb help line {i}: {l}')
for needle in ('reverse --remove REMOTE', 'reverse --remove-all', 'reverse --list'):
    hit = [i for i, l in enumerate(helptext, 1) if needle in l]
    print(f'  {needle!r} in adb help: lines {hit}')
dbl = [i for i, l in enumerate(text['DB'].splitlines(), 1) if 'reverse --remove' in l]
print(f'  development-builds.md lines at the head with `reverse --remove`: {dbl}')
for i in dbl:
    print('      ' + text['DB'].splitlines()[i - 1].strip()[:200])

q = [v for k, v in res.items() if v[1] == 'Q']
f = [v for k, v in res.items() if v[1] == 'F']
nf = [(k, v) for k, v in res.items() if v[0] == 'NOT FOUND']
nofile = [(k, v) for k, v in res.items() if v[3] is None]
print(f'\n== tally: {ok200} of {len(urls)} URLs answered 200; quoted sentences found {sum(v[0] != "NOT FOUND" for v in q)} of {len(q)}; '
      f'stated facts found {sum(v[0] != "NOT FOUND" for v in f)} of {len(f)}; NOT FOUND rows {len(nf)}; '
      f'case-insensitive-only matches {sum("case-insensitive" in v[0] for v in res.values())}; controls as expected {cok} of {len(ctl)}; '
      f'rows whose file phrase was not located {len(nofile)}')

print('\nWhere the text says more than the page, or differs')
n = 0
for k, v in nf:
    r, kind, fk, ln, phrase, pk, tested, note = v
    n += 1
    print(f'  {n}. [{k}] {FILES[fk]}:{ln}  file: {phrase!r}  page {P[pk].replace("https://", "")}: {tested!r} NOT FOUND. {note or ""}')
extra = [
 ('F60', 'the file writes the command as `bunx expo-go download android <sdk-version>`; the page prints `npx expo-go download android latest` and says an SDK version may be passed (F61). The runner and the argument differ from the printed example; the argument form is documented in words.'),
 ('F54', "the page's example is `exp://127.0.0.1:19000`; the file says that port is not Expo CLI's default, and the Expo CLI page gives 8081 (F8). The file's own flow uses 10.0.2.2 and 8081."),
 ('F11', 'the file says a project without expo-dev-client targets Expo Go "by default"; the page says so for `npx expo start`. For GET /_expo/open the page describes `runtime` `default` as falling back to a disambiguation page when the project has both; the file asks with runtime=expo.'),
 ('F17', 'the file says POST "takes no device serial"; the page lists only the `platform` and `runtime` query parameters, which is consistent, but no sentence on the page says a serial cannot be given.'),
 ('F66', 'the file says onboarding is documented "for the first launch after installation" of "a development build or Expo Go"; the page sentence names a development build only. The dev-client page says "on the first launch of the app" (F40).'),
 ('F7', 'the file says "Every link below must carry the same port"; that is the file\'s own instruction, not a page sentence.'),
 ('F30', 'the file words the three parameters as skips, keeps closed, and hides; the page adds "for this launch" to the last two, which the file carries as "apply to the launched process only" (F32).'),
]
for k, msg in extra:
    r, kind, fk, ln, phrase, pk, tested, note = res[k]
    n += 1
    print(f'  {n}. [{k}, {r}] {FILES[fk]}:{ln}  {msg}')
for k, v in res.items():
    if v[7] and v[0] != 'NOT FOUND':
        n += 1
        print(f'  {n}. [{k}, {v[0]}] {FILES[v[2]]}:{v[3]}  note: {v[7]}')
