---
title: Driving the UI
summary: find targets in the view hierarchy, write and run a Maestro flow that selects by testID or text, waits, and asserts, log in from secrets held outside the repo, and use a coordinate only inside bounds verified this run
status: complete
sources:
  - "maestro --help, maestro test --help, maestro hierarchy --help, and maestro studio --help (Maestro 2.14.0: the subcommands, --device, -e/--env, --format, --output, --test-output-dir, --compact)"
  - "Observed, reproducible (Maestro 2.14.0 against the stock Settings app of an API 34 google_apis emulator): the hierarchy JSON attributes, id and text matching, how long assertVisible, assertNotVisible, and tapOn wait before they fail, the exit codes, where the run's artifacts land, and that they record typed text"
  - "adb shell input (usage text: tap, swipe), adb shell uiautomator help (dump), and adb shell cmd media_session volume --get (reading a stock SeekBar's effect back)"
  - "Observed, reproducible (bash 5.3 and jq 1.8.1): the slider block's jq filter prints nothing for a hierarchy with no SeekBar (the Settings home screen) and null for a SeekBar node with no bounds attribute (a hand-written JSON file); in both cases, and for bounds of [0,0][0,0] (hand-written), the block sends no input"
  - https://docs.maestro.dev/reference/selectors/core-selectors (text and id are regular expressions; id maps to the Android resource ID; text includes contentDescription; point)
  - https://docs.maestro.dev/get-started/supported-platform/react-native (a testID is what the id selector matches)
  - https://docs.maestro.dev/reference/commands-available/tapon (point takes percentages or absolute pixels)
  - https://docs.maestro.dev/reference/commands-available/assertvisible (states a wait and retry of up to 7 seconds; the installed 2.14.0 took about 17, per the observed entry above)
  - https://docs.maestro.dev/reference/commands-available/assertnotvisible
  - https://docs.maestro.dev/reference/commands-available/extendedwaituntil (visible, notVisible, timeout in milliseconds)
  - https://docs.maestro.dev/reference/commands-available/inputtext
  - https://docs.maestro.dev/reference/commands-available/launchapp (clearState)
  - https://docs.maestro.dev/reference/commands-available/takescreenshot
  - https://docs.maestro.dev/maestro-flows/flow-control-and-logic/parameters-and-constants (-e NAME=value, ${NAME}, and the MAESTRO_ prefix)
  - https://docs.maestro.dev/maestro-flows/workspace-management/test-reports-and-artifacts (~/.maestro/tests, one timestamped folder per session)
  - https://docs.maestro.dev/maestro-studio/maestro-studio-overview
---

# Driving the UI

Reference for **android-emulator-harness**. Drive the emulator with **Maestro**
(`$MAESTRO`, resolved and installed per `prerequisites.md`). It finds elements in the
view hierarchy, waits for them, and acts on them, against the installed binary; nothing
is added to the app's build. The rule: **address elements by identity, not coordinates.**
A `testID` or a label survives a re-layout; a pixel does not. See **mobile-accessibility**
for what makes an app addressable (the `testID`-as-handle versus label-as-name
distinction); this file is the Maestro vocabulary.

Every command uses `$MAESTRO` and `$ADB` from the block in `prerequisites.md`. Maestro's
device argument is optional (`"$MAESTRO" --help`); when `"$ADB" devices` lists more than
one device, name yours with the adb serial, before the subcommand:
`"$MAESTRO" --device emulator-5554 test flows/smoke.yaml`.

## Find what to target: the hierarchy

```bash
"$MAESTRO" hierarchy > /tmp/hierarchy.json   # the live view tree, as JSON
"$MAESTRO" hierarchy --compact               # CSV, one element per line, empty attributes left out
```

Each node carries an `attributes` object. Two nodes from the home screen of the stock
Settings app (API 34 `google_apis` image), trimmed to the attributes that matter:

