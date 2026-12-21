// Break-it controls for the flow smoke cases. Each row takes a new copy of the committed
// skills/playwright-harness tree (git archive of HEAD), makes ONE text edit in it (to the flow
// site, to a fixture page, to a case, or to the runner), runs the named shipped case or cases
// through the copy's own runner against real headless Chromium, and prints what the run said.
// The checkout it is started from is only read.
//
// A row marked `fail` is an edit the case is expected to report; a row marked `pass` is an edit the
// case is expected to shrug off. The tally at the end lists every row whose outcome was the other one.
//
// usage (from the root of a checkout):
//   node break-it-controls.mjs <install>/node_modules [group letters, e.g. PL] [row ids, comma separated]
// groups: P port probe, L login reuse, F form submit, R responsive sweep, M mobile emulation,
//         C link crawl, N network stub, H custom headers
import { execSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const install = resolve(process.argv[2]);
const groups = process.argv[3] && process.argv[3] !== 'all' ? process.argv[3] : 'PLFRMCNH';
const only = process.argv[4] ? process.argv[4].split(',') : null;
const S = 'skills/playwright-harness/smoke/';
const SITE = `${S}flow-site.mjs`;
const RUNNER = `${S}run.mjs`;
const page = (name) => `${S}fixtures/flows/${name}.html`;
const kase = (name) => `${S}flow-${name}.case.mjs`;
const CASES = {
  P: 'port-probe',
  L: 'login-reuse',
  F: 'form-submit',
  R: 'responsive-sweep',
  M: 'mobile-emulation',
  C: 'link-crawl',
  N: 'network-stub',
  H: 'custom-headers',
};

// [id, expected outcome, what the edit is, file, find, replace, (cases to run; default is the group's)]
const rows = [
  ['P0', 'pass', 'no edit (control)', null],
  ['P1', 'fail', 'case: the probe reports a refused connection as up', kase('port-probe'), "s.on('error', () => done(false));", "s.on('error', () => done(true));"],
  ['P2', 'fail', 'case: the probe reports an accepted connection as down', kase('port-probe'), "s.on('connect', () => done(true));", "s.on('connect', () => done(false));"],
  ['P3', 'fail', 'site: the port it calls down is one that listens (the anchor\'s own port)', SITE, 'downPort = holder.localPort;', 'downPort = anchored.port;'],
  ['P4', 'fail', 'page: the home page has another title', page('index'), '<title>Flow site</title>', '<title>Some other site</title>'],
  ['P5', 'fail', 'page: the header is another colour (only the screenshot can tell)', page('index'), 'background: rgb(30, 30, 46);', 'background: rgb(90, 30, 46);'],
  ['P6', 'pass', 'case: the probe gives up after 5 ms, not 300 ms', kase('port-probe'), 'setTimeout(() => done(false), 300);', 'setTimeout(() => done(false), 5);'],

  ['L0', 'pass', 'no edit (control)', null],
  ['L1', 'fail', 'site: the dashboard is served without a session', SITE, "if (!session || !sessions.has(session))\n        return { status: 302, headers: { location: '/login' } };\n", ''],
  ['L2', 'fail', 'case: the second context is made without the saved state', kase('login-reuse'), 'await newContext({ storageState: state });', 'await newContext();'],
  ['L3', 'fail', 'site: an accepted login is not counted', SITE, '      logins += 1;\n', ''],
  ['L4', 'fail', 'site: opening the dashboard counts as a login', SITE, "return page('dashboard', { email: ACCOUNT.email });", "{\n        logins += 1;\n        return page('dashboard', { email: ACCOUNT.email });\n      }"],
  ['L5', 'fail', 'site: the dashboard names another account', SITE, "return page('dashboard', { email: ACCOUNT.email });", "return page('dashboard', { email: 'someone-else@example.com' });"],
  ['L6', 'fail', 'site: the login sets no cookie (a 30 s wait)', SITE, ", 'set-cookie': `session=${session}; Path=/; HttpOnly`", ''],
  ['L7', 'fail', 'site: the session cookie lasts only for the request path /login, so the dashboard never receives it (a 30 s wait)', SITE, 'Path=/; HttpOnly', 'Path=/login; HttpOnly'],
  ['L8', 'pass', 'site: any password is accepted (the case signs in with the right one only)', SITE, "form.get('email') !== ACCOUNT.email || form.get('password') !== ACCOUNT.password", "form.get('email') !== ACCOUNT.email"],
  ['L9', 'fail', 'case: the wrong password is typed (a 30 s wait)', kase('login-reuse'), "fill(ACCOUNT.password);", "fill('not-the-password');"],
  ['L10', 'fail', 'page: the identity banner is another colour (only the screenshot can tell)', page('dashboard'), 'background: rgb(0, 110, 90);', 'background: rgb(90, 110, 90);'],
  ['L11', 'fail', 'site: every session is honoured, saved or not (any cookie named session opens the dashboard)', SITE, 'if (!session || !sessions.has(session))', 'if (!session)'],

  ['F0', 'pass', 'no edit (control)', null],
  ['F1', 'fail', 'page: the success text is shown as soon as the form is sent', page('contact'), "result.textContent = 'Sending';", "result.textContent = 'Thank you. Your message was received.';"],
  ['F2', 'fail', 'site: an answer is never held back', SITE, '      await held.get(path)?.until;\n', ''],
  ['F3', 'fail', 'page: the answer never changes the page (a 30 s wait)', page('contact'), 'result.textContent = `Thank you, ${name}. Your message was received.`;', "result.textContent = 'Done.';"],
  ['F4', 'fail', 'site: what it records is not what it was sent', SITE, 'contacts.push(contact);', "contacts.push({ ...contact, name: 'someone else' });"],
  ['F5', 'fail', 'page: the message field is sent under another name', page('contact'), '<textarea name="message">', '<textarea name="note">'],
  ['F6', 'fail', 'page: the result is not painted when done (only the screenshot can tell)', page('contact'), "result.dataset.state = 'done';", ''],
  ['F7', 'fail', 'case: the Message field is never filled', kase('form-submit'), "      await page.getByLabel('Message').fill(FILLED.message);\n", ''],
  ['F8', 'fail', 'page: the button is named "Go", which the recipe does not look for (a 30 s wait)', page('contact'), '<button type="submit">Send</button>', '<button type="submit">Go</button>'],
  ['F9', 'pass', 'page: the success text says "received" and never "thank you"', page('contact'), 'result.textContent = `Thank you, ${name}. Your message was received.`;', 'result.textContent = `Message received, ${name}.`;'],

  ['R0', 'pass', 'no edit (control)', null],
  ['R1', 'fail', 'page: the lower breakpoint is at 99 px, not 599 px', page('index'), '@media (max-width: 599px)', '@media (max-width: 99px)'],
  ['R2', 'fail', 'page: the upper breakpoint is at 767 px, not 1023 px (the tablet is 768 px wide)', page('index'), '@media (max-width: 1023px)', '@media (max-width: 767px)'],
  ['R3', 'pass', 'page: the upper breakpoint is at 768 px (the tablet is still under it)', page('index'), '@media (max-width: 1023px)', '@media (max-width: 768px)'],
  ['R4', 'fail', 'page: the upper breakpoint is at 1440 px (the desktop falls under it)', page('index'), '@media (max-width: 1023px)', '@media (max-width: 1440px)'],
  ['R5', 'fail', 'case: the screenshots are not full-page', kase('responsive-sweep'), 'await screenshot(page, v.name, { fullPage: true });', 'await screenshot(page, v.name);'],
  ['R6', 'fail', 'runner: screenshot drops its third argument', RUNNER, 'await target.screenshot({ ...options, path });', 'await target.screenshot({ path });'],
  ['R7', 'fail', 'page: the first two panels change places', page('index'), '<section id="one">One</section>\n      <section id="two">Two</section>', '<section id="two">Two</section>\n      <section id="one">One</section>'],
  ['R8', 'fail', 'page: the third panel is not shown under the lower breakpoint', page('index'), 'grid-template-columns: 1fr;\n        }', 'grid-template-columns: 1fr;\n        }\n        #three {\n          display: none;\n        }'],
  ['R9', 'fail', 'page: the second panel is another green', page('index'), 'background: rgb(40, 160, 60);', 'background: rgb(40, 160, 90);'],
  ['R10', 'fail', 'page: each panel is at least 500 px wide, so the page overflows sideways (the full-page screenshot comes out wider than the viewport)', page('index'), 'height: 400px;', 'height: 400px;\n        min-width: 500px;'],
  ['R11', 'pass', 'page: the panel text is 200 px tall and clipped at every width (a breakage the column read does not see)', page('index'), 'box-sizing: border-box;\n        color: white;\n      }\n      #one', 'box-sizing: border-box;\n        color: white;\n        font-size: 200px;\n        overflow: hidden;\n      }\n      #one'],
  ['R12', 'pass', 'page: no viewport meta tag (a resized desktop viewport does not read it)', page('index'), '    <meta name="viewport" content="width=device-width, initial-scale=1" />\n', ''],
  ['R13', 'fail', 'case: the mobile viewport is 700 px wide', kase('responsive-sweep'), "{ name: 'mobile', width: 375, height: 812 }", "{ name: 'mobile', width: 700, height: 812 }"],

  ['M0', 'pass', 'no edit (control)', null],
  ['M1', 'fail', 'case: the context takes the descriptor\'s viewport only', kase('mobile-emulation'), 'await newContext({ ...iPhone });', 'await newContext({ viewport: iPhone.viewport });'],
  ['M2', 'fail', 'case: the context has no touch', kase('mobile-emulation'), 'await newContext({ ...iPhone });', 'await newContext({ ...iPhone, hasTouch: false });'],
  ['M3', 'fail', 'case: the context has another user agent', kase('mobile-emulation'), 'await newContext({ ...iPhone });', "await newContext({ ...iPhone, userAgent: 'Mozilla/5.0 (X11; Linux x86_64)' });"],
  ['M4', 'fail', 'case: the context has a device scale factor of 2', kase('mobile-emulation'), 'await newContext({ ...iPhone });', 'await newContext({ ...iPhone, deviceScaleFactor: 2 });'],
  ['M5', 'fail', "case: the descriptor is devices['Pixel 5']", kase('mobile-emulation'), "devices['iPhone 13'];", "devices['Pixel 5'];"],
  ['M6', 'pass', "case: the descriptor is devices['iPhone 13 Pro Max'] (the checks are against the descriptor read, plus a ratio of 3 and the word iPhone)", kase('mobile-emulation'), "devices['iPhone 13'];", "devices['iPhone 13 Pro Max'];"],
  ['M7', 'fail', 'page: the button listens for click, not touchstart', page('index'), "addEventListener('touchstart', (event) => {", "addEventListener('click', (event) => {"],
  ['M8', 'fail', 'page: no viewport meta tag (a phone context lays the page out 980 px wide)', page('index'), '    <meta name="viewport" content="width=device-width, initial-scale=1" />\n', ''],
  ['M9', 'fail', 'page: the lower breakpoint is at 99 px, so the phone shows two columns', page('index'), '@media (max-width: 599px)', '@media (max-width: 99px)'],
  ['M10', 'fail', 'runner: screenshot drops its third argument', RUNNER, 'await target.screenshot({ ...options, path });', 'await target.screenshot({ path });'],
  ['M11', 'fail', 'case: the control context is a phone too', kase('mobile-emulation'), "      await page.goto(`${site.url}/`, { waitUntil: 'load' });\n      const plain = await read(page);", "      await page.goto(`${site.url}/`, { waitUntil: 'load' });\n      const plain = await read(phone);"],
  ['M12', 'pass', 'case: the context is not marked mobile (isMobile: false; ratio, touch, and user agent stay)', kase('mobile-emulation'), 'await newContext({ ...iPhone });', 'await newContext({ ...iPhone, isMobile: false });'],

  ['C0', 'pass', 'no edit (control)', null],
  ['C1', 'fail', 'site: /get-only accepts HEAD', SITE, "if (path === '/get-only' && method === 'HEAD')\n      return { status: 405, headers: { allow: 'GET' } };\n", ''],
  ['C2', 'fail', 'site: /moved answers 200 itself', SITE, "if (path === '/moved') return { status: 302, headers: { location: '/ok' } };", "if (path === '/moved') return { html: '<!doctype html><p>ok</p>' };"],
  ['C3', 'fail', 'site: /moved redirects to a page that is not there', SITE, "if (path === '/moved') return { status: 302, headers: { location: '/ok' } };", "if (path === '/moved') return { status: 302, headers: { location: '/gone' } };"],
  ['C4', 'fail', 'page: the root-relative link is written as an absolute one', page('links'), '<a href="/missing-root-relative">', '<a href="{{origin}}/missing-root-relative">'],
  ['C5', 'fail', 'page: the protocol-relative link is written as an absolute one', page('links'), '<a href="//127.0.0.1:{{port}}/missing-protocol-relative">', '<a href="http://127.0.0.1:{{port}}/missing-protocol-relative">'],
  ['C6', 'fail', 'site: /ok is not there', SITE, "if (path === '/ok' || path === '/get-only')", "if (path === '/get-only')"],
  ['C7', 'fail', 'site: /get-only is not there for GET either', SITE, "if (path === '/ok' || path === '/get-only')", "if (path === '/ok')"],
  ['C8', 'fail', 'page: the refused link points at the site itself', page('links'), '<a href="http://127.0.0.1:{{downPort}}/">', '<a href="http://127.0.0.1:{{port}}/">'],
  ['C9', 'fail', 'case: the selector takes every link', kase('link-crawl'), `page.locator('a[href^="http"]')`, `page.locator('a[href]')`],
  ['C10', 'fail', 'case: the recipe\'s catch is left out, so a refused connection throws', kase('link-crawl'), 'await page.request.head(url).catch(() => null);', 'await page.request.head(url);'],
  ['C11', 'fail', 'site: /missing is there', SITE, "if (path === '/moved')", "if (path === '/missing') return { html: '<!doctype html><p>ok</p>' };\n    if (path === '/moved')"],
  ['C12', 'fail', 'case: the crawl asks with GET, which /get-only answers', kase('link-crawl'), 'await page.request.head(url).catch(() => null);', 'await page.request.get(url).catch(() => null);'],
  ['C13', 'fail', 'case: the crawl does not follow redirects', kase('link-crawl'), 'await page.request.head(url).catch(() => null);', 'await page.request.head(url, { maxRedirects: 0 }).catch(() => null);'],
  ['C14', 'fail', 'page: the list is another colour (only the screenshot can tell)', page('links'), 'background: rgb(250, 240, 200);', 'background: rgb(250, 200, 200);'],
  ['C15', 'fail', 'site: /moved redirects with 301 in place of 302 (the case pins 302 for the unfollowed read)', SITE, "if (path === '/moved') return { status: 302, headers: { location: '/ok' } };", "if (path === '/moved') return { status: 301, headers: { location: '/ok' } };"],

  ['N0', 'pass', 'no edit (control)', null],
  ['N1', 'fail', 'page: the list stays shown when it is empty', page('items'), 'list.hidden = items.length === 0;', 'list.hidden = false;'],
  ['N2', 'fail', 'case: the route pattern matches another path (a 30 s wait)', kase('network-stub'), "await page.route('**/api/items', (route) =>", "await page.route('**/api/other', (route) =>"],
  ['N3', 'fail', 'case: the route is fulfilled with one item (a 30 s wait)', kase('network-stub'), "body: '[]' }),", "body: '[\"Delta\"]' }),"],
  ['N4', 'fail', 'case: the route lets the request through (a 30 s wait)', kase('network-stub'), "route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }),", 'route.continue(),'],
  ['N5', 'fail', 'site: the API answers [] itself (a 30 s wait)', SITE, "if (path === '/api/items') return { json: ITEMS };", "if (path === '/api/items') return { json: [] };"],
  ['N6', 'fail', 'page: the empty state reads otherwise (a 30 s wait)', page('items'), '<p id="empty" hidden>No items yet</p>', '<p id="empty" hidden>Nothing here</p>'],
  ['N7', 'fail', 'page: the empty state is shown whatever the API answers', page('items'), "document.getElementById('empty').hidden = items.length > 0;", "document.getElementById('empty').hidden = false;"],
  ['N8', 'fail', 'page: the empty state is another colour (only the screenshot can tell)', page('items'), 'background: rgb(150, 90, 0);', 'background: rgb(150, 90, 90);'],
  ['N9', 'fail', 'page: the page asks the API twice', page('items'), "      fetch('/api/items')\n", "      fetch('/api/items');\n      fetch('/api/items')\n"],
  ['N10', 'fail', 'page: the list is never filled', page('items'), "for (const item of items) list.append(Object.assign(document.createElement('li'), { textContent: item }));", ''],

  ['H0', 'pass', 'no edit (control)', null],
  ['H1', 'fail', 'case: X-Automated-By is not set on the context', kase('custom-headers'), "          'X-Automated-By': 'playwright',\n", ''],
  ['H2', 'fail', 'case: Authorization is not set on the context', kase('custom-headers'), '          Authorization: AUTH,\n', ''],
  ['H3', 'fail', 'site: the echo keeps the header names as they were sent', SITE, 'return { json: { headers: request.headers, wire } };', 'return {\n        json: {\n          headers: Object.fromEntries(wire.map((name, index) => [name, request.rawHeaders[index * 2 + 1]])),\n          wire,\n        },\n      };'],
  ['H4', 'fail', 'page: the page shows the header names only', page('headers'), '.map(([name, value]) => `${name}: ${value}`)', '.map(([name]) => name)'],
  ['H5', 'fail', 'page: the echo is another colour (only the screenshot can tell)', page('headers'), 'background: rgb(60, 40, 120);', 'background: rgb(60, 90, 120);'],
  ['H6', 'pass', 'case: the header is set in lowercase to begin with (the case reads lowercase keys; it does not gate on the names on the wire)', kase('custom-headers'), "'X-Automated-By': 'playwright',", "'x-automated-by': 'playwright',"],
  ['H7', 'fail', 'case: the control context has the headers too', kase('custom-headers'), "page.waitForResponse('**/api/echo'),\n        page.goto(`${site.url}/headers`, { waitUntil: 'load' }),", "tagged.waitForResponse('**/api/echo'),\n        tagged.goto(`${site.url}/headers`, { waitUntil: 'load' }),"],
  ['H8', 'fail', 'case: the header has another value', kase('custom-headers'), "'X-Automated-By': 'playwright',", "'X-Automated-By': 'someone',"],
];

const head = execSync('git rev-parse HEAD', { encoding: 'utf8' }).trim();
console.log(`head: ${head}; node ${process.version}; groups ${groups}${only ? `; rows ${only}` : ''}`);
const tally = { fail: 0, pass: 0, other: [] };
let ran = 0;
for (const [id, expected, what, file, find, put, cases] of rows) {
  if (!groups.includes(id[0]) || (only && !only.includes(id))) continue;
  const copy = mkdtempSync(join(tmpdir(), `break-it-${id}-`));
  execSync(`git archive ${head} skills/playwright-harness | tar -x -C ${copy}`);
  console.log(`\n== ${id} (expected to ${expected}): ${what} ==`);
  if (file) {
    const before = readFileSync(join(copy, file), 'utf8');
    const parts = before.split(find);
    if (parts.length !== 2) throw new Error(`${id}: the text to edit occurs ${parts.length - 1} times in ${file}`);
    writeFileSync(join(copy, file), parts.join(put));
    console.log(`   ${file}`);
    for (const line of find.trim().split('\n')) console.log(`   - ${line.trim()}`);
    for (const line of (put.trim() || '(removed)').split('\n')) console.log(`   + ${line.trim()}`);
  }
  const names = (cases ?? [CASES[id[0]]]).map(kase);
  const started = Date.now();
  const run = spawnSync('node', [RUNNER, install, ...names], { cwd: copy, encoding: 'utf8', env: { ...process.env, TMPDIR: copy } });
  const lines = `${run.stdout}${run.stderr}`.split('\n').map((line) => line.replaceAll(copy, '<copy>').replaceAll(install, '<install>/node_modules').replace(/127\.0\.0\.1:\d+/g, '127.0.0.1:<port>'));
  const at = lines.findIndex((line) => /^(ok {2}|FAIL) /.test(line));
  // A failing run prints its faults first, directly under the FAIL line; the notes of the checks
  // that had already passed follow them and are left out here.
  const shown = run.status === 0 ? [lines[at]] : lines.slice(at, at + 3).filter((line, n) => n === 0 || /threw|expected|Timeout|error|waiting/i.test(line));
  for (const line of shown) console.log(`   ${String(line).replace(/\(\d+ ms\)/, '').trimEnd()}`);
  console.log(`   ${lines.findLast((line) => /^\d+ cases?:/.test(line)) ?? '(no closing line)'} [exit ${run.status}] ${Date.now() - started > 20000 ? '(over 20 s)' : ''}`.trimEnd());
  const outcome = run.status === 0 ? 'pass' : 'fail';
  tally[outcome] += 1;
  if (outcome !== expected) tally.other.push(`${id} (${what}): expected to ${expected}, it ${outcome === 'pass' ? 'passed' : 'failed'}`);
  ran += 1;
  rmSync(copy, { recursive: true, force: true });
}
console.log(`\n${ran} rows: ${tally.fail} reported FAIL with exit 1, ${tally.pass} passed with exit 0`);
console.log(tally.other.length === 0 ? 'every row ended as expected' : `rows that did not end as expected:\n  ${tally.other.join('\n  ')}`);
