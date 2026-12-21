// What the unit tests (the part of this change the pipeline runs) notice. Each row takes a new copy
// of the committed skills/playwright-harness tree (git archive of HEAD), makes ONE text edit in
// smoke/flow-site.mjs, and runs `bun test skills/playwright-harness/smoke/flow-site.test.ts` in the
// copy. No browser is involved. The checkout it is started from is only read.
// usage (from the root of a checkout): node site-edits-under-unit-tests.mjs
import { execSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SITE = 'skills/playwright-harness/smoke/flow-site.mjs';
const TEST = 'skills/playwright-harness/smoke/flow-site.test.ts';
// [id, what the edit is, find, replace]
const rows = [
  ['U0', 'no edit (control)', null],
  ['U1', 'the dashboard is served without a session', "if (!session || !sessions.has(session))\n        return { status: 302, headers: { location: '/login' } };\n", ''],
  ['U2', 'any cookie named session opens the dashboard', 'if (!session || !sessions.has(session))', 'if (!session)'],
  ['U3', 'an accepted login is not counted', '      logins += 1;\n', ''],
  ['U4', 'any password is accepted', "form.get('email') !== ACCOUNT.email || form.get('password') !== ACCOUNT.password", "form.get('email') !== ACCOUNT.email"],
  ['U5', 'the login sets no cookie', ", 'set-cookie': `session=${session}; Path=/; HttpOnly`", ''],
  ['U6', 'an answer is never held back', '      await held.get(path)?.until;\n', ''],
  ['U7', 'a contact is recorded with another name', 'contacts.push(contact);', "contacts.push({ ...contact, name: 'someone else' });"],
  ['U8', '/get-only accepts HEAD', "if (path === '/get-only' && method === 'HEAD')\n      return { status: 405, headers: { allow: 'GET' } };\n", ''],
  ['U9', '/moved answers 200 itself', "if (path === '/moved') return { status: 302, headers: { location: '/ok' } };", "if (path === '/moved') return { html: '<!doctype html><p>ok</p>' };"],
  ['U10', '/moved redirects to a page that is not there', "headers: { location: '/ok' } };", "headers: { location: '/gone' } };"],
  ['U11', '/ok is not there', "if (path === '/ok' || path === '/get-only')", "if (path === '/get-only')"],
  ['U12', 'the port called down is one that listens', 'downPort = holder.localPort;', 'downPort = anchored.port;'],
  ['U13', 'the API answers [] itself', "if (path === '/api/items') return { json: ITEMS };", "if (path === '/api/items') return { json: [] };"],
  ['U14', 'the echo keeps the header names as sent', 'return { json: { headers: request.headers, wire } };', 'return { json: { headers: Object.fromEntries(wire.map((name, index) => [name, request.rawHeaders[index * 2 + 1]])), wire } };'],
  ['U15', 'the echo lists header values where it says names', 'index % 2 === 0', 'index % 2 === 1'],
  ['U16', 'the request log keeps no headers', 'requests.push({ method, path, headers: request.headers });', 'requests.push({ method, path, headers: {} });'],
  ['U17', 'the request log is written after the answer, not on arrival', "    requests.push({ method, path, headers: request.headers });\n    try {\n      const body = await bodyOf(request);\n      await held.get(path)?.until;", "    try {\n      const body = await bodyOf(request);\n      await held.get(path)?.until;\n      requests.push({ method, path, headers: request.headers });"],
  ['U18', 'stop does not release a held answer', '      for (const { release } of held.values()) release();\n', ''],
  ['U19', 'stop does not close open connections', '      server.closeAllConnections();\n', ''],
  ['U20', 'withFlowSite does not stop the site', '    await site.stop();\n', ''],
  ['U21', 'panelRows takes a colour within 9 of a panel', 'Math.abs(value - pixel[c]) <= 8', 'Math.abs(value - pixel[c]) <= 9'],
  ['U22', 'panelRows takes a colour within 7 of a panel', 'Math.abs(value - pixel[c]) <= 8', 'Math.abs(value - pixel[c]) <= 7'],
  ['U23', 'panelRows samples every pixel whatever the step', 'x < image.width; x += step', 'x < image.width; x += 1'],
  ['U24', 'panelRows lists a panel once per pixel met', "if (panel !== -1 && across.at(-1) !== panel) across.push(panel);", 'if (panel !== -1) across.push(panel);'],
  ['U25', 'panelRows repeats a row for every line of pixels', "if (across.length > 0 && rows.at(-1)?.join() !== across.join()) rows.push(across);", 'if (across.length > 0) rows.push(across);'],
  ['U26', 'a page keeps its {{name}} marks unfilled', "return { html: html.replace(/\\{\\{(\\w+)\\}\\}/g, (_, key) => String(values[key])) };", 'return { html };'],
  ['U27', 'the site answers may be cached (no cache-control)', ", 'cache-control': 'no-store'", ''],
];

const head = execSync('git rev-parse HEAD', { encoding: 'utf8' }).trim();
console.log(`head: ${head}; bun ${execSync('bun --version', { encoding: 'utf8' }).trim()}`);
const survivors = [];
let failed = 0;
for (const [id, what, find, put] of rows) {
  const copy = mkdtempSync(join(tmpdir(), `site-edit-${id}-`));
  execSync(`git archive ${head} skills/playwright-harness | tar -x -C ${copy}`);
  if (find) {
    const before = readFileSync(join(copy, SITE), 'utf8');
    const parts = before.split(find);
    if (parts.length !== 2) throw new Error(`${id}: the text to edit occurs ${parts.length - 1} times`);
    writeFileSync(join(copy, SITE), parts.join(put));
  }
  const run = spawnSync('timeout', ['-s', 'KILL', '60', 'bun', 'test', TEST], { cwd: copy, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } });
  const out = `${run.stdout}${run.stderr}`;
  const fails = [...new Set([...out.matchAll(/^\(fail\) (.+?)(?: \[[\d.]+ms\])?$/gm)].map((m) => m[1]))];
  const totals = [/^\s*(\d+) pass$/m, /^\s*(\d+) fail$/m].map((re) => re.exec(out)?.[1] ?? '?');
  const ended = run.status === null ? 'never ended (killed at 60 s)' : `${totals[0]} pass, ${totals[1]} fail [exit ${run.status}]`;
  console.log(`\n${id}: ${what}\n   ${ended}`);
  for (const name of fails) console.log(`   failed: ${name}`);
  if (find && run.status === 0) survivors.push(`${id} (${what})`);
  if (find && run.status !== 0) failed += 1;
  rmSync(copy, { recursive: true, force: true });
}
console.log(`\n${rows.length - 1} edits: ${failed} made a unit test fail or hang, ${survivors.length} passed every unit test`);
if (survivors.length) console.log(`edits no unit test noticed:\n  ${survivors.join('\n  ')}`);