```json
{ "attributes" : {
    "text" : "",
    "accessibilityText" : "",
    "resource-id" : "com.android.settings:id/search_action_bar",
    "clickable" : "true",
    "bounds" : "[42,591][1038,728]",
    "class" : "android.view.ViewGroup" } }
{ "attributes" : {
    "text" : "Network & internet",
    "accessibilityText" : "",
    "resource-id" : "android:id/title",
    "clickable" : "false",
    "bounds" : "[189,824][625,895]",
    "class" : "android.widget.TextView" } }
```

- **`resource-id`** is what an `id:` selector matches. Maestro's documentation maps `id` to
  the Android resource ID, and names a React Native `testID` as what `id` selects.
- **`text`** is the visible text; **`accessibilityText`** is the content description
  (`uiautomator dump` prints the same value as `content-desc`). A text selector matches
  either.
- **`bounds`** is `[left,top][right,bottom]` in display pixels, the same space
  `adb shell input` and a screenshot use (`capture.md`).

The full dump is large. List only the nodes that have something to select by:

```bash
jq -r '.. | objects | .attributes? | select(. != null)
  | select((.["resource-id"] // "") != "" or (.text // "") != "" or (.accessibilityText // "") != "")
  | [.["resource-id"], .text, .accessibilityText, .bounds] | @tsv' /tmp/hierarchy.json
```

Read this before writing a flow; a selector that "cannot find" an element is an absent or
differently named node here, not a flaky tap. `"$MAESTRO" studio` launches Maestro Studio,
which Maestro's documentation describes as the app for writing, running, and debugging
tests visually; `hierarchy` is the terminal path, and the one this skill uses.

## The targeting ladder

Work down; drop a rung only when the one above cannot do the job.

1. **`id`**: the handle. `{ id: "preview-toggle" }` selects the element a React Native
   app marks with `testID="preview-toggle"`. It does not change with copy, locale, or
   layout. An `id` missing from the dump does not show that the app never set a `testID`:
   the dump holds only what the current screen exposes. Check the screen state first (the
   right screen, finished loading, the element actually rendered), then read the component
   that should carry the `testID`. Only when the component sets none is it a source gap
   (**mobile-accessibility**); then, if you can edit the app, closing it beats dropping a
   rung.
2. **Text**: the name. `tapOn: "Sign in"` is shorthand for `{ text: "Sign in" }`, and
   matches visible text or the content description. Fine for a quick smoke flow, brittle
   as a contract: it drifts with copy and locale.
3. **A coordinate, only inside verified bounds**: see "Coordinates" below. Never a
   guessed pixel.

Both `id` and `text` are regular expressions. A text expression must match the whole
value: `"Network"` does not match a node whose text is `Network & internet`;
`"Network.*"` does (observed). For `id`, the full resource id
(`com.android.settings:id/search_action_bar`) and the part after `:id/`
(`search_action_bar`) both matched (observed on the Settings app).

## A flow

A flow is YAML: a header naming the app, a `---`, then the steps. This one runs as
written against the stock Settings app on an API 34 `google_apis` image, so it can be
tried before your own app is installed:

```yaml
# flows/smoke.yaml
appId: com.android.settings
---
- launchApp
- assertVisible: "Network & internet"    # by text; waits and retries
- tapOn: { id: "search_action_bar" }     # by id; a React Native testID is selected the same way
- inputText: "battery"                   # types into the focused field
- extendedWaitUntil:                     # an explicit wait with its own timeout
    visible: "Battery Saver"
    timeout: 10000
- takeScreenshot: searched
```

For your own app, `appId` is its package name, `id:` takes the `testID`s you set, and
text takes the labels on screen. An app running inside Expo Go, or a development build, is the
exception to `launchApp`; the caveat is in the core `SKILL.md`.

## Waits and assertions

A flow needs no sleeps; the commands wait on the hierarchy.

