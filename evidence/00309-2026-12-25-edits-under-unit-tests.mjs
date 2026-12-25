// What the unit tests alone (the part of this change the pipeline's gate runs) notice. Each row
// takes a new copy of the committed skills/playwright-harness and skills/playwright-gif-capture
// trees (git archive of HEAD), makes ONE text edit to a helper module, and runs the four test
// files beside the helpers with `bun test`. An edit the tests let through is then run through the
// optimization smoke case in the same copy, to see whether the case notices what the tests did not.
// The checkout it is started from is only read.
//
// usage (from the root of a checkout):
//   node edits-under-unit-tests.mjs <install>/node_modules
import { execSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const install = resolve(process.argv[2]);
const S = 'skills/playwright-gif-capture/smoke/';
const [B, TL, FR, OR] = ['budget.mjs', 'tools.mjs', 'frames.mjs', 'orbit.mjs'].map((n) => S + n);

// [id, what the edit is, file, find, replace]
const rows = [
  ['u00', 'no edit (control)', null],
  ['u01', 'budget: the walk never stops early', B, '    if (fits()) break;\n', ''],
  ['u02', 'budget: a version exactly at the budget is over', B, '.bytes <= budget', '.bytes < budget'],
  ['u03', 'budget: each cut is applied to the start, so cuts do not accumulate', B, 'settings = { ...settings, ...cut.change };', 'settings = { ...start, ...cut.change };'],
  ['u04', 'budget: the walk always says it fits', B, 'return { trail, fits: fits() };', 'return { trail, fits: true };'],
  ['u05', 'budget: duration is cut before dimensions', B, "  { axis: 'dimensions', change: { width: 480 } },\n  { axis: 'duration', change: { seconds: 2 } },", "  { axis: 'duration', change: { seconds: 2 } },\n  { axis: 'dimensions', change: { width: 480 } },"],
  ['u06', 'budget: the walk starts at 640 px', B, '  width: 720,', '  width: 640,'],
  ['u07', 'budget: the fps cut goes to 10', B, "{ axis: 'fps', change: { fps: 12 } }", "{ axis: 'fps', change: { fps: 10 } }"],
  ['u08', 'budget: the lossy cut is dropped from the list', B, "  { axis: 'lossy', change: { lossy: 80 } },\n", ''],
  ['u09', 'budget: describe leaves the lossy pass out', B, 'lossy > 0 ?', 'lossy > 100 ?'],
  ['u10', 'tools: a gifsicle on the PATH is preferred to the package', TL, 'candidates.unshift(packaged);', 'candidates.push(packaged);'],
  ['u11', 'tools: the gifsicle package is read without .default', TL, "('gifsicle').default;", "('gifsicle');"],
  ['u12', 'tools: a tool that exits non-zero for its version probe is accepted', TL, 'if (answer.status === 0) return { path,', 'if (answer.status !== null) return { path,'],
  ['u13', 'tools: the Linux gifski binary is looked for under bin/linux', TL, "join('bin', 'debian', 'gifski')", "join('bin', 'linux', 'gifski')"],
  ['u14', 'tools: the macOS gifski binary is looked for under bin/mac', TL, "join('bin', 'macos', 'gifski')", "join('bin', 'mac', 'gifski')"],
  ['u15', 'tools: the Windows gifski binary is looked for without .exe', TL, "join('bin', 'windows', 'gifski.exe')", "join('bin', 'windows', 'gifski')"],
  ['u16', 'tools: runTool ignores the exit code', TL, '  if (done.status === 0) return command;', '  return command;'],
  ['u17', 'tools: a gifski on the PATH is preferred to the package', TL, 'if (binary) candidates.unshift(join(dirname(manifest), binary));', 'if (binary) candidates.push(join(dirname(manifest), binary));'],
  ['u18', 'tools: magick is probed with --version', TL, "    '-version',", "    '--version',"],
  ['u19', 'frames: a block counts as smeared from 16 levels, not 8', FR, 'const SMEAR = 8;', 'const SMEAR = 16;'],
  ['u20', 'frames: blocks are 16 px, not 8', FR, 'const BLOCK = 8;', 'const BLOCK = 16;'],
  ['u21', 'frames: a block sums absolute differences, so noise no longer averages out', FR, 'off[at % 3] += rgb[at] - other[at];', 'off[at % 3] += Math.abs(rgb[at] - other[at]);'],
  ['u22', 'frames: a block is smeared only when every channel is off', FR, 'if (off.some((sum)', 'if (off.every((sum)'],
  ['u23', 'frames: the mean is taken over pixels, not channel values', FR, 'mean: total / rgb.length,', 'mean: total / (width * height),'],
  ['u24', 'frames: blocks run past the bottom edge', FR, 'for (let top = 0; top + BLOCK <= height; top += BLOCK)', 'for (let top = 0; top < height; top += BLOCK)'],
  ['u25', 'frames: a size mismatch is not refused', FR, 'if (reference.width !== width || reference.height !== height)', 'if (false)'],
  ['u26', 'orbit: a turn may be 5 degrees off its step', OR, 'Math.abs(turn - step) < 0.5', 'Math.abs(turn - step) < 5'],
  ['u27', 'orbit: the wrap from last to first is never read', OR, '(wrap ? pairs : pairs.slice(0, -1))', 'pairs.slice(0, -1)'],
  ['u28', 'orbit: the ball may sit anywhere', OR, 'Math.abs(orbit - ORBIT) < 2', 'Math.abs(orbit - ORBIT) < 2000'],
  ['u29', 'orbit: the ball may be any size', OR, 'Math.abs(area / BALL_AREA - 1) < 0.05', 'Math.abs(area / BALL_AREA - 1) < 50'],
  ['u30', 'orbit: an image with no ball is not refused', OR, 'check(ball, `${label} ${index} holds no ball`);', ''],
];

const head = execSync('git rev-parse HEAD', { encoding: 'utf8' }).trim();
const bun = execSync('bun --version', { encoding: 'utf8' }).trim();
console.log(`head: ${head}; node ${process.version}; bun ${bun}`);

const sh = (cwd, command, args, env) =>
  new Promise((done) => {
    const child = spawn(command, args, { cwd, env: { ...process.env, ...env } });
    let said = '';
    child.stdout.on('data', (chunk) => (said += chunk));
    child.stderr.on('data', (chunk) => (said += chunk));
    child.on('close', (code) => done({ code, said }));
  });

async function run([id, what, file, find, replace]) {
  const copy = mkdtempSync(join(tmpdir(), `unit-241-${id}-`));
  execSync(`git archive HEAD skills/playwright-harness skills/playwright-gif-capture | tar -x -C ${copy}`);
  if (file) {
    const text = readFileSync(join(copy, file), 'utf8');
    if (text.split(find).length !== 2) throw new Error(`${id}: "${find}" is in ${file} ${text.split(find).length - 1} times`);
    writeFileSync(join(copy, file), text.replace(find, () => replace));
  }
  const tests = await sh(copy, 'bun', ['test', 'skills/playwright-gif-capture/smoke'], { CLAUDECODE: '' });
  const summary = tests.said.split('\n').filter((line) => /^\s*\d+ (pass|fail)$/.test(line)).map((line) => line.trim()).join(', ');
  const failing = [...new Set(tests.said.split('\n').filter((line) => line.startsWith('(fail)')).map((line) => line.replace(/ \[[\d.]+ms\]$/, '')))];
  const out = [`\n== ${id} ${what}`];
  if (file) out.push(`   edit ${file}:\n     - ${find.replaceAll('\n', '\n       ')}\n     + ${replace.replaceAll('\n', '\n       ')}`);
  out.push(`   bun test: exit ${tests.code}; ${summary}`, ...failing.slice(0, 3).map((line) => `   | ${line}`));
  if (failing.length > 3) out.push(`   | ... and ${failing.length - 3} more failing tests`);
  let verdict = tests.code === 0 ? 'let through by the tests' : 'noticed by the tests';
  if (file && tests.code === 0) {
    const smoke = await sh(copy, process.execPath, ['skills/playwright-harness/smoke/run.mjs', install, `${S}optimization.case.mjs`], { TMPDIR: copy });
    const lines = smoke.said.replaceAll(`${copy}/`, '').replaceAll(dirname(install), '<install>').split('\n');
    const failed = lines.findIndex((line) => line.startsWith('FAIL'));
    out.push(`   smoke case: exit ${smoke.code}`);
    if (failed >= 0) out.push(...lines.slice(failed + 1, failed + 2).map((line) => `   | ${line.trim().slice(0, 300)}`));
    verdict += smoke.code === 0 ? ', and by the smoke case' : ', noticed by the smoke case';
  }
  out.push(`   ${verdict}`);
  return { id, verdict, out: out.join('\n') };
}

const results = [];
const queue = [...rows];
await Promise.all(
  Array.from({ length: 10 }, async () => {
    for (let row = queue.shift(); row; row = queue.shift()) results.push(await run(row));
  }),
);
results.sort((a, b) => a.id.localeCompare(b.id));
for (const result of results) console.log(result.out);
const edits = results.filter((result) => result.id !== 'u00');
const of = (verdict) => edits.filter((result) => result.verdict === verdict);
console.log(
  `\ntally: ${edits.length} edits; ${of('noticed by the tests').length} noticed by the tests; ` +
    `${of('let through by the tests, noticed by the smoke case').length} let through by the tests and noticed by the smoke case ` +
    `(${of('let through by the tests, noticed by the smoke case').map((r) => r.id).join(', ') || 'none'}); ` +
    `${of('let through by the tests, and by the smoke case').length} let through by both ` +
    `(${of('let through by the tests, and by the smoke case').map((r) => r.id).join(', ') || 'none'})`,
);
