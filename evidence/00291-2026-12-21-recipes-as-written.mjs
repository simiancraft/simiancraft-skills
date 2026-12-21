// Compares each recipe in references/flows.md with the case that runs it, line by line, at the
// commit checked out: for every line of each fenced js block, whether the named case file holds
// that line as written (white space aside). Lines the case does not hold are printed, so every
// departure of a case from its recipe is listed. It also checks that the shipped-cases table in
// references/smoke-suite.md and the flow-*.case.mjs files name the same cases.
// Start it from the root of a checkout: node recipes-as-written.mjs
import { readdirSync, readFileSync } from 'node:fs';

const S = 'skills/playwright-harness/';
const flows = readFileSync(`${S}references/flows.md`, 'utf8');
const squash = (text) => text.replace(/\s+/g, '');
const SECTION = {
  'Find the target without hardcoding': 'port-probe',
  'Log in once, reuse the session': 'login-reuse',
  'Fill and submit a form, verify the result': 'form-submit',
  'Responsive sweep': 'responsive-sweep',
  'Mobile device emulation': 'mobile-emulation',
  'Crawl for broken links': 'link-crawl',
  'Stub the network for a deterministic UI state': 'network-stub',
  'Tag automated traffic or inject an auth header': 'custom-headers',
};
let [held, absent] = [0, 0];
const sections = flows.split(/^## /m).slice(1);
console.log(`${sections.length} recipe sections in flows.md; ${Object.keys(SECTION).length} mapped to a case`);
for (const section of sections) {
  const title = section.split('\n')[0];
  const name = SECTION[title];
  if (!name) { console.log(`\n## ${title}: NO CASE`); absent += 1; continue; }
  const source = squash(readFileSync(`${S}smoke/flow-${name}.case.mjs`, 'utf8').replace(/\/\/.*$/gm, ''));
  const lines = [...section.matchAll(/```js\n([\s\S]*?)```/g)].flatMap((m) => m[1].split('\n')).map((line) => line.replace(/\/\/.*$/, '').trim()).filter((line) => line && !/^[)\]}]+[;,]?$/.test(line));
  // A recipe line and the case's line may close differently (`}));` against `}),`), so closing marks are left out.
  const missing = lines.filter((line) => !source.includes(squash(line).replace(/[)\]};,]+$/, '')));
  held += lines.length - missing.length; absent += missing.length;
  console.log(`\n## ${title} -> flow-${name}.case.mjs: ${lines.length - missing.length} of ${lines.length} recipe lines are in the case as written`);
  for (const line of missing) console.log(`   not as written: ${line}`);
}
console.log(`\n${held} recipe lines held as written; ${absent} not`);

const table = [...readFileSync(`${S}references/smoke-suite.md`, 'utf8').matchAll(/^\| `(flow-[\w-]+)` \|/gm)].map((m) => m[1]).sort();
const files = readdirSync(`${S}smoke`).filter((f) => /^flow-.*\.case\.mjs$/.test(f)).map((f) => f.replace('.case.mjs', '')).sort();
console.log(`\nshipped-cases table rows named flow-*: ${table.join(', ')}`);
console.log(`flow-*.case.mjs files:                 ${files.join(', ')}`);
console.log(table.join() === files.join() ? 'the table and the files name the same eight cases' : 'THE TABLE AND THE FILES DIFFER');