- **`assertVisible`**, **`assertNotVisible`**, and **`tapOn`** each wait and retry before
  they fail. On Maestro 2.14.0 that took about 17 seconds for all three (observed, from
  the step durations in `commands.json`): `assertVisible` on an id and on text that never
  appear, `assertNotVisible` on text that stays on screen, and `tapOn` on an id that
  never appears, which fails with `Element not found`.
- **Maestro's documentation states a shorter wait**: up to 7 seconds for `assertVisible`.
  Plan around what the installed version does, and time a failing step again after a
  Maestro upgrade.
- **`extendedWaitUntil`** takes `visible` or `notVisible` and a `timeout` in
  milliseconds; use it for a screen that takes longer than the defaults, such as the
  first render after login.
- **End every flow on an assertion of the state the last action should have produced.**
  A tap that was dispatched proves nothing about what the app did with it; the assertion
  is the flow's pass signal.

## Run it

```bash
"$MAESTRO" test flows/smoke.yaml --format junit --output /tmp/maestro-report.xml
```

- **The exit code is the verdict**: 0 when every flow passed, 1 when one failed, with the
  failed step named in the output (`Assertion is false: id: no-such-id is visible`).
- **`--format junit --output <file>`** writes the machine-readable report: one `testcase`
  per flow, `status="SUCCESS"` or `status="ERROR"` with a `failure` element.
- **Artifacts** go to `~/.maestro/tests/<timestamp>/<flow name>/`: `takeScreenshot/<name>.png`
  for each `takeScreenshot` step, `commands.json`, `manifest.json`, and `logs/`. A failed
  flow also gets `screenshots/` and `screen-hierarchy/`, holding the screen and the tree
  at the failing step. `--test-output-dir <dir>` puts the timestamped folder under `<dir>`
  instead (observed).

A passing flow is half the check. The other half is the logcat gate and a screenshot you
read, in `capture.md`.

## Log in

Many apps gate the first screen behind a login, so the first flow authenticates. The
credentials live **outside the repo** and are **never written into a flow file**: the
flow names a variable, and the shell supplies its value at run time.

```yaml
# flows/login.yaml
appId: com.example.app
---
- launchApp:
    clearState: true              # start signed out, so the flow repeats
- tapOn: { id: "email" }
- inputText: ${LOGIN_EMAIL}
- tapOn: { id: "password" }
- inputText: ${LOGIN_PASSWORD}
- tapOn: { id: "sign-in" }
- assertVisible: { id: "home" }
```

```bash
set -a; . "$HOME/.config/example-app/test-credentials.env"; set +a   # LOGIN_EMAIL=..., LOGIN_PASSWORD=...
"$MAESTRO" test flows/login.yaml -e LOGIN_EMAIL="$LOGIN_EMAIL" -e LOGIN_PASSWORD="$LOGIN_PASSWORD"
```

- **`-e NAME=value`** (long form `--env`) passes one value per flag; the flow reads it as
  `${NAME}`. `maestro test --help` lists no option that reads a file of variables, so load
  the file in the shell, as above.
- **A shell variable whose name starts with `MAESTRO_`** is available in the flow under
  that same name with no flag (`export MAESTRO_LOGIN_PASSWORD=...`, then
  `${MAESTRO_LOGIN_PASSWORD}`), which keeps the value off the command line.
- **The run's artifacts record what was typed.** `commands.json` and the logs under
  `~/.maestro/tests/` hold the resolved value of every `inputText` (observed), and a
  screenshot can show it. Use an account made for testing, and keep that folder, and any
  bundle copied from it, out of the repo.

Past the variables, a login screen is driven like any other: ids, waits, an assertion on
the screen that follows.

## Coordinates: only inside verified bounds

A coordinate is allowed when both of these hold, and only then:

