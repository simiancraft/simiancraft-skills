# Smoke suite

The recipes in this suite are prose, so nothing stops one going stale while it still reads fine.
The smoke suite runs them: every installed case, in fresh scratch space, against real headless
Chromium, each one gated the way the skill says to gate (collected page errors plus a screenshot
that is actually read). A stale recipe fails by name instead of silently.

It follows the run pattern in `SKILL.md`; read that first. This file adds the one command, the
case contract, and what the run does and does not gate.

## The one command

```bash
node skills/playwright-harness/smoke/run.mjs /path/to/an-install/node_modules
```

The argument is the `node_modules` of an install that has `playwright` (and whose Chromium is
installed: `npx playwright install chromium`). No install handy? Make one, as the run pattern
says: `mkdir -p /tmp/pw-install && cd /tmp/pw-install && npm i playwright`, then pass
`/tmp/pw-install/node_modules`. `python3` must be on the path; it serves the fixtures.
A specialization's cases can need more packages in that install; a case that does fails by
naming the `npm i` that supplies them.

Each run:

1. Makes a fresh scratch directory (`<tmp>/pw-smoke-XXXXXX`) and prints it. Nothing is reused
   from an earlier run. The directory is left in place afterwards, because its screenshots are
   the half of the evidence only eyes can read; remove it when you have read them.
2. Links the named `node_modules` into the scratch directory and runs the documented check from
   there: `node -e "import('playwright').then(() => console.log('resolves'))"`. The run goes on
   only if that prints `resolves` through the link. Otherwise it stops within 30 seconds, exits 1,
   and says which way the link is wrong:

   | State | Meaning |
   |---|---|
   | `absent` | no `node_modules` was named, so nothing was linked |
   | `dangling` | the link's target does not exist |
   | `misdirected` | the target exists and holds no `playwright` package |

3. Discovers the cases: every `<skill>/smoke/*.case.mjs` in the skills installed beside this
   one, in skill order and then name order. A skill that is not installed contributes none.
4. Runs each case in its own headless Chromium launch, with its own scratch subdirectory, and
   prints `ok` or `FAIL` per case with the reasons, the case's notes, and its screenshot paths.
5. Exits 0 only when every case passed. One failing case, or no cases found, exits 1.

Paths after the first argument select cases in place of discovery: a case file, or a directory
whose `*.case.mjs` files are run.

## What every case is gated on

- **Errors.** Every `pageerror` and every `console` message of type `error`, from every page of
  every context the case opens, is collected. A case passes only if each collected error matches
  one it declared in `expectErrors`, and each declared error was collected. Declaring one failure
  therefore never hides a different one, and a declared failure that stops happening fails too.
- **A screenshot read.** A case must take at least one screenshot through the run and gets back
  its decoded pixels, so it asserts on what the browser painted, not on what the DOM claims. A
  case that reads no screenshot fails.
- **What the case throws.** Any throw from `run`, including a 120 second timeout, fails the case.

The pixel read is the machine half. Still Read the printed screenshots (vision) when a run is
offered as proof; a pixel at one coordinate does not show that the whole element looks right.

## Writing a case

A case is an ES module at `<your-skill>/smoke/<name>.case.mjs` with a default export. It imports
nothing from Playwright; the run hands it everything, already resolved through the scratch link.

```js
import { fileURLToPath } from 'node:url';

const FIXTURE = fileURLToPath(new URL('./fixtures/loose', import.meta.url));

export default {
  // All four are optional.
  launch: { args: ['--use-gl=angle'] }, // chromium.launch options; headless is always on
  context: { viewport: { width: 800, height: 600 } }, // options for the first context
  expectErrors: [], // substrings or patterns the case must cause; this page causes none
  timeoutMs: 120_000, // the default

  async run({ page, serve, screenshot, note }) {
    const url = await serve(FIXTURE); // python3 -m http.server on a free loopback port
    await page.goto(`${url}/`, { waitUntil: 'load' });
    const shot = await screenshot(page.locator('#root'), 'root');
    shot.expectPixel(230, 110, [0, 90, 200]); // throws unless each channel is within 8
    note('anything worth showing in the run output');
  },
};
```

What `run` receives:

| Name | What it is |
|---|---|
| `page`, `context` | a page in the first context, made with the case's `context` options |
| `newContext(options)` | another context, watched by the same error gate; use it in place of `browser.newContext` |
| `playwright` | the module itself (`devices`, `chromium`, and so on) |
| `serve(dir)` | serves a directory and resolves to its base URL (`http://127.0.0.1:<port>`); stopped when the case ends |
| `screenshot(target, name, options)` | screenshots a locator or page into the case's scratch directory; `options` go to Playwright's `screenshot` (`{ fullPage: true }`); resolves to `{ path, width, height, pixel(x, y), expectPixel(x, y, [r, g, b], tolerance) }` |
| `scratch` | the case's own scratch directory, for anything else it writes |
| `errors` | the errors collected so far, as the gate will judge them |
| `note(text)` | a line printed under the case's result |

