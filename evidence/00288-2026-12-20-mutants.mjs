// Single text edits to the kit, one at a time, each followed by the kit's unit tests. A mutant the
// tests fail on is "caught"; one they pass is "SURVIVED". Start it from the root of a scratch
// checkout (never the one under proof); the file is put back after each row.
// usage: bun mutants.mjs   (or node)
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const KIT = 'skills/playwright-camera-mask-testing/smoke/kit.mjs';
const TEST = 'skills/playwright-camera-mask-testing/smoke/kit.test.ts';
const rows = [
  ['M0', 'no edit (control)', '', ''],
  ['M1', 'the slip check never fires', 'if (frame.slip > limits.slip)', 'if (false)'],
  ['M2', 'successive masks are compared without sliding', 'const slide = before ? Math.round(read.centre - before.centre) : 0;', 'const slide = 0;'],
  ['M3', 'the later mask is slid the wrong way', 'const slide = before ? Math.round(read.centre - before.centre) : 0;', 'const slide = before ? Math.round(before.centre - read.centre) : 0;'],
  ['M4', 'the slide is rounded down', 'Math.round(read.centre - before.centre)', 'Math.floor(read.centre - before.centre)'],
  ['M5', 'the slide is rounded up', 'Math.round(read.centre - before.centre)', 'Math.ceil(read.centre - before.centre)'],
  ['M6', 'columns that slide in from outside are compared (wrapping to the next row)', 'if (from >= 0 && from < width && before[at] !== after[at + slide]) differ += 1;', 'if (before[at] !== after[at + slide]) differ += 1;'],
  ['M7', 'every mask is compared with the first one', '    before = { mask, centre: read.centre };', '    before = before ?? { mask, centre: read.centre };'],
  ['M8', 'the slip limit is 0.31', '  slip: 0.16,', '  slip: 0.31,'],
  ['M9', 'the slip limit is 0.24', '  slip: 0.16,', '  slip: 0.24,'],
  ['M10', 'the slip limit is 0.18', '  slip: 0.16,', '  slip: 0.18,'],
  ['M11', 'the slip limit is 0.09', '  slip: 0.16,', '  slip: 0.09,'],
  ['M12', 'the slip limit is 0.08', '  slip: 0.16,', '  slip: 0.08,'],
  ['M13', 'the slip is taken over the mask area, not the subject area', 'slip: read.subject > 0 ? moved / read.subject : 0', 'slip: read.mask > 0 ? moved / read.mask : 0'],
  ['M14', 'the slip is counted on one side only (halved)', 'slip: read.subject > 0 ? moved / read.subject : 0', 'slip: read.subject > 0 ? moved / 2 / read.subject : 0'],
  ['M15', 'the slip fault is reported as flicker', 'of the subject (edge crawl)`', 'of the subject (flicker)`'],
  ['M16', 'the slip compares at or over the limit', 'if (frame.slip > limits.slip)', 'if (frame.slip >= limits.slip)'],
];

const original = readFileSync(KIT, 'utf8');
let [caught, survived] = [0, 0];
for (const [id, what, find, put] of rows) {
  if (find) {
    const parts = original.split(find);
    if (parts.length !== 2) throw new Error(`${id}: the text to edit occurs ${parts.length - 1} times`);
    writeFileSync(KIT, parts.join(put));
  }
  try {
    const run = spawnSync('bun', ['test', TEST], { encoding: 'utf8' });
    const out = `${run.stdout}${run.stderr}`;
    const totals = [...out.matchAll(/^\s*(\d+) (pass|fail)$/gm)].map((m) => `${m[1]} ${m[2]}`).join(', ');
    const failing = [...new Set([...out.matchAll(/^\(fail\) (.+?)(?: \[[\d.]+ms\])?$/gm)].map((m) => m[1]))];
    const verdict = id === 'M0' ? 'control' : run.status === 0 ? 'SURVIVED' : 'caught';
    if (id !== 'M0') run.status === 0 ? (survived += 1) : (caught += 1);
    console.log(`\n${id}: ${what}\n   ${verdict}: ${totals} [exit ${run.status}]`);
    if (find) console.log(`   - ${find.trim()}\n   + ${put.trim()}`);
    for (const name of failing) console.log(`   failed: ${name}`);
  } finally {
    writeFileSync(KIT, original);
  }
}
console.log(`\n${rows.length - 1} mutants: ${caught} caught, ${survived} survived`);
const dirty = spawnSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).stdout.trim();
console.log(`checkout after the last row: ${dirty === '' ? 'clean' : dirty}`);
