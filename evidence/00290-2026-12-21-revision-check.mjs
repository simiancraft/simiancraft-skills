// Reads one revision of the interactions smoke cases from git (a reviewed commit and the head) and
// prints what moved: the extent, which of the change's files are the same blobs, each changed
// script with its comments taken out (printed by `bun build --no-bundle`, which drops comments
// and prints the statements, then compared), each changed page with its HTML comments taken out,
// and the document's changed lines. Read-only.
// usage (from the root of a checkout, with bun on PATH):
//   node revision-check.mjs <base commit> <reviewed commit> <head commit>
import { execSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [base, reviewed, head] = process.argv.slice(2);
const git = (args) => execSync(`git ${args}`, { encoding: 'utf8', maxBuffer: 1 << 26 }).trimEnd();
const show = (path, at) => git(`show ${at}:${path}`);
const H = 'skills/playwright-harness/';
let bad = 0;
const check = (ok, text) => { if (!ok) bad += 1; console.log(`${ok ? 'ok  ' : 'NOT '} ${text}`); };
const scratch = mkdtempSync(join(tmpdir(), 'revision-check-'));
/** Lines only in `a` and only in `b`, in order, by diff(1). */
const differing = (a, b) => {
  writeFileSync(join(scratch, 'a'), `${a}\n`); writeFileSync(join(scratch, 'b'), `${b}\n`);
  const out = spawnSync('diff', [join(scratch, 'a'), join(scratch, 'b')], { encoding: 'utf8' }).stdout.split('\n');
  return { gone: out.filter((l) => l.startsWith('< ')).map((l) => l.slice(2)), come: out.filter((l) => l.startsWith('> ')).map((l) => l.slice(2)) };
};
const bare = (text) => {
  writeFileSync(join(scratch, 'script.mjs'), text);
  const run = spawnSync('bun', ['build', '--no-bundle', join(scratch, 'script.mjs')], { encoding: 'utf8' });
  if (run.status !== 0) throw new Error(run.stderr);
  if (/^\s*\/\/|\/\*/m.test(run.stdout)) throw new Error('a comment is left in the printed script');
  return run.stdout.trimEnd();
};

console.log(`base     ${base}\nreviewed ${reviewed}\nhead     ${head} (parent: ${git(`log -1 --format=%P ${head}`)})\nbun ${execSync('bun --version', { encoding: 'utf8' }).trim()}\n`);

console.log('== 1. extent of the revision (reviewed to head) ==');
const stat = git(`diff --numstat ${reviewed} ${head}`).split('\n').map((line) => line.split('\t'));
for (const [added, removed, path] of stat) console.log(`  +${added} -${removed}  ${path}`);
const total = stat.reduce(([a, r], [added, removed]) => [a + Number(added), r + Number(removed)], [0, 0]);
console.log(`  ${stat.length} files, ${total[0]} lines added, ${total[1]} removed`);
check(stat.every(([, , path]) => path.startsWith(H)), `all ${stat.length} are under ${H}`);
check(git(`diff --name-status ${reviewed} ${head}`).split('\n').every((line) => line.startsWith('M\t')), 'every one is an edit; no file is added, removed, or renamed');
check(git(`log --format=%H ${reviewed}..${head}`).split('\n').length === 1 && git(`log -1 --format=%P ${head}`) === reviewed, 'the head is one commit on top of the reviewed commit');

console.log('\n== 2. the files of the whole change (base to head), and which the revision left as the same blob ==');
const whole = git(`diff --name-only ${base} ${head}`).split('\n');
const moved = new Set(stat.map(([, , path]) => path));
for (const path of whole) {
  const same = git(`rev-parse ${reviewed}:${path}`) === git(`rev-parse ${head}:${path}`);
  console.log(`  ${same ? 'same blob' : 'edited   '}  ${path}`);
  check(same !== moved.has(path), `${path.slice(H.length)}: ${same ? 'untouched' : 'edited'} by the revision`);
}
for (const path of [`${H}smoke/run.mjs`, `${H}smoke/kit.mjs`, `${H}references/interactions.md`, `${H}SKILL.md`])
  check(git(`rev-parse ${base}:${path}`) === git(`rev-parse ${head}:${path}`), `${path} is the same blob at the base and at the head`);

console.log('\n== 3. each edited script with its comments taken out ==');
const WORDING = ['const took = `', 'confirm(`${recipe} ', 'note(`${recipe} resolved', "note(`waitForLoadState('networkidle')"];
for (const [, , path] of stat.filter(([, , p]) => p.endsWith('.mjs'))) {
  const before = bare(show(path, reviewed)); const after = bare(show(path, head));
  const { gone, come } = differing(before, after);
  console.log(`  ${path.slice(H.length)}: ${before.split('\n').length} printed lines at the reviewed commit, ${after.split('\n').length} at the head; ${gone.length} differ`);
  if (gone.length + come.length === 0) { check(true, 'the statements are the same; only comments were edited'); continue; }
  for (const line of gone) console.log(`    - ${line.trim()}`);
  for (const line of come) console.log(`    + ${line.trim()}`);
  check(gone.length === come.length && [...gone, ...come].every((line) => WORDING.some((start) => line.trim().startsWith(start))), `all ${gone.length} differing statements build or print the timing sentence (${WORDING.length} forms); no other statement differs`);
  const shape = (text) => text.replace(/`(?:[^`\\]|\\.)*`/g, '`...`');
  check(shape(before) === shape(after), 'with the text of every template literal blanked, the two printed scripts are identical');
}

console.log('\n== 4. each edited page with its HTML comments taken out ==');
for (const [, , path] of stat.filter(([, , p]) => p.endsWith('.html'))) {
  const strip = (text) => text.replace(/<!--[\s\S]*?-->/g, '<!---->');
  const before = show(path, reviewed); const after = show(path, head);
  check(strip(before) === strip(after) && before !== after, `${path.slice(H.length)}: identical once HTML comments are emptied (${(before.match(/<!--/g) ?? []).length} comment at each commit)`);
}

console.log('\n== 5. the document ==');
const doc = `${H}references/smoke-suite.md`;
const [was, is] = [show(doc, reviewed).split('\n'), show(doc, head).split('\n')];
check(was.length === is.length, `${doc.slice(H.length)} has ${is.length} lines at both commits`);
const rows = is.flatMap((line, n) => (line === was[n] ? [] : [[n + 1, line]]));
for (const [n, line] of rows) console.log(`  line ${n} differs: ${line.slice(0, 28)}... (${was[n - 1].length} characters at the reviewed commit, ${line.length} at the head)`);
check(rows.length === 4 && rows.every(([, line]) => /^\| `interactions-(locators|actions|waits|assertions)` \|/.test(line)), 'the four lines that differ are the locators, actions, waits, and assertions rows');
const patterns = (lines) => lines.filter((line) => line.startsWith('| `interactions-patterns` |'));
check(patterns(was).length === 1 && patterns(was)[0] === patterns(is)[0], 'the patterns row is the same line at both commits');

console.log('\n== 6. wording left behind ==');
const added = git(`diff -U0 ${reviewed} ${head}`).split('\n').filter((line) => line.startsWith('+') && !line.startsWith('+++'));
check(added.filter((line) => /[\u2013\u2014]/.test(line)).length === 0, `added lines with a dash character: 0 of ${added.length}`);
for (const phrase of ['ms after the click', 'ms after waitForURL', 'beside a decoy it must not reach', "each control's live value is read back", 'something that has the property and something that lacks it', 'the page changes 300 ms after each click']) {
  const hits = spawnSync('git', ['grep', '-nF', phrase, head, '--', 'skills/'], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean);
  const before = spawnSync('git', ['grep', '-nF', phrase, reviewed, '--', 'skills/'], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean);
  check(hits.length === 0 && before.length > 0, `"${phrase}": on ${before.length} lines under skills/ at the reviewed commit, on ${hits.length} at the head`);
}

rmSync(scratch, { recursive: true, force: true });
console.log(`\n${bad === 0 ? 'every check holds' : `${bad} checks do not hold`}`);
