// Single-edit mutants of smoke/interactions.mjs (the two checks the five cases share), each run
// against its unit tests in a new copy of the committed tree. The checkout is only read.
// usage (from the root of a checkout): node helper-mutants.mjs
import { execSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const FILE = 'skills/playwright-harness/smoke/interactions.mjs';
const TEST = 'skills/playwright-harness/smoke/interactions.test.ts';
const rows = [
  ['M0', 'no edit (control)', '', ''],
  ['M1', 'confirm never throws', 'if (got !== wanted) throw', 'if (false) throw'],
  ['M2', 'confirm compares as strings, not JSON', 'JSON.stringify(actual), JSON.stringify(expected)', 'String(actual), String(expected)'],
  ['M3', 'confirm notes nothing', '      note(`${label}: ${got}`);\n', ''],
  ['M4', 'confirm notes before it compares', "if (got !== wanted) throw new Error(`${label}: ${got}; expected ${wanted}`);\n      note(`${label}: ${got}`);", "note(`${label}: ${got}`);\n      if (got !== wanted) throw new Error(`${label}: ${got}; expected ${wanted}`);"],
  ['M5', 'the inset is 5', 'const INSET = 4;', 'const INSET = 5;'],
  ['M6', 'the tolerance is 9', 'const TOLERANCE = 8;', 'const TOLERANCE = 9;'],
  ['M7', 'the tolerance is 7', 'const TOLERANCE = 8;', 'const TOLERANCE = 7;'],
  ['M8', 'a channel exactly at the tolerance fails', '> TOLERANCE)', '>= TOLERANCE)'],
  ['M9', 'x is floored, not rounded', 'Math.round(box.x)', 'Math.floor(box.x)'],
  ['M10', 'y is ceiled, not rounded', 'Math.round(box.y)', 'Math.ceil(box.y)'],
  ['M11', 'only the red channel is compared', 'seen.some((value, channel) =>', 'seen.slice(0, 1).some((value, channel) =>'],
  ['M12', 'a missing box is not refused', "      if (!box) throw new Error(`${label} has no box; it is not rendered`);\n", '      if (!box) return;\n'],
  ['M13', 'paint notes nothing', '      note(read);\n', ''],
  ['M14', 'paint never throws on colour', 'throw new Error(`${read}; expected', 'note(`${read}; expected'],
  ['M15', 'the note names the full path, not the file', 'basename(shot.path)', 'shot.path'],
  ['M16', 'the alpha channel is kept in the note', '.slice(0, 3);', ';'],
];
const head = execSync('git rev-parse HEAD', { encoding: 'utf8' }).trim();
console.log(`head: ${head}; bun ${execSync('bun --version', { encoding: 'utf8' }).trim()}`);
const survivors = [];
for (const [id, what, find, put] of rows) {
  const copy = mkdtempSync(join(tmpdir(), `mutant-${id}-`));
  execSync(`git archive ${head} skills/playwright-harness/smoke | tar -x -C ${copy}`);
  if (find) {
    const parts = readFileSync(join(copy, FILE), 'utf8').split(find);
    if (parts.length !== 2) throw new Error(`${id}: the text to edit occurs ${parts.length - 1} times`);
    writeFileSync(join(copy, FILE), parts.join(put));
  }
  const run = spawnSync('bun', ['test', TEST], { cwd: copy, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } });
  const out = `${run.stdout}${run.stderr}`;
  const failed = [...new Set(out.split('\n').filter((line) => line.startsWith('(fail)')).map((line) => line.replace(/ \[[\d.]+ms\]$/, '')))];
  const totals = out.split('\n').filter((line) => /^ *\d+ (pass|fail)$/.test(line)).map((line) => line.trim()).join(', ');
  console.log(`\n== ${id}: ${what} ==`);
  if (find) console.log(`   - ${find.trim().split('\n').join(' / ')}\n   + ${put.trim().split('\n').join(' / ') || '(removed)'}`);
  console.log(`   ${totals} [exit ${run.status}]`);
  for (const line of failed) console.log(`   ${line}`);
  if (find && run.status === 0) survivors.push(`${id} (${what})`);
  rmSync(copy, { recursive: true, force: true });
}
console.log(`\n${rows.length - 1} mutants: ${rows.length - 1 - survivors.length} failed a test, ${survivors.length} passed every test`);
for (const row of survivors) console.log(`  survived: ${row}`);
