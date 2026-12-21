// Reads the change from git and prints: its extent against the base, that the runner and its kit
// are the same blobs, what the new files import, where each call the issue names is made, whether
// the three "Robust patterns" snippets of references/interactions.md are in the patterns case as
// written, and whether every case the document names is a file. Read-only.
// usage (from the root of a checkout): node scope-check.mjs <base commit> <head commit>
import { execSync } from 'node:child_process';

const [base, head] = process.argv.slice(2);
const git = (args) => execSync(`git ${args}`, { encoding: 'utf8' }).trimEnd();
const show = (path, at = head) => git(`show ${at}:${path}`);
const H = 'skills/playwright-harness/';
const S = `${H}smoke/`;
let bad = 0;
const check = (ok, text) => { if (!ok) bad += 1; console.log(`${ok ? 'ok  ' : 'NOT '} ${text}`); };

console.log(`base ${base}\nhead ${head} (parents: ${git(`log -1 --format=%P ${head}`)})\n`);
console.log('== 1. extent ==');
const stat = git(`diff --numstat ${base} ${head}`).split('\n');
for (const line of stat) console.log(`  ${line}`);
check(stat.every((line) => line.split('\t')[2].startsWith(H)), `all ${stat.length} changed files are under ${H}`);
check(stat.every((line) => line.split('\t')[1] === '0'), 'no line is removed anywhere');
check(git(`diff --diff-filter=A --name-only ${base} ${head}`).split('\n').length === stat.length - 1, `${stat.length - 1} files are new; references/smoke-suite.md is the one edited file`);
for (const file of ['run.mjs', 'kit.mjs', 'kit.test.ts'])
  check(git(`rev-parse ${base}:${S}${file}`) === git(`rev-parse ${head}:${S}${file}`), `${S}${file} is the same blob at both commits`);
for (const file of ['references/interactions.md', 'SKILL.md'])
  check(git(`rev-parse ${base}:${H}${file}`) === git(`rev-parse ${head}:${H}${file}`), `${H}${file} is the same blob at both commits`);

console.log('\n== 2. imports of the new scripts ==');
const scripts = git(`ls-tree --name-only ${head} ${S}`).split('\n').filter((path) => /interactions/.test(path));
const cases = scripts.filter((path) => path.endsWith('.case.mjs'));
for (const path of scripts) {
  const text = show(path);
  const imports = [...text.matchAll(/^import .* from '([^']+)';$/gm)].map((m) => m[1]);
  console.log(`  ${path.slice(S.length)}: ${imports.join(', ')}`);
}
const all = scripts.map((path) => show(path)).join('\n');
check(!/from '(@playwright\/test|playwright)'/.test(all), 'no new script imports playwright or @playwright/test itself; the page comes from the runner');
check(!/@playwright\/test/.test(all.replace(/^\s*\/\/.*$/gm, '')), '@playwright/test is named nowhere outside comments');
check(!/\bexpect\(/.test(cases.map((path) => show(path)).join('\n')), 'no case calls expect(');
check(!/newPage\(|newContext\(/.test(cases.map((path) => show(path)).join('\n')), 'no case opens a second page or context');
check(!/waitForTimeout\(/.test(cases.map((path) => show(path)).join('\n')), 'no case calls waitForTimeout(');

console.log('\n== 3. where each call the issue names is made (case: line numbers) ==');
const NAMED = {
  locators: ['getByRole(', 'getByLabel(', 'getByTestId(', 'getByText(', "locator('css="],
  actions: ['.fill(', '.pressSequentially(', '.selectOption(', '.check(', '.uncheck(', '.setInputFiles(', '.press('],
  waits: ["waitFor({ state: 'visible' })", "waitFor({ state: 'attached' })", "waitFor({ state: 'hidden' })", 'page.waitForURL(', 'page.waitForLoadState(', 'page.waitForResponse(', 'page.waitForFunction('],
  assertions: ['.count()', '.isVisible()', '.textContent()', '.getAttribute(', '.isChecked()', '.isEnabled()', '.inputValue()'],
  patterns: ['clickWithRetry(', '/accept|agree|got it/i', "locator('table tbody tr').evaluateAll("],
};
for (const [name, calls] of Object.entries(NAMED)) {
  const lines = show(`${S}interactions-${name}.case.mjs`).split('\n');
  for (const call of calls) {
    const at = lines.flatMap((line, n) => (line.includes(call) && !line.trim().startsWith('//') ? [n + 1] : []));
    check(at.length > 0, `interactions-${name}: ${call}  lines ${at.join(', ')}`);
  }
}

console.log('\n== 4. the three "Robust patterns" snippets, reference against case ==');
// Compared with white space, comments, the parentheses Biome puts round a lone arrow parameter,
// and trailing commas taken out; nothing else is forgiven.
const squash = (text) => text.replace(/^\s*\/\/.*$/gm, '').replace(/\s+/g, '').replace(/\((\w+)\)=>/g, '$1=>').replace(/,\)/g, ')');
const reference = show(`${H}references/interactions.md`);
const snippets = [...reference.slice(reference.indexOf('## Robust patterns')).matchAll(/```js\n([\s\S]*?)```/g)].map((m) => m[1]);
const patterns = squash(show(`${S}interactions-patterns.case.mjs`));
check(snippets.length === 3, `the reference has ${snippets.length} snippets under "Robust patterns"`);
for (const [n, snippet] of snippets.entries())
  check(patterns.includes(squash(snippet)), `snippet ${n + 1} (${snippet.split('\n')[0].slice(0, 60)}...) is in the patterns case as written`);

console.log('\n== 5. the document names files that exist ==');
const added = git(`diff -U0 ${base} ${head} -- ${H}references/smoke-suite.md`).split('\n').filter((line) => line.startsWith('+') && !line.startsWith('+++'));
const named = [...added.join('\n').matchAll(/`(interactions-[a-z]+)`/g)].map((m) => m[1]);
for (const id of named) check(cases.includes(`${S}${id}.case.mjs`), `${id} -> ${S}${id}.case.mjs`);
check(named.length === cases.length, `${named.length} cases named, ${cases.length} case files`);
for (const path of ['smoke/fixtures/interactions/', 'smoke/interactions.mjs', 'references/interactions.md'])
  check(added.join('\n').includes(path) && git(`ls-tree ${head} ${H}${path}`) !== '', `${path} is named and exists`);
const dash = added.filter((line) => /[\u2013\u2014]/.test(line)).length;
check(dash === 0, `added document lines with a dash character: ${dash}`);

console.log(`\n${bad === 0 ? 'every check holds' : `${bad} checks do not hold`}`);
