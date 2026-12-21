// What the renderer check decides and what it does not, for a software renderer that goes by a
// name other than the two documented markers. No browser on this host has returned such a string,
// so each row puts one in by a text edit: in a new copy of the committed skills/playwright-harness
// tree (git archive of HEAD) the documented renderer read is made to answer
// "ANGLE (Mesa, softpipe, OpenGL 4.5)" whatever the browser is. The row may add one more edit that
// breaks the draw, the screenshot, or the page. The three shipped WebGL cases then run through the
// copy's own runner against real headless Chromium. The checkout it is started from is only read.
// It needs a host with a GPU, as the cases do.
//
// For each case it prints the verdict line, the first fault line of a failing case, the renderer
// string the case noted, and the discriminator line when the case got that far.
//
// A row states what each case is expected to do, as three letters in the order webgl-default,
// webgl-angle, broken/webgl-software-as-hardware: o for ok, F for FAIL. Unedited, the three end
// o, o, F.
//
// usage (from the root of a checkout): node renderer-check-scope.mjs <install>/node_modules
import { execSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const install = resolve(process.argv[2]);
const S = 'skills/playwright-harness/smoke/';
const W = `${S}webgl.mjs`;
const CASES = [`${S}webgl-default.case.mjs`, `${S}webgl-angle.case.mjs`, `${S}broken/webgl-software-as-hardware.case.mjs`];
const RUNNER = `${S}run.mjs`;

const UNMARKED = 'ANGLE (Mesa, softpipe, OpenGL 4.5)';
const READ = "return x ? g.getParameter(x.UNMASKED_RENDERER_WEBGL) : 'no-debug-renderer-info'; }`;";
const STUB = [W, READ, `return '${UNMARKED}'; }\`;`];
const DRAW = '    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);\n';
const TITLE = '<title>WebGL draw</title>\n';

// [id, expected (default, angle, must-fail), what the edits are, [[file, find, replace], ...]]
const rows = [
  ['S0', 'ooF', 'no edit (control)', []],
  ['S1', 'Foo', `the renderer read always answers "${UNMARKED}"; nothing else is edited`, [STUB]],
  ['S2', 'FFF', 'the same answer, and the rectangle is never drawn', [STUB, [W, DRAW, '']]],
  ['S3', 'FFF', 'the same answer, and one more draw call with a mode that is no mode (both colours still right)', [STUB, [W, DRAW, `${DRAW}    gl.drawArrays(0x9999, 0, 4);\n`]]],
  ['S4', 'FFF', "the same answer, and the canvas is fully transparent on the page (the page's readPixels is still right)", [STUB, [W, 'canvas { display: block }', 'canvas { display: block; opacity: 0 }']]],
  ['S5', 'FFF', 'the same answer, and the page throws an error the case does not declare (the draw is untouched)', [STUB, [W, TITLE, `${TITLE}<script>throw new Error('injected page error');</script>\n`]]],
  ['S6', 'FFF', 'the same answer, and the page logs a console error the case does not declare (the draw is untouched)', [STUB, [W, TITLE, `${TITLE}<script>console.error('injected console error');</script>\n`]]],
];

const head = execSync('git rev-parse HEAD', { encoding: 'utf8' }).trim();
console.log(`head: ${head}; node ${process.version}`);
console.log('cases, in order: webgl-default, webgl-angle, broken/webgl-software-as-hardware');
const other = [];
for (const [id, expected, what, edits] of rows) {
  const copy = mkdtempSync(join(tmpdir(), `renderer-check-${id}-`));
  execSync(`git archive ${head} skills/playwright-harness | tar -x -C ${copy}`);
  console.log(`\n== ${id} (expected ${expected}): ${what} ==`);
  for (const [file, find, put] of edits) {
    const before = readFileSync(join(copy, file), 'utf8');
    const parts = before.split(find);
    if (parts.length !== 2) throw new Error(`${id}: the text to edit occurs ${parts.length - 1} times in ${file}`);
    writeFileSync(join(copy, file), parts.join(put));
    console.log(`   ${file}`);
    for (const line of find.trim().split('\n')) console.log(`   - ${line.trim()}`);
    for (const line of (put.trim() || '(removed)').split('\n')) console.log(`   + ${line.trim()}`);
  }
  const run = spawnSync('timeout', ['-s', 'KILL', '240', 'node', RUNNER, install, ...CASES], { cwd: copy, encoding: 'utf8', env: { ...process.env, TMPDIR: copy } });
  const lines = `${run.stdout}${run.stderr}`.split('\n').map((line) => line.replaceAll(copy, '<copy>').replaceAll(install, '<install>/node_modules'));
  let ended = '';
  lines.forEach((line, at) => {
    const verdict = /^(ok {2}|FAIL) {2}(\S+)/.exec(line);
    if (!verdict) return;
    ended += verdict[1] === 'FAIL' ? 'F' : 'o';
    console.log(`   ${line.replace(/ \(\d+ ms\)/, '').trimEnd()}`);
    // A failing case prints its faults first, directly under the FAIL line.
    if (verdict[1] === 'FAIL') console.log(`      fault: ${(lines[at + 1] ?? '').trim().slice(0, 420)}`);
    for (const next of lines.slice(at + 1)) {
      if (/^(ok {2}|FAIL) {2}|^\d+ cases?:/.test(next)) break;
      if (next.includes('UNMASKED_RENDERER_WEBGL') || /^\s+discriminator: /.test(next)) console.log(`      ${next.trim()}`);
    }
  });
  console.log(`   ${lines.findLast((line) => /^\d+ cases?:/.test(line)) ?? '(no closing line)'} [exit ${run.status}]`);
  const differs = [...expected].some((letter, at) => letter !== ended[at]) || ended.length !== expected.length;
  console.log(`   ended ${ended}${differs ? '   NOT AS EXPECTED' : ''}`);
  if (differs) other.push(`${id} (${what}): expected ${expected}, ended ${ended}`);
  rmSync(copy, { recursive: true, force: true });
}
console.log(`\n${rows.length} rows`);
console.log(other.length === 0 ? 'every row ended as expected' : `rows that did not end as expected:\n  ${other.join('\n  ')}`);
