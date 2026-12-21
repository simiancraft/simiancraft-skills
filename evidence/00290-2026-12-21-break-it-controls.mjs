// Break-it controls for the interactions smoke cases. Each row takes a new copy of the committed
// skills/playwright-harness tree (git archive of HEAD), makes ONE text edit in it (to a fixture
// page or to a case), runs one shipped case through the copy's own runner against real headless
// Chromium, and prints what the run said. The checkout it is started from is only read.
//
// A row marked `fail` is an edit the case is expected to report; a row marked `pass` is an edit the
// case is expected to shrug off. The tally at the end lists every row whose outcome was the other one.
//
// usage (from the root of a checkout):
//   node break-it-controls.mjs <install>/node_modules [group letters, e.g. LA] [row ids, comma separated]
// groups: L locators, A actions, W waits, S assertions, P patterns
import { execSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const install = resolve(process.argv[2]);
const groups = process.argv[3] && process.argv[3] !== 'all' ? process.argv[3] : 'LAWSP';
const only = process.argv[4] ? process.argv[4].split(',') : null;
const S = 'skills/playwright-harness/smoke/';
const F = `${S}fixtures/interactions/`;
const [LP, AP, WP, SP, PP] = ['locators', 'actions', 'waits', 'assertions', 'patterns'].map((n) => `${F}${n}.html`);
const [LC, AC, WC, SC, PC] = ['locators', 'actions', 'waits', 'assertions', 'patterns'].map((n) => `${S}interactions-${n}.case.mjs`);
const RESOLVED = 'wait: () => Promise.resolve(),';

// [id, expected outcome, what the edit is, file, find, replace]
const rows = [
  ['L0', 'pass', 'no edit (control)', null],
  ['L1', 'fail', 'page: a second button is also named "Sign in"', LP, '<button id="sign-up" class="target" type="button">Sign up</button>', '<button id="sign-up" class="target" type="button">Sign in</button>'],
  ['L2', 'fail', 'page: the Phone field is also labelled "Email"', LP, '<label for="phone">Phone</label>', '<label for="phone">Email</label>'],
  ['L3', 'fail', 'page: #send loses its data-testid', LP, ' data-testid="submit"', ''],
  ['L4', 'fail', 'page: the greeting no longer says "Welcome back"', LP, '>Welcome back</p>', '>Welcome</p>'],
  ['L5', 'fail', 'page: #panel holds a second .badge', LP, '<span id="badge" class="target badge">New</span></div>', '<span id="badge" class="target badge">New</span><span class="badge">x</span></div>'],
  ['L6', 'fail', 'page: the row named Grace is renamed, so the XPath finds nothing', LP, '<td>Grace</td>', '<td>Hopper</td>'],
  ['L7', 'fail', 'page: the late target is never added', LP, "document.getElementById('late-row').append(late);", ''],
  ['L8', 'fail', 'page: the late target is there from the start', LP, '<button id="add-late" type="button">Add one more</button>', '<button id="add-late" type="button">Add one more</button><button id="late" class="target" type="button">Late target</button>'],
  ['L9', 'fail', 'case: getByRole is aimed at the decoy button', LC, "page.getByRole('button', { name: 'Sign in' }),", "page.getByRole('button', { name: 'Sign up' }),"],
  ['L10', 'fail', 'case: getByText in place of getByRole, which also reaches the link of the same name', LC, "page.getByRole('button', { name: 'Sign in' }),", "page.getByText('Sign in'),"],
  ['L11', 'fail', 'case: getByLabel is aimed at the decoy field', LC, "page.getByLabel('Email'), 'email'", "page.getByLabel('Phone'), 'email'"],
  ['L12', 'fail', 'case: getByTestId is aimed at the decoy test id', LC, "page.getByTestId('submit'), 'send'", "page.getByTestId('cancel'), 'send'"],
  ['L13', 'fail', 'case: getByText is aimed at the decoy copy', LC, "page.getByText('Welcome back'), 'greeting'", "page.getByText('See you soon'), 'greeting'"],
  ['L14', 'fail', 'case: the CSS locator drops its #panel scope', LC, "page.locator('css=#panel .badge'), 'badge'", "page.locator('css=.badge'), 'badge'"],
  ['L15', 'fail', 'case: the chained locator drops its row', LC, "page.getByRole('row', { name: 'Ada' }).getByRole('button', { name: 'Edit' }),", "page.getByRole('button', { name: 'Edit' }),"],
  ['L16', 'fail', 'case: the resolved targets are never clicked (only the screenshot can tell)', LC, '      await locator.click();\n', ''],
  ['L17', 'fail', 'page: every click also paints the decoy #cancel (only the screenshot can tell)', LP, "event.target.closest('.target')?.classList.add('done');", "event.target.closest('.target')?.classList.add('done'); document.getElementById('cancel').classList.add('done');"],

  ['A0', 'pass', 'no edit (control)', null],
  ['A1', 'fail', 'case: pressSequentially in place of fill on #name', AC, "await control('name').fill('Ada Lovelace');", "await control('name').pressSequentially('Ada Lovelace');"],
  ['A2', 'fail', 'case: fill in place of pressSequentially on #code', AC, "await control('code').pressSequentially('AB-12', { delay: 50 });", "await control('code').fill('AB-12');"],
  ['A3', 'fail', "case: selectOption('lg') in place of selectOption('md')", AC, "await control('size').selectOption('md');", "await control('size').selectOption('lg');"],
  ['A4', 'fail', 'case: selectOption by the label Small in place of Large', AC, "await control('size').selectOption({ label: 'Large' });", "await control('size').selectOption({ label: 'Small' });"],
  ['A5', 'fail', 'case: check() on #news is left out', AC, "    await control('news').check();\n", ''],
  ['A6', 'fail', 'case: uncheck() on #news is left out', AC, "    await control('news').uncheck();\n", ''],
  ['A7', 'fail', 'case: check() is aimed at the other radio', AC, "await control('plan-team').check();", "await control('plan-free').check();"],
  ['A8', 'fail', 'case: the uploaded file holds other text of the same length', AC, 'writeFileSync(file, UPLOAD.text);', "writeFileSync(file, 'other text!');"],
  ['A9', 'fail', 'case: setInputFiles is left out (the page never reports a file; a 30 s wait)', AC, "    await control('upload').setInputFiles(file);\n", ''],
  ['A10', 'fail', "case: press('Tab') in place of press('Enter')", AC, "await control('tag').press('Enter');", "await control('tag').press('Tab');"],
  ['A11', 'fail', "case: keyboard.press('Control+A') is left out, so Backspace removes one character", AC, "    await page.keyboard.press('Control+A');\n", ''],
  ['A12', 'fail', 'case: click() in place of dblclick()', AC, "await control('twice').dblclick();", "await control('twice').click();"],
  ['A13', 'fail', 'case: hover() is left out', AC, "    await control('hint').hover();\n", ''],
  ['A14', 'fail', 'page: one readout is painted before any action (only the screenshot can tell)', AP, '<output id="tag-seen" class="target"></output>', '<output id="tag-seen" class="target done"></output>'],
  ['A15', 'fail', 'page: #news ignores its change event, so the control changes and the readout does not', AP, "at('news').addEventListener('change', () =>", "at('news').addEventListener('never', () =>"],

  ['W0', 'pass', 'no edit (control)', null],
  ['W1', 'fail', "case: waitFor({ state: 'visible' }) is replaced by a promise that is already resolved", WC, "wait: () => at('panel').waitFor({ state: 'visible' }),", RESOLVED],
  ['W2', 'fail', "case: waitFor({ state: 'attached' }) is replaced by a resolved promise", WC, "wait: () => at('note').waitFor({ state: 'attached' }),", RESOLVED],
  ['W3', 'fail', "case: waitFor({ state: 'hidden' }) is replaced by a resolved promise", WC, "wait: () => at('spinner').waitFor({ state: 'hidden' }),", RESOLVED],
  ['W4', 'fail', "case: #panel is waited for as 'attached', which it already is", WC, "wait: () => at('panel').waitFor({ state: 'visible' }),", "wait: () => at('panel').waitFor({ state: 'attached' }),"],
  ['W5', 'fail', "case: #note is waited for as 'hidden', which an absent element already is", WC, "wait: () => at('note').waitFor({ state: 'attached' }),", "wait: () => at('note').waitFor({ state: 'hidden' }),"],
  ['W6', 'fail', "case: #spinner is waited for as 'visible', which it already is", WC, "wait: () => at('spinner').waitFor({ state: 'hidden' }),", "wait: () => at('spinner').waitFor({ state: 'visible' }),"],
  ['W7', 'fail', 'page: /api/me.json answers with another name', `${F}api/me.json`, '"Ada Lovelace"', '"Grace Hopper"'],
  ['W8', 'fail', 'page: the profile request goes to a file that is not there (404, so r.ok() is false; a 30 s wait)', WP, "fetch('api/me.json')", "fetch('api/you.json')"],
  ['W9', 'fail', 'case: waitForFunction is replaced by a resolved promise', WC, 'wait: () => page.waitForFunction(() => window.__ready === true),', RESOLVED],
  ['W10', 'fail', 'case: waitForURL is replaced by a resolved promise', WC, "wait: () => page.waitForURL('**/arrived.html'),", RESOLVED],
  ['W11', 'fail', "case: waitForLoadState('load') in place of 'networkidle'", WC, "await page.waitForLoadState('networkidle');", "await page.waitForLoadState('load');"],
  ['W12', 'fail', 'page: the spinner is never hidden (a 30 s wait)', WP, "at('spinner').hidden = true;", ''],
  ['W13', 'pass', 'page: every change comes 3000 ms after its click, not 300 ms', WP, 'setTimeout(change, 300)', 'setTimeout(change, 3000)'],
  ['W14', 'pass', 'page: every change comes 0 ms after its click', WP, 'setTimeout(change, 300)', 'setTimeout(change, 0)'],

  ['S0', 'pass', 'no edit (control)', null],
  ['S1', 'fail', 'page: #fruits starts with a fourth item (count)', SP, '<li>Cherry</li>', '<li>Cherry</li><li>Fig</li>'],
  ['S2', 'fail', 'page: one item carries the class the no-match count looks for (count)', SP, '<li>Apple</li>', '<li class="missing">Apple</li>'],
  ['S3', 'fail', 'page: #concealed is not hidden at the start (isVisible)', SP, '<p id="concealed" class="target done" hidden>', '<p id="concealed" class="target done">'],
  ['S4', 'fail', 'page: #shown is hidden at the start (isVisible)', SP, '<p id="shown" class="target">', '<p id="shown" class="target" hidden>'],
  ['S5', 'fail', 'page: the hidden part of #total reads otherwise (textContent)', SP, '<span hidden> (draft)</span>', '<span hidden> (final)</span>'],
  ['S6', 'fail', 'case: textContent in place of innerText on #total', SC, "() => at('total').innerText(),", "() => at('total').textContent(),"],
  ['S7', 'fail', 'page: #guide points elsewhere (getAttribute)', SP, 'href="docs/guide.html"', 'href="docs/other.html"'],
  ['S8', 'fail', 'page: #guide has a target attribute (getAttribute on an attribute that is not set)', SP, 'href="docs/guide.html"', 'href="docs/guide.html" target="_blank"'],
  ['S9', 'fail', 'page: #terms starts checked (isChecked)', SP, '<input id="terms" type="checkbox" />', '<input id="terms" type="checkbox" checked />'],
  ['S10', 'fail', 'page: the change no longer checks #terms (isChecked)', SP, "at('terms').checked = true;", ''],
  ['S11', 'fail', 'page: #updates starts unchecked (isChecked)', SP, '<input id="updates" type="checkbox" checked />', '<input id="updates" type="checkbox" />'],
  ['S12', 'fail', 'page: #pay starts enabled (isEnabled)', SP, 'type="button" disabled>Pay', 'type="button">Pay'],
  ['S13', 'fail', 'page: #change starts disabled (isEnabled; the case then cannot click it either)', SP, '<button id="change" type="button">', '<button id="change" type="button" disabled>'],
  ['S14', 'fail', "case: getAttribute('value') in place of inputValue on #title", SC, "['#title inputValue', () => at('title').inputValue(), 'draft', 'final'],", "['#title inputValue', () => at('title').getAttribute('value'), 'draft', 'final'],"],
  ['S15', 'fail', "case: inputValue in place of getAttribute('value') on #title", SC, "() => at('title').getAttribute('value'), 'draft', 'draft'],", "() => at('title').inputValue(), 'draft', 'draft'],"],
  ['S16', 'fail', 'case: #title is never filled (inputValue)', SC, "    await at('title').fill('final');\n", ''],
  ['S17', 'fail', 'case: the select is never changed (inputValue on a select)', SC, "    await at('state').selectOption('closed');\n", ''],
  ['S18', 'fail', 'page: #pay is not painted when it is enabled (only the screenshot can tell)', SP, "at('pay').classList.add('done');", ''],
  ['S19', 'fail', 'case: the gate line loses its negation', SC, 'if (!(await locator.isVisible())) throw', 'if (await locator.isVisible()) throw'],

  ['P0', 'pass', 'no edit (control)', null],
  ['P1', 'fail', 'case: the cover is lifted before the first attempt, so the first click lands', PC, '    await clickWithRetry(\n      recorded(at(\'save\'),', "    await at('saving').evaluate((cover) => cover.remove());\n    await clickWithRetry(\n      recorded(at('save'),"],
  ['P2', 'fail', 'case: the cover is never lifted, so no attempt lands', PC, "recorded(at('save'), () => at('saving').evaluate((cover) => cover.remove())),", "recorded(at('save')),"],
  ['P3', 'fail', 'recipe: the retry throws at its first failure', PC, 'if (i === tries - 1) throw e;', 'throw e;'],
  ['P4', 'fail', 'recipe: the retry swallows its last failure', PC, 'if (i === tries - 1) throw e;', ''],
  ['P5', 'fail', 'page: the consent banner is never built', PP, "if (!localStorage.getItem('consent')) {", 'if (false) {'],
  ['P6', 'fail', 'page: the consent answer is not kept, so the second visit has a banner too', PP, "localStorage.setItem('consent', 'accepted');", ''],
  ['P7', 'fail', 'recipe: the dismissal never clicks', PC, 'if (await consent.count())', 'if (false)'],
  ['P8', 'fail', 'page: the accepting button is named "OK", which the recipe does not look for', PP, '<button type="button">Accept all</button>', '<button type="button">OK</button>'],
  ['P9', 'fail', 'page: one table cell reads 86 in place of 85', PP, '<td>85</td>', '<td>86</td>'],
  ['P10', 'fail', 'recipe: textContent in place of innerText', PC, 'td.innerText.trim()', 'td.textContent.trim()'],
  ['P11', 'fail', 'recipe: trim() is left out', PC, 'td.innerText.trim()', 'td.innerText'],
  ['P12', 'fail', 'recipe: the rows are read from the whole table, heading row included', PC, "page.locator('table tbody tr')", "page.locator('table tr')"],
  ['P13', 'fail', 'page: #save does not count its click', PP, '        saved();\n', ''],
];

const head = execSync('git rev-parse HEAD', { encoding: 'utf8' }).trim();
console.log(`head: ${head}; node ${process.version}; groups ${groups}${only ? `; rows ${only}` : ''}`);
const tally = { fail: 0, pass: 0, other: [] };
let ran = 0;
for (const [id, expected, what, file, find, put] of rows) {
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
  const name = { L: LC, A: AC, W: WC, S: SC, P: PC }[id[0]];
  const run = spawnSync('node', [`${S}run.mjs`, install, name], { cwd: copy, encoding: 'utf8', env: { ...process.env, TMPDIR: copy } });
  const lines = `${run.stdout}${run.stderr}`.split('\n').map((line) => line.replaceAll(copy, '<copy>').replaceAll(install, '<install>/node_modules'));
  const at = lines.findIndex((line) => /^(ok {2}|FAIL) /.test(line));
  // A failing run prints its faults first, directly under the FAIL line; the notes of the checks
  // that had already passed follow them and are left out here.
  const shown = run.status === 0 ? [lines[at]] : lines.slice(at, at + 3).filter((line, n) => n === 0 || /threw|expected|Timeout|error|waiting/i.test(line));
  for (const line of shown) console.log(`   ${line}`);
  console.log(`   ${lines.findLast((line) => /^\d+ cases?:/.test(line)) ?? '(no closing line)'} [exit ${run.status}]`);
  const outcome = run.status === 0 ? 'pass' : 'fail';
  tally[outcome] += 1;
  if (outcome !== expected) tally.other.push(`${id} (${what}): expected to ${expected}, it ${outcome === 'pass' ? 'passed' : 'failed'}`);
  ran += 1;
  rmSync(copy, { recursive: true, force: true });
}
console.log(`\n${ran} rows: ${tally.fail} reported FAIL with exit 1, ${tally.pass} passed with exit 0`);
console.log(tally.other.length === 0 ? 'every row ended as expected' : `rows that did not end as expected:\n  ${tally.other.join('\n  ')}`);