- **The semantic action failed first.** Either the element is in the hierarchy but
  selecting it cannot express the action (where along a slider's track to act), or the
  hierarchy shows nothing to select (a surface the app draws itself, such as a GL view).
- **The point comes from bounds read in this run**, from `"$MAESTRO" hierarchy` or
  `uiautomator dump`, on the screen as it stands. Bounds are screen positions: read them
  again after any scroll or navigation, and never carry a number over from another run,
  device, or screenshot of a different size.

Then verify the effect. `adb shell input` exits 0 wherever the point lands (observed,
off screen included), and a gesture that misses can activate whatever it hit: read the
changed value or state back, and confirm the rest of the screen is as you left it.

### A slider (`android.widget.SeekBar`)

Selecting the slider does not say where on its track to act, so compute the point from
the widget's own bounds. Use the `SeekBar` node, not its label: the label is a separate
node with its own bounds, and a gesture computed from it lands off the track.

```bash
B=$("$MAESTRO" hierarchy | jq -r 'first(.. | objects
  | select(.attributes?.class? == "android.widget.SeekBar") | .attributes.bounds)')
re='^\[([0-9]+),([0-9]+)\]\[([0-9]+),([0-9]+)\]$'       # "[189,711][1038,837]" -> 189 711 1038 837
if [[ $B =~ $re ]] && (( BASH_REMATCH[3] > BASH_REMATCH[1] && BASH_REMATCH[4] > BASH_REMATCH[2] )); then
  x0=${BASH_REMATCH[1]} y0=${BASH_REMATCH[2]} x1=${BASH_REMATCH[3]} y1=${BASH_REMATCH[4]}
  y=$(( (y0 + y1) / 2 ))                                 # the center line of the track
  x() { echo $(( x0 + (x1 - x0) * $1 / 100 )); }         # a percentage along the track
  "$ADB" shell input swipe "$(x 10)" "$y" "$(x 90)" "$y" 500   # drag from 10% to 90% in 500 ms
  "$ADB" shell input tap "$(x 40)" "$y"                        # or jump straight to 40%
else
  echo "no usable SeekBar bounds (read '$B'); no input sent" >&2; false
fi
```

The gestures sit inside the check on purpose: validate the bounds, then act. Anything
that is not four numbers in that form enclosing an area sends nothing; the block prints
the message and ends with a non-zero status. That covers no `SeekBar` on the screen (jq
prints nothing), a node with no `bounds` attribute (jq prints `null`), and `[0,0][0,0]`
(observed). Skip the check and the shell computes with empty values as 0, so the swipe
and the tap both land on `0 0`, the top-left corner of the screen (observed).

With more than one slider on screen, select the node by its `resource-id` or position
instead of taking the first. On the stock media-volume slider, the swipe to 90% set
volume 14 of 15, and the tap at 40% set 6 of 15 (observed through
`adb shell cmd media_session volume --get --stream 3`). The slider node itself exposed no
value in the hierarchy, so read the result from wherever the app shows it: a value label
in the hierarchy, or a screenshot.

### A surface the hierarchy cannot see into

Last resort, when the hierarchy shows nothing tappable where the screenshot shows a
control. Read the bounds of the node that holds the surface, pick the point inside them
from a screenshot of the same screen (`capture.md`; same pixel space), and tap it:

```bash
"$ADB" shell uiautomator dump /sdcard/window_dump.xml    # each node carries bounds="[x0,y0][x1,y1]"
"$ADB" exec-out cat /sdcard/window_dump.xml > /tmp/window_dump.xml
"$ADB" shell input tap <cx> <cy>
```

Inside a flow the same tap is `- tapOn: { point: "<cx>,<cy>" }` (absolute pixels, or
percentages of the screen such as `"50%,50%"`). It is brittle either way: the point is
only as good as the screenshot it was read from, so confirm the result with a new
screenshot every time.

## See also

- `prerequisites.md`: resolving and installing Maestro, and the JDK its launcher needs.
- `capture.md`: the logcat gate and the screenshot that decide whether the check passed.
- **mobile-accessibility**: what makes elements addressable (`testID` versus label).
- **android-emulator-mask-testing**: drives camera effects with these same flows.