Collected errors read `pageerror: <message>` and `console: <text>`. A failed resource load names
the resource only in the console message's location, so the run appends it:
`console: Failed to load resource: the server responded with a status of 404 (File not found) (http://127.0.0.1:41873/_app/app.js)`.

A `data:` page needs no server: `await page.goto('data:text/html,...')`.

## The cases this skill ships

| Case | What it runs |
|---|---|
| `data-page` | a `data:` page; case-specific launch and context options reach Chromium; a declared page error and a declared console error are both observed |
| `static-loose` | a loose fixture directory served by `python3 -m http.server`; an element screenshot is read back |
| `static-sub-path` | one build served at the root (every asset 200, page styled and hydrated) and under a sub-path (the `/_app/...` and `/static/...` requests 404, page unstyled and unhydrated); the collected errors must be exactly the 404s for those two URLs |
| `flow-port-probe` | the port probe over one port that is up and one that is down; it reports the up port alone, and the page is driven on the port it reports |
| `flow-login-reuse` | one sign-in through the form, the storage state saved, and a second context made from it that opens the dashboard as the same account with the site's login count still 1; a context without the state is sent to the login form |
| `flow-form-submit` | the contact form filled and submitted; the site holds its answer, so the success signal is read absent while the request is in flight and the wait ends on the signal; the site received the values as filled |
| `flow-responsive-sweep` | full-page screenshots at the desktop, tablet, and mobile viewports; the page has breakpoints at 1024 px and 600 px, and the three screenshots must show three, two, and one column, read from their pixels |
| `flow-mobile-emulation` | a context seeded from `devices['iPhone 13']`: the page reports the descriptor's device pixel ratio, touch, and user agent, the server receives that user agent, a tap arrives as a touch, and the screenshot is three device pixels to the CSS pixel; the default context reports none of these |
| `flow-link-crawl` | the broken-link crawl over a page of links: the dead absolute links (a 404, a refused connection) are flagged and the live one spared; a link that rejects `HEAD` is flagged though `GET` finds it live; a redirect is followed and passes, while the same 3xx unfollowed fails `ok()`; the two dead relative links are never requested |
| `flow-network-stub` | the items page lists what the site's API answers; with `page.route` fulfilling `[]` it renders the empty state, and the site sees no request for the API |
| `flow-custom-headers` | a context with `extraHTTPHeaders`: the headers ride the document request and a `fetch`, and are read back under lowercase keys through `route.request().headers()` and on the server; the default context sends neither |

The `flow-*` cases run the recipes of `references/flows.md` against the flow site,
`smoke/flow-site.mjs`: a small web site inside the case's own process, on a loopback port the
operating system picks, whose pages are in `smoke/fixtures/flows/`. `python3 -m http.server` only
serves files; the flow site also decides its answers (a login that issues a session, a path that
rejects `HEAD`, a redirect, an answer held back until the case releases it, an echo of the request
headers), logs every request it receives, and holds one port down. A case reaches it with
`withFlowSite((site) => ...)`, which stops it when the case ends.

Five more run `references/interactions.md`, one per section, on the pages in
`smoke/fixtures/interactions/`. They use raw `playwright` only and assert by hand, as that
reference does. `smoke/interactions.mjs` holds the two checks they share; each check prints what
it read, so the run output carries the values and not only `ok`.

