// Break-it controls for the WebGL smoke cases. Each row takes a new copy of the committed
// skills/playwright-harness tree (git archive of HEAD), makes the row's text edits in it (to the
// shared draw and discriminator in smoke/webgl.mjs, or to a case), runs the three shipped WebGL
// cases through the copy's own runner against real headless Chromium, and prints what each case
// said. The checkout it is started from is only read. It needs a host with a GPU, as the cases do.
//
// A row states what each case is expected to do after the edit, as three letters in the order
// webgl-default, webgl-angle, broken/webgl-software-as-hardware: o for ok, F for FAIL, and ? for
// "no expectation; observe". Unedited, the three end o, o, F. The tally lists every row where a
// case ended otherwise.
//
// usage (from the root of a checkout):
//   node break-it-controls.mjs <install>/node_modules [group letters, e.g. GC] [row ids, comma separated]
// groups: G the draw and its two read-backs, C the discriminator and the launch
import { execSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const install = resolve(process.argv[2]);
const groups = process.argv[3] && process.argv[3] !== 'all' ? process.argv[3] : 'GC';
const only = process.argv[4] ? process.argv[4].split(',') : null;
const S = 'skills/playwright-harness/smoke/';
const W = `${S}webgl.mjs`;
const DEFAULT = `${S}webgl-default.case.mjs`;
const ANGLE = `${S}webgl-angle.case.mjs`;
const BROKEN = `${S}broken/webgl-software-as-hardware.case.mjs`;
const RUNNER = `${S}run.mjs`;
const CASES = [DEFAULT, ANGLE, BROKEN];

const DRAW = '    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);\n';
const CLEAR = '    gl.clear(gl.COLOR_BUFFER_BIT);\n';
// The page's own report is switched off, so only the screenshot is left to judge the draw.
const NO_REPORT = [W, '  const problems = drawProblems(drawn);', '  const problems = [];'];
const MARKERS = "export const SOFTWARE_MARKERS = ['SwiftShader', 'llvmpipe'];";
const ARGS = "export const ANGLE_ARGS = ['--use-gl=angle', '--use-angle=gl', '--ignore-gpu-blocklist'];";
const READ = "return x ? g.getParameter(x.UNMASKED_RENDERER_WEBGL) : 'no-debug-renderer-info'; }`;";
const FIND_MARKER = '  const marker = SOFTWARE_MARKERS.find(';

// [id, expected (default, angle, broken), what the edit is, [[file, find, replace], ...]]
const rows = [
  ['G0', 'ooF', 'no edit (control)', []],
  ['G1', 'FFF', 'page: the rectangle is never drawn', [[W, DRAW, '']]],
  ['G2', 'FFF', 'page: the canvas is never cleared', [[W, CLEAR, '']]],
  ['G3', 'FFF', 'page: the canvas is cleared to black, not the field colour', [[W, "gl.clearColor(${FIELD.map((value) => `${value} / 255`).join(', ')}, 1);", 'gl.clearColor(0, 0, 0, 1);']]],
  ['G4', 'FFF', 'page: the fragment shader does not compile (out vec3 given a vec4)', [[W, 'precision mediump float; out vec4 colour;', 'precision mediump float; out vec3 colour;']]],
  ['G5', 'FFF', 'page: one more draw call with a mode that is no mode (both colours still right; only gl.getError() can tell)', [[W, DRAW, `${DRAW}    gl.drawArrays(0x9999, 0, 4);\n`]]],
  ['G6', 'FFF', 'page: the context is lost after the draw', [[W, DRAW, `${DRAW}    gl.getExtension('WEBGL_lose_context').loseContext();\n`]]],
  ['G7', 'FFF', 'page: the rectangle is drawn one half-canvas to the right', [[W, 'gl_Position = vec4(at, 0.0, 1.0);', 'gl_Position = vec4(at + vec2(1.0, 0.0), 0.0, 1.0);']]],
  ['G8', 'ooF', 'page: the rectangle is drawn a tenth of its size, still over the pixel read (two reads cannot tell its extent)', [[W, 'gl_Position = vec4(at, 0.0, 1.0);', 'gl_Position = vec4(at * 0.1, 0.0, 1.0);']]],
  ['G9', 'FFF', 'page: the canvas is drawn but fully transparent on the page (the page\'s readPixels is right; only the screenshot can tell)', [[W, 'canvas { display: block }', 'canvas { display: block; opacity: 0 }']]],
  ['G10', 'FFF', 'page: the canvas is 300 wide', [[W, 'width="${CANVAS.width}"', 'width="300"']]],
  ['G11', 'FFF', "page report switched off, and the rectangle is never drawn (the screenshot's turn)", [NO_REPORT, [W, DRAW, '']]],
  ['G12', 'FFF', "page report switched off, and neither clear nor draw happens (the screenshot's turn; the page is magenta)", [NO_REPORT, [W, CLEAR, ''], [W, DRAW, '']]],
  ['G13', 'FFF', 'the screenshot reads are removed, and the rectangle is never drawn (the page report\'s turn)', [[W, '  shot.expectPixel(IN_FIELD[0], IN_FIELD[1], FIELD);\n  shot.expectPixel(IN_RECTANGLE[0], IN_RECTANGLE[1], RECTANGLE);\n', ''], [W, DRAW, '']]],
  ['G14', 'ooF', 'page: the report is made at once, not two frames later', [[W, 'requestAnimationFrame(() => requestAnimationFrame(() => { window.drawn = drawn; }));', '{ window.drawn = drawn; };']]],

  ['C0', 'ooF', 'no edit (control)', []],
  ['C1', 'Foo', 'discriminator: SwiftShader is no longer a marker', [[W, MARKERS, "export const SOFTWARE_MARKERS = ['llvmpipe'];"]]],
  ['C2', 'Foo', 'discriminator: a string that opens "ANGLE (" is called hardware before the markers are looked for', [[W, FIND_MARKER, `  if (named.startsWith('ANGLE (')) return { kind: 'hardware' };\n${FIND_MARKER}`]]],
  ['C3', 'ooF', 'discriminator: the markers are matched in their exact letter case only (both browsers here spell it SwiftShader)', [[W, 'named.toLowerCase().includes(each.toLowerCase())', 'named.includes(each)']]],
  ['C4', 'ooo', 'requireRenderer never refuses (only the must-fail case can tell)', [[W, '  if (verdict.kind === kind) return `discriminator: ${found}`;', '  if (verdict.kind === kind || kind) return `discriminator: ${found}`;']]],
  ['C5', 'oFF', 'webgl-angle asks for software', [[ANGLE, "requireRenderer(renderer, 'hardware')", "requireRenderer(renderer, 'software')"]]],
  ['C6', 'oFF', 'webgl-angle declares no launch arguments', [[ANGLE, '  launch: { args: ANGLE_ARGS },\n', '']]],
  ['C7', 'o?F', 'launch: --use-gl=angle is left out', [[W, ARGS, "export const ANGLE_ARGS = ['--use-angle=gl', '--ignore-gpu-blocklist'];"]]],
  ['C8', 'o?F', 'launch: --use-angle=gl is left out', [[W, ARGS, "export const ANGLE_ARGS = ['--use-gl=angle', '--ignore-gpu-blocklist'];"]]],
  ['C9', 'o?F', 'launch: --ignore-gpu-blocklist is left out', [[W, ARGS, "export const ANGLE_ARGS = ['--use-gl=angle', '--use-angle=gl'];"]]],
  ['C10', 'oFF', 'launch: --disable-gpu is added to the documented arguments', [[W, ARGS, "export const ANGLE_ARGS = ['--use-gl=angle', '--use-angle=gl', '--ignore-gpu-blocklist', '--disable-gpu'];"]]],
  ['C11', 'oFF', 'launch: --use-angle=swiftshader in place of --use-angle=gl', [[W, ARGS, "export const ANGLE_ARGS = ['--use-gl=angle', '--use-angle=swiftshader', '--ignore-gpu-blocklist'];"]]],
  ['C12', 'FFF', 'the renderer read always answers no-debug-renderer-info', [[W, READ, "return 'no-debug-renderer-info'; }`;"]]],
  ['C13', '???', 'the renderer read asks for the vendor, not the renderer (no expectation; what the vendor string does to each case)', [[W, READ, "return x ? g.getParameter(x.UNMASKED_VENDOR_WEBGL) : 'no-debug-renderer-info'; }`;"]]],
];

const head = execSync('git rev-parse HEAD', { encoding: 'utf8' }).trim();
console.log(`head: ${head}; node ${process.version}; groups ${groups}${only ? `; rows ${only}` : ''}`);
console.log('cases, in order: webgl-default, webgl-angle, broken/webgl-software-as-hardware');
const other = [];
const ends = {};
let ran = 0;
for (const [id, expected, what, edits] of rows) {
  if (!groups.includes(id[0]) || (only && !only.includes(id))) continue;
  const copy = mkdtempSync(join(tmpdir(), `break-it-${id}-`));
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
    if (verdict[1] === 'FAIL') console.log(`   ${(lines[at + 1] ?? '').trim().slice(0, 420)}`);
    for (const next of lines.slice(at + 1)) {
      if (/^(ok {2}|FAIL) {2}|^\d+ cases?:/.test(next)) break;
      if (next.includes('UNMASKED_RENDERER_WEBGL')) console.log(`   ${next.trim()}`);
    }
  });
  console.log(`   ${lines.findLast((line) => /^\d+ cases?:/.test(line)) ?? '(no closing line)'} [exit ${run.status}]`);
  const differs = [...expected].some((letter, at) => letter !== '?' && letter !== ended[at]);
  console.log(`   ended ${ended}${differs ? '   NOT AS EXPECTED' : ''}`);
  if (differs) other.push(`${id} (${what}): expected ${expected}, ended ${ended}`);
  ends[ended] = (ends[ended] ?? 0) + 1;
  ran += 1;
  rmSync(copy, { recursive: true, force: true });
}
console.log(`\n${ran} rows; how they ended (webgl-default, webgl-angle, must-fail): ${Object.entries(ends).map(([key, n]) => `${key} x${n}`).join(', ')}`);
console.log(other.length === 0 ? 'every row ended as expected' : `rows that did not end as expected:\n  ${other.join('\n  ')}`);
