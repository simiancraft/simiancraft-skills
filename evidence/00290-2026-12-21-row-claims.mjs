// Checks the four narrowed rows of references/smoke-suite.md (locators, actions, waits, assertions)
// against what the cases printed in a stored smoke-run transcript and against the case sources at
// a commit. Each check quotes the part of the row it stands behind. Read-only.
// usage (from the root of a checkout): node row-claims.mjs <head commit> <smoke-run transcript>
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const [head, file] = process.argv.slice(2);
const S = 'skills/playwright-harness/smoke/';
const source = (name) => execSync(`git show ${head}:${S}interactions-${name}.case.mjs`, { encoding: 'utf8' });
const code = (name) => source(name).replace(/^\s*\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
const all = readFileSync(file, 'utf8').split('\n');
const end = all.findIndex((line) => /^5 cases:/.test(line));
const section = (name) => {
  const from = all.findIndex((line, n) => n < end && line.includes(`smoke/interactions-${name} (`));
  const lines = [];
  for (let n = from + 1; n < end && all[n].startsWith('      '); n += 1) lines.push(all[n].trim());
  return lines;
};
let bad = 0;
const check = (ok, text) => { if (!ok) bad += 1; console.log(`${ok ? 'ok  ' : 'NOT '} ${text}`); };
const row = (name) => execSync(`git show ${head}:skills/playwright-harness/references/smoke-suite.md`, { encoding: 'utf8' }).split('\n').find((line) => line.startsWith(`| \`interactions-${name}\` |`));
const says = (name, phrase) => check(row(name).includes(phrase), `the ${name} row says: "${phrase}"`);
console.log(`head ${head}\ntranscript first line: ${all[0]}\n`);

console.log('== locators ==');
{
  const lines = section('locators');
  const resolved = lines.filter((line) => / resolves: \{"count":1,"id":"[\w-]+"\}$/.test(line)).map((line) => line.match(/"id":"([\w-]+)"/)[1]);
  const painted = lines.filter((line) => /pixel .* inside #[\w-]+, is rgb\(0, 128, 0\)$/.test(line)).map((line) => line.match(/inside #([\w-]+),/)[1]);
  const idle = lines.filter((line) => /pixel .* inside the decoy #[\w-]+, is rgb\(220, 220, 220\)$/.test(line)).map((line) => line.match(/decoy #([\w-]+),/)[1]);
  const listed = [...code('locators').match(/const DECOYS = \[([\s\S]*?)\];/)[1].matchAll(/'([\w-]+)'/g)].map((m) => m[1]);
  says('locators', 'each must resolve exactly one element with the intended id');
  check(resolved.length === 8, `8 locators printed {"count":1,"id":...}: ${resolved.join(', ')}`);
  says('locators', 'the screenshot shows the eight clicked targets painted and the eight decoys not');
  check(painted.length === 8 && painted.join() === resolved.join(), `8 pixel lines read a painted target, the same eight ids in the same order`);
  check(idle.length === 8 && idle.join() === listed.join(), `8 pixel lines read an unpainted decoy, the eight ids of the case's DECOYS list: ${idle.join(', ')}`);
  check(!resolved.some((id) => idle.includes(id)), 'no id is both a target and a decoy');
  says('locators', 'the page also holds eight decoys, spread over seven of the eight targets (the late target has none of its own)');
  console.log('     (which decoy sits in which row is read from the live page by locator-neighbours.case.mjs)');
}

console.log('\n== actions ==');
{
  const lines = section('actions').filter((line) => !/^(screenshot:|\S+\.png pixel)/.test(line));
  // Each printed line is a control read (its label starts with the control's id) or a readout read
  // (its label starts with "the page saw"); a readout line with no action named belongs to the
  // control line before it.
  const groups = []; // [label of the action, control reads, readout reads]
  for (const line of lines) {
    const label = line.slice(0, line.lastIndexOf(': '));
    const action = label.match(/(fill|pressSequentially|selectOption|uncheck|check|setInputFiles|keyboard\.press|press|dblclick|hover)\(/)?.[1] ?? label.match(/after (setInputFiles)/)?.[1];
    if (label === 'the page saw') { groups.at(-1)[2] += 1; continue; }
    if (/ before /.test(label) && !action) continue; // the value before the action
    if (label.startsWith('the page saw, after')) groups.push([action, 0, 1]);
    else if (action) groups.push([action, 1, 0]);
    else if (label === '#tag after the page took the tag') groups.at(-1)[1] += 1;
    else throw new Error(`unplaced line: ${line}`);
  }
  for (const [action, control, readout] of groups) console.log(`     ${action}: control reads ${control}, readout reads ${readout}`);
  const of = (name) => groups.filter(([action]) => action === name);
  says('actions', "for `fill`, `pressSequentially`, `selectOption`, `check`, and `uncheck` the control's live value is read back, and so is the page's own readout");
  for (const name of ['fill', 'pressSequentially', 'selectOption', 'check', 'uncheck'])
    check(of(name).length > 0 && of(name).every(([, control, readout]) => control === 1 && readout === 1), `${name}: ${of(name).length} use${of(name).length > 1 ? 's' : ''}, each followed by one control read and one readout read`);
  says('actions', '`setInputFiles`, `dblclick`, and `hover` are confirmed by that readout alone');
  for (const name of ['setInputFiles', 'dblclick', 'hover'])
    check(of(name).length === 1 && of(name)[0][1] === 0 && of(name)[0][2] === 1, `${name}: one readout read, no control read`);
  says('actions', "`press('Enter')` by the readout and the field the page then empties");
  check(of('press').length === 1 && of('press')[0][1] === 1 && of('press')[0][2] === 1, "press('Enter'): one readout read, then one read of the field");
  says('actions', "`keyboard.press('Control+A')` by the field a `Backspace` after it leaves empty");
  check(of('keyboard.press').length === 1 && of('keyboard.press')[0][1] === 1 && of('keyboard.press')[0][2] === 0, "keyboard.press('Control+A'): one read of the field, no readout read");
  const keys = lines.filter((line) => /keydowns\)"$/.test(line));
  says('actions', 'no keystrokes for `fill`, one per character for `pressSequentially`');
  check(keys.length === 2 && keys[0].endsWith('"Ada Lovelace (0 keydowns)"') && keys[1].endsWith('"AB-12 (5 keydowns)"'), `the two keystroke readouts: ${keys.map((line) => line.slice(line.indexOf(': ') + 2)).join(' and ')}`);
}

console.log('\n== waits ==');
{
  const lines = section('waits');
  const together = lines.filter((line) => /the click on "[^"]+" and the wait together took \d+ ms/.test(line));
  const alone = lines.filter((line) => /^waitForLoadState\('networkidle'\), called with no click once waitForURL had resolved, took \d+ ms$/.test(line));
  const text = code('waits');
  says('waits', 'each started before a click whose button acts 300 ms later');
  check((text.match(/await drive\(\{/g) ?? []).length === 6, 'the case calls drive() six times');
  check((text.match(/\.click\(\)/g) ?? []).length === 1 && /Promise\.all\(\[\s*wait\(\),\s*page\.getByRole\('button', \{ name: button \}\)\.click\(\),\s*\]\)/.test(text), 'the only click() in the case is inside drive(), second in a Promise.all whose first entry starts the wait');
  check(together.length === 6, `6 printed lines give a time for a click and a wait together: ${together.map((line) => line.match(/took (\d+) ms/)[1]).join(', ')} ms`);
  says('waits', "then `waitForLoadState('networkidle')`, which has no click of its own: it is called once `waitForURL` has resolved");
  const url = lines.findIndex((line) => line.startsWith("after waitForURL('**/arrived.html'), the page path:"));
  check(alone.length === 1 && lines[url + 1] === alone[0], `1 printed line gives a time for networkidle alone (${alone[0]?.match(/took (\d+) ms/)[1]} ms), directly after the read that follows waitForURL`);
  check(text.indexOf("page.waitForLoadState('networkidle')") > text.lastIndexOf('await drive({'), 'in the source it follows the last drive() call, with no click between');
  says('waits', 'records that it had fetched none by then, and must show all three when the wait resolves');
  check(lines.includes('what the page had fetched at its load event: "fetched 0 of 3 at load"') && lines.includes(`after waitForLoadState('networkidle'), #fetched: "fetched 3 of 3"`), 'printed: "fetched 0 of 3 at load", then "fetched 3 of 3"');
  says('waits', 'the time printed for each of the six click-triggered waits covers the click and the wait together, not the wait alone');
  check(/const started = Date\.now\(\);\s*const \[resolved\] = await Promise\.all\(/.test(text) && /together took \$\{Date\.now\(\) - started\} ms/.test(text), 'the clock is read before Promise.all and again after it settles');
  check(lines.filter((line) => /^before .*: /.test(line)).length === 6 && lines.filter((line) => /^after (?!waitForLoadState).*: /.test(line)).length === 6, 'six states are printed before their click and six after');
}

console.log('\n== assertions ==');
{
  const lines = section('assertions');
  const read = (when) => Object.fromEntries(lines.filter((line) => line.startsWith(`${when} the change, `)).map((line) => { const rest = line.slice(`${when} the change, `.length); const cut = rest.lastIndexOf(': ') === -1 ? rest.length : rest.indexOf(': ', rest.search(/count|isVisible|textContent|innerText|getAttribute\('\w+'\)|isChecked|isEnabled|inputValue/)); return [rest.slice(0, cut), JSON.parse(rest.slice(cut + 2))]; }));
  const [before, after] = [read('before'), read('after')];
  const labels = Object.keys(before);
  const method = (label) => label.match(/count|isVisible|textContent|innerText|getAttribute\('\w+'\)|isChecked|isEnabled|inputValue/)[0];
  const by = {};
  for (const label of labels) (by[method(label)] ??= []).push(label);
  for (const [name, on] of Object.entries(by)) console.log(`     ${name}: ${on.map((label) => `${label.replace(` ${name}`, '')} ${JSON.stringify(before[label])} -> ${JSON.stringify(after[label])}`).join('; ')}`);
  says('assertions', 'every read made before and after the page changes');
  check(labels.length === 17 && Object.keys(after).join('|') === labels.join('|'), `${labels.length} reads are printed before the change and the same ${Object.keys(after).length} after it`);
  says('assertions', '`count`, `isVisible`, `getAttribute`, `isChecked`, and `isEnabled` are each read where they answer one way and where they answer the other');
  const values = (names) => names.flatMap((name) => by[name].flatMap((label) => [before[label], after[label]]));
  check(values(['count']).includes(0) && values(['count']).some((n) => n > 0), 'count answers 0 and more than 0');
  for (const name of ['isVisible', 'isChecked', 'isEnabled']) check(values([name]).includes(true) && values([name]).includes(false), `${name} answers true and false`);
  check(values(["getAttribute('href')", "getAttribute('target')"]).includes(null) && values(["getAttribute('href')"]).every((v) => typeof v === 'string'), 'getAttribute answers a string for an attribute that is set and null for one that is not');
  says('assertions', '`textContent` and `innerText` are both read on `#total` alone, where a hidden span makes them differ');
  check(by.textContent.join() === '#total textContent' && by.innerText.join() === '#total innerText' && before['#total textContent'] !== before['#total innerText'], `each is read on #total only: ${JSON.stringify(before['#total textContent'])} against ${JSON.stringify(before['#total innerText'])}`);
  says('assertions', '`inputValue` is read on three controls that all hold a value');
  check(by.inputValue.length === 3 && values(['inputValue']).every((v) => typeof v === 'string' && v.length > 0), `inputValue is read on ${by.inputValue.length} controls and never answers an empty string`);
  check(by.inputValue.every((label) => before[label] !== after[label]), 'each of the three moves between the two reads');
  says('assertions', "while `getAttribute('value')`, read on `#title` only, stays as written");
  check(by["getAttribute('value')"].join() === "#title getAttribute('value')" && before["#title getAttribute('value')"] === after["#title getAttribute('value')"], `getAttribute('value') is read on #title only: ${JSON.stringify(before["#title getAttribute('value')"])} before and after`);
  says('assertions', 'the gate-and-throw line passes on a visible element and throws on an absent one');
  check(lines.includes('the gate on #pay, which is visible: "passed"') && lines.includes('the gate on #absent: "threw CTA missing"'), 'printed: "passed" on #pay, "threw CTA missing" on #absent');
}
console.log(`\n${bad === 0 ? 'every check holds' : `${bad} checks do not hold`}`);