| Case | What it runs |
|---|---|
| `interactions-locators` | `getByRole`, `getByLabel`, `getByTestId`, `getByText`, a CSS and an XPath `locator`, a chained locator, and a locator made before its element exists; each must resolve exactly one element with the intended id; the page also holds eight decoys, spread over seven of the eight targets (the late target has none of its own), and the screenshot shows the eight clicked targets painted and the eight decoys not |
| `interactions-actions` | `fill`, `pressSequentially`, `selectOption` by value and by label, `check` and `uncheck`, `setInputFiles`, `press`, `keyboard.press`, `dblclick`, and `hover`; for `fill`, `pressSequentially`, `selectOption`, `check`, and `uncheck` the control's live value is read back, and so is the page's own readout of the events it received (no keystrokes for `fill`, one per character for `pressSequentially`); `setInputFiles`, `dblclick`, and `hover` are confirmed by that readout alone (the uploaded file's name, size, and text; a `dblclick` event; a `mouseenter` event); `press('Enter')` by the readout and the field the page then empties; `keyboard.press('Control+A')` by the field a `Backspace` after it leaves empty |
| `interactions-waits` | `waitFor` for `visible`, `attached`, and `hidden`, `waitForResponse`, `waitForFunction`, and `waitForURL`, each started before a click whose button acts 300 ms later, with the state read before the click and again once the wait and the click have both settled; then `waitForLoadState('networkidle')`, which has no click of its own: it is called once `waitForURL` has resolved, on a page that makes three requests one after another, the first at its load event, records that it had fetched none by then, and must show all three when the wait resolves; the time printed for each of the six click-triggered waits covers the click and the wait together, not the wait alone |
| `interactions-assertions` | `count`, `isVisible`, `textContent`, `innerText`, `getAttribute`, `isChecked`, `isEnabled`, and `inputValue`, every read made before and after the page changes; `count`, `isVisible`, `getAttribute`, `isChecked`, and `isEnabled` are each read where they answer one way and where they answer the other (a match and no match, shown and hidden or absent, an attribute set and one not set, checked and unchecked, enabled and disabled); `textContent` and `innerText` are both read on `#total` alone, where a hidden span makes them differ; `inputValue` is read on three controls that all hold a value (an input, a textarea, and a select) and follows `fill` and `selectOption`, while `getAttribute('value')`, read on `#title` only, stays as written; the gate-and-throw line passes on a visible element and throws on an absent one |
| `interactions-patterns` | the three robust patterns as written: `clickWithRetry` fails its first attempt on a covered button and lands its second, and throws when every try fails; the consent dismissal clicks a banner away on a first visit and does nothing on a visit with no banner; the table extraction returns the fixture's exact rows |

Two more run the "WebGL / GPU caveat" section of `SKILL.md`, one per launch. `smoke/webgl.mjs`
holds what they share: one small known draw (a green rectangle on a blue field, on a magenta page,
so a canvas that was never drawn shows as neither colour), the ANGLE launch arguments and the
renderer read as that section writes them, and its discriminator. Each case prints its launch, the
pixels it read, the raw renderer string, and how the discriminator classified it.

| Case | What it runs |
|---|---|
| `webgl-default` | the default launch: the draw compiles, links, and leaves no `gl.getError()`; both colours are read back by the page's `readPixels` and from a screenshot of the canvas; the renderer string holds `SwiftShader` or `llvmpipe`, so the discriminator says `software`, whether or not the string opens `ANGLE (` |
| `webgl-angle` | the documented relaunch (`--use-gl=angle --use-angle=gl --ignore-gpu-blocklist`): the same draw, read back the same two ways; the renderer string holds neither marker, so the discriminator says `hardware` |

`webgl-angle` needs a host with a GPU that launch can reach. What happens anywhere else depends on
how far the launch gets. If the case reaches the discriminator and the renderer string holds
`SwiftShader` or `llvmpipe`, the case fails quoting the string it got and the run exits 1; that is
the hardware check refusing a software path, not a fault in the suite. The case can also fail
before it reads a renderer string at all: on one Linux host started with only its Xwayland display
(`WAYLAND_DISPLAY` unset), the navigation never finished and the case failed on Playwright's
30 second timeout, quoting no renderer; the run still exits 1, and the cause was not investigated.
The discriminator reads only the two documented markers: `hardware` means the string names a
renderer and holds neither, so a software renderer under some other name would not be caught, and
a host that falls back to one would pass this case. The draw is one both paths render; a canvas
that is empty on the software path and drawn under ANGLE is not exercised here.

`smoke/broken/` holds cases that must fail, one per way the gate can bite: an undeclared page
error, an undeclared console error, a screenshot whose pixels are wrong, a declared error that
never happens, and one 404 more than `static-sub-path` declares. One more fails on a check of its
own: `webgl-software-as-hardware` draws cleanly on the default launch and asks the hardware check
to accept its renderer, which it refuses. They are not discovered. Run them by path to see the
gate fail a run:

```bash
node skills/playwright-harness/smoke/run.mjs /path/to/an-install/node_modules skills/playwright-harness/smoke/broken
```

Every one of them must report `FAIL` for its own reason, and the run must exit 1.

## Not gated here

Documented in this suite, but not provable by a local headless run on one machine. The smoke
suite notes them and does not gate on them:

- **Real frame rate and device performance.** Headless timing is not device timing; a case that
  passes says nothing about how fast a page runs on a phone or a laptop GPU.
- **Firefox and WebKit.** Every case launches Chromium. Capability differences in the other
  engines are not exercised, and the fake-capture flags the camera specialization depends on
  (`--use-fake-device-for-media-stream`, `--use-file-for-fake-video-capture`) exist only in
  Chromium.
- **The GitHub embed workflow.** Publishing captured media commits to a real repository branch,
  so it is checked by hand at the time of publication, not by this run.
