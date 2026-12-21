// What the unit tests (the part of this change the pipeline runs) notice. Each row takes a new copy
// of the committed skills/playwright-harness tree (git archive of HEAD), makes ONE text edit in
// smoke/webgl.mjs or in SKILL.md, and runs `bun test skills/playwright-harness/smoke/webgl.test.ts`
// in the copy. No browser is involved. The checkout it is started from is only read.
// v2, for 039958f and later: row U10 finds the sentence as that commit words it, and row U27 is
// new; every other row is as in edits-under-unit-tests.mjs, with its id kept.
// usage (from the root of a checkout): node edits-under-unit-tests-v2.mjs
import { execSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const W = 'skills/playwright-harness/smoke/webgl.mjs';
const SKILL = 'skills/playwright-harness/SKILL.md';
const TEST = 'skills/playwright-harness/smoke/webgl.test.ts';
const MARKERS = "export const SOFTWARE_MARKERS = ['SwiftShader', 'llvmpipe'];";
const ARGS = "export const ANGLE_ARGS = ['--use-gl=angle', '--use-angle=gl', '--ignore-gpu-blocklist'];";
const FIND_MARKER = '  const marker = SOFTWARE_MARKERS.find(';
// [id, what the edit is, file, find, replace]
const rows = [
  ['U0', 'no edit (control)', null],
  ['U1', 'discriminator: SwiftShader is no longer a marker', W, MARKERS, "export const SOFTWARE_MARKERS = ['llvmpipe'];"],
  ['U2', 'discriminator: llvmpipe is no longer a marker', W, MARKERS, "export const SOFTWARE_MARKERS = ['SwiftShader'];"],
  ['U3', 'discriminator: a string that opens "ANGLE (" is called hardware first', W, FIND_MARKER, `  if (named.startsWith('ANGLE (')) return { kind: 'hardware' };\n${FIND_MARKER}`],
  ['U4', 'discriminator: exact letter case only', W, 'named.toLowerCase().includes(each.toLowerCase())', 'named.includes(each)'],
  ['U5', 'discriminator: no-debug-renderer-info counts as a renderer name', W, "if (named === '' || named === NO_RENDERER_INFO) return { kind: 'unnamed' };", "if (named === '') return { kind: 'unnamed' };"],
  ['U6', 'discriminator: an empty string counts as a renderer name', W, "if (named === '' || named === NO_RENDERER_INFO) return { kind: 'unnamed' };", "if (named === NO_RENDERER_INFO) return { kind: 'unnamed' };"],
  ['U7', 'discriminator: white space is not trimmed', W, 'const named = renderer.trim();', 'const named = renderer;'],
  ['U8', 'discriminator: a value that is not a string is not turned away first', W, "  if (typeof renderer !== 'string') return { kind: 'unnamed' };\n", "  if (renderer == null) return { kind: 'hardware' };\n"],
  ['U9', 'requireRenderer never refuses', W, '  if (verdict.kind === kind) return `discriminator: ${found}`;', '  if (verdict.kind === kind || kind) return `discriminator: ${found}`;'],
  ['U10', 'requireRenderer drops the sentence about ANGLE branding', W, "? '; a renderer that holds a documented software marker cannot pass the hardware check, ANGLE branding or not'", "? ''"],
  ['U11', 'requireRenderer does not quote the raw string', W, '`renderer ${JSON.stringify(renderer)} classifies as', '`the renderer classifies as'],
  ['U12', 'drawProblems: tolerance 9', W, 'const TOLERANCE = 8;', 'const TOLERANCE = 9;'],
  ['U13', 'drawProblems: tolerance 7', W, 'const TOLERANCE = 8;', 'const TOLERANCE = 7;'],
  ['U14', 'drawProblems: gl.getError() is not looked at', W, "  if (drawn.glErrors?.length) problems.push(`gl.getError(): ${drawn.glErrors.join(', ')}`);\n", ''],
  ['U15', 'drawProblems: a lost context is not looked at', W, "  if (drawn.lost) problems.push('the context was lost');\n", ''],
  ['U16', 'drawProblems: compile status is not looked at', W, "  if (!drawn.compiled) problems.push('a shader did not compile');\n", ''],
  ['U17', 'drawProblems: link status is not looked at', W, "  if (!drawn.linked) problems.push('the program did not link');\n", ''],
  ['U18', 'drawProblems: alpha is not compared', W, 'const near = [...rgb, 255].every(', 'const near = rgb.every('],
  ['U19', 'drawProblems: the rectangle colour is not compared', W, "  requireColour('rectangle', drawn.rectangle, RECTANGLE);\n", ''],
  ['U20', 'launch: --ignore-gpu-blocklist is left out of the arguments', W, ARGS, "export const ANGLE_ARGS = ['--use-gl=angle', '--use-angle=gl'];"],
  ['U21', 'the renderer read asks for the vendor', W, 'g.getParameter(x.UNMASKED_RENDERER_WEBGL)', 'g.getParameter(x.UNMASKED_VENDOR_WEBGL)'],
  ['U22', 'SKILL.md: the launch line names another backend', SKILL, "'--use-angle=gl'", "'--use-angle=vulkan'"],
  ['U23', 'SKILL.md: llvmpipe is no longer named as a marker', SKILL, '`llvmpipe`', 'llvmpipe (Mesa)'],
  ['U24', 'page: the rectangle is never drawn (the unit tests do not run the page)', W, '    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);\n', ''],
  ['U25', 'page: the canvas is never cleared (the unit tests do not run the page)', W, '    gl.clear(gl.COLOR_BUFFER_BIT);\n', ''],
  ['U26', 'the screenshot reads are removed (the unit tests do not run a case)', W, '  shot.expectPixel(IN_FIELD[0], IN_FIELD[1], FIELD);\n  shot.expectPixel(IN_RECTANGLE[0], IN_RECTANGLE[1], RECTANGLE);\n', ''],
  ['U27', 'requireRenderer says again that no software renderer can pass (the sentence before 039958f)', W, "? '; a renderer that holds a documented software marker cannot pass the hardware check, ANGLE branding or not'", "? '; a software renderer cannot pass the hardware check, ANGLE branding or not'"],
];

const head = execSync('git rev-parse HEAD', { encoding: 'utf8' }).trim();
console.log(`head: ${head}; bun ${execSync('bun --version', { encoding: 'utf8' }).trim()}`);
const survivors = [];
let failed = 0;
for (const [id, what, file, find, put] of rows) {
  const copy = mkdtempSync(join(tmpdir(), `unit-edit-${id}-`));
  execSync(`git archive ${head} skills/playwright-harness | tar -x -C ${copy}`);
  if (file) {
    const before = readFileSync(join(copy, file), 'utf8');
    const parts = before.split(find);
    if (parts.length < 2) throw new Error(`${id}: the text to edit is not in ${file}`);
    if (parts.length > 2 && file !== SKILL) throw new Error(`${id}: the text to edit occurs ${parts.length - 1} times in ${file}`);
    writeFileSync(join(copy, file), parts.join(put));
  }
  const run = spawnSync('timeout', ['-s', 'KILL', '60', 'bun', 'test', TEST], { cwd: copy, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } });
  const out = `${run.stdout}${run.stderr}`;
  const fails = [...new Set([...out.matchAll(/^\(fail\) (.+?)(?: \[[\d.]+ms\])?$/gm)].map((m) => m[1]))];
  const totals = [/^\s*(\d+) pass$/m, /^\s*(\d+) fail$/m].map((re) => re.exec(out)?.[1] ?? '?');
  const ended = run.status === null ? 'never ended (killed at 60 s)' : `${totals[0]} pass, ${totals[1]} fail [exit ${run.status}]`;
  console.log(`\n${id}: ${what}${file ? `   (${file.split('/').pop()})` : ''}\n   ${ended}`);
  for (const name of fails) console.log(`   failed: ${name}`);
  if (file && run.status === 0) survivors.push(`${id} (${what})`);
  if (file && run.status !== 0) failed += 1;
  rmSync(copy, { recursive: true, force: true });
}
console.log(`\n${rows.length - 1} edits: ${failed} made a unit test fail or hang, ${survivors.length} passed every unit test`);
if (survivors.length) console.log(`edits no unit test noticed:\n  ${survivors.join('\n  ')}`);
