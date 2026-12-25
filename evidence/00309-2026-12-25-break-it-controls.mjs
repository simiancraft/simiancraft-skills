// Break-it controls for the playwright-gif-capture optimization smoke case. Each row takes a new
// copy of the committed skills/playwright-harness and skills/playwright-gif-capture trees (git
// archive of HEAD), makes its text edits in the copy, runs the copy's optimization case through the
// copy's own runner against real headless Chromium, and prints what the run said. The checkout it
// is started from is only read.
//
// A row marked `fail` is an edit the case is expected to report, and the reason it prints has to
// match the row's pattern; a row marked `pass` is one the case is expected to accept; a row marked
// `?` is an observation with no expectation. The tally at the end lists every row whose outcome
// was not the expected one.
//
// usage (from the root of a checkout):
//   node break-it-controls.mjs <install>/node_modules [row ids, comma separated]
// <install> holds playwright, ffmpeg-static, gifsicle, and gifski; `magick` is on the PATH.
import { execSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const install = resolve(process.argv[2]);
const only = process.argv[3] ? process.argv[3].split(',') : null;
const S = 'skills/playwright-gif-capture/smoke/';
const [O, B, BL, FR] = ['optimization.case.mjs', 'budget.mjs', 'baseline.mjs', 'frames.mjs'].map(
  (name) => S + name,
);
const T = 'const t = i / fps; // animation time for this frame (seconds)';
const GOTO = 'await page.goto(`${media}/final.gif`, { waitUntil: \'load\' });';

// [id, expected, reason pattern, what the edit is, edits as [file, find, replace][], options]
const rows = [
  ['C0', 'pass', null, 'no edit (control)', []],

  // The byte budget and the walk.
  ['B1', 'fail', /before every one of/, 'budget 210,000: met at the colours cut, the dither never spent', [[O, 'const BUDGET = 185_000;', 'const BUDGET = 210_000;']]],
  ['B2', 'fail', /the cuts ran out at \d+ bytes/, 'budget 50,000: under what every cut together reaches', [[O, 'const BUDGET = 185_000;', 'const BUDGET = 50_000;']]],
  ['B3', 'pass', null, 'budget 170,000: one rung further, met on the lossy pass', [[O, 'const BUDGET = 185_000;', 'const BUDGET = 170_000;']]],
  ['B4', 'fail', /cut wrote \d+ bytes; the version before it is/, 'the dither cut turns the dither up (sierra2_4a) and so grows the file', [[B, "{ axis: 'dither', change: { dither: 'none' } }", "{ axis: 'dither', change: { dither: 'sierra2_4a' } }"]]],
  ['B5', 'fail', /budget was met at the fps cut, before every one of/, 'the duration cut trims to half a period (1 s): the budget is met two cuts early', [[B, "{ axis: 'duration', change: { seconds: 2 } }", "{ axis: 'duration', change: { seconds: 1 } }"]]],
  ['B6', 'fail', /final GIF covers 1 s; one period is 2 s/, 'the duration cut trims to half a period (1 s), and the budget is 95,000 so every cut is still spent', [[B, "{ axis: 'duration', change: { seconds: 2 } }", "{ axis: 'duration', change: { seconds: 1 } }"], [O, 'const BUDGET = 185_000;', 'const BUDGET = 95_000;']]],

  // Degraded too far.
  ['D1', 'fail', /a 5% fuzz smeared/, 'the smear limit is raised from 5% to 50%', [[O, 'const SMEARED = 0.05;', 'const SMEARED = 0.5;']]],
  ['D2', 'fail', /the read passes anything/, "the deep-fried control is encoded with the final GIF's own settings", [[O, "const frying = { ...fit.settings, colors: 8, dither: 'none' };", 'const frying = { ...fit.settings };']]],
  ['D3', 'fail', /final GIF/, 'the dither cut also drops the palette to 8 colours', [[B, "{ axis: 'dither', change: { dither: 'none' } }", "{ axis: 'dither', change: { dither: 'none', colors: 8 } }"]]],
  ['D4', '?', null, 'the dither cut also drops the palette to 16 colours', [[B, "{ axis: 'dither', change: { dither: 'none' } }", "{ axis: 'dither', change: { dither: 'none', colors: 16 } }"]]],
  ['D5', '?', null, 'the dither cut also drops the palette to 32 colours', [[B, "{ axis: 'dither', change: { dither: 'none' } }", "{ axis: 'dither', change: { dither: 'none', colors: 32 } }"]]],
  ['D6', '?', null, 'the dither cut also drops the palette to 64 colours', [[B, "{ axis: 'dither', change: { dither: 'none' } }", "{ axis: 'dither', change: { dither: 'none', colors: 64 } }"]]],

  // Real motion.
  ['M1', 'fail', /final GIF frames are not evenly spaced/, 'the 12 fps capture steps its clock unevenly (every other frame 10 ms late)', [[BL, T, 'const t = i / fps + (fps === 12 ? (i % 2) * 0.01 : 0);']]],
  ['M2', 'fail', /final GIF frames are not evenly spaced/, 'the 12 fps capture covers 98% of a period: equal steps, a jump at the wrap', [[BL, T, 'const t = fps === 12 ? (i / fps) * 0.98 : i / fps;']]],
  ['M3', 'fail', /did not move between two reads in the browser/, 'the browser is shown a one-frame still of the final GIF', [[O, GOTO, "runTool('gifsicle', gifsicle.path, [final, '#0', '-o', join(walked, 'still.gif')]);\n    await page.goto(`${media}/still.gif`, { waitUntil: 'load' });"]]],
  ['M4', 'fail', /loop count of/, 'the palette encode is told to loop once', [[BL, "'-loop', '0', out]", "'-loop', '1', out]"]]],
  ['M5', 'fail', /decodes to \d+ frames; it was made from \d+/, 'the fps cut is an ffmpeg fps=12 filter over the 16 fps frames, not a capture at 12 fps', [
    [O, 'const { pattern } = await framesAt(settings.fps, settings.seconds);', 'const { pattern } = await framesAt(16, settings.seconds);'],
    [O, "const input = ['-framerate', String(settings.fps), '-i', pattern];", "const input = ['-framerate', '16', '-i', pattern];\n      const lead = settings.fps === 16 ? '' : `fps=${settings.fps},`;"],
    [O, 'paletteGif({ ffmpeg: ffmpeg.path, input, out: palette, width, colors, dither }),', 'paletteGif({ ffmpeg: ffmpeg.path, input, lead, out: palette, width, colors, dither }),'],
  ]],

  // gifsicle.
  ['G1', 'fail', /-O3 changed pixels/, 'the "-O3" pass is given --lossy=20 as well', [[O, "sicle('o3', ['-O3'])", "sicle('o3', ['-O3', '--lossy=20'])"]]],
  ['G2', 'fail', /--lossy=80 wrote \d+ bytes; -O3 alone wrote/, 'the "--lossy=80" pass is run without --lossy', [[O, "sicle('o3-lossy80', ['-O3', '--lossy=80'])", "sicle('o3-lossy80', ['-O3'])"]]],
  ['G3', 'fail', /--colors 64 wrote/, '--colors 256 in place of --colors 64', [[O, "['-O3', '--colors', '64']", "['-O3', '--colors', '256']"]]],
  ['G4', 'fail', /--resize-width 480 wrote/, '--resize-width 720 in place of 480', [[O, "['--resize-width', '480', '-O3']", "['--resize-width', '720', '-O3']"]]],
  ['G5', 'fail', /failed \(exit/, 'a gifsicle flag that does not exist (--lossyness=80)', [[O, "sicle('o3-lossy80', ['-O3', '--lossy=80'])", "sicle('o3-lossy80', ['-O3', '--lossyness=80'])"]]],
  ['G6', '?', null, '--lossy=200 in place of --lossy=80 on the baseline', [[O, "sicle('o3-lossy80', ['-O3', '--lossy=80'])", "sicle('o3-lossy80', ['-O3', '--lossy=200'])"]]],

  // gifski.
  ['K1', 'fail', /the gifski GIF plays/, 'gifski is told --fps 10', [[O, "'--fps', String(FPS), '--width'", "'--fps', '10', '--width'"]]],
  ['K2', 'fail', /gifski wrote \d+ px/, 'gifski is told --width 480', [[O, "'--width', String(GIF_WIDTH)]", "'--width', '480']"]]],
  ['K3', '?', null, 'gifski is told --quality 1', [[O, "'--quality', '90', ...pngs", "'--quality', '1', ...pngs"]]],

  // ImageMagick.
  ['I1', 'fail', /-delay 6 on/, 'magick is told -delay 10', [[O, "['-delay', '6', '-loop', '0', ...pngs, assembled]", "['-delay', '10', '-loop', '0', ...pngs, assembled]"]]],
  ['I2', 'fail', /-fuzz 5% wrote/, 'the fuzz pass is run with -fuzz 0%', [[O, "layered('magick-fuzz5', ['-fuzz', '5%'])", "layered('magick-fuzz5', ['-fuzz', '0%'])"]]],
  ['I3', '?', null, 'the fuzz pass is run with -fuzz 2%', [[O, "layered('magick-fuzz5', ['-fuzz', '5%'])", "layered('magick-fuzz5', ['-fuzz', '2%'])"]]],
  ['I4', '?', null, 'the fuzz pass is run with -fuzz 1%', [[O, "layered('magick-fuzz5', ['-fuzz', '5%'])", "layered('magick-fuzz5', ['-fuzz', '1%'])"]]],

  // The comparison sheet.
  ['S1', 'fail', /comparison sheet's column/, 'the sheet pairs frames by their own timestamps (both setpts=N/TB removed)', [
    [FR, '`[0:v]setpts=N/TB,scale=', '`[0:v]scale='],
    [FR, '`[1:v]setpts=N/TB,format=rgb24[encoded];`', '`[1:v]format=rgb24[encoded];`'],
  ]],
  ['S2', 'fail', /comparison sheet's column/, 'the sheet stacks the GIF above the source', [[FR, '`[source][encoded]vstack,', '`[encoded][source]vstack,']]],

  // The tools.
  ['T1', 'fail', /npm i gifsicle/, 'an install with playwright and ffmpeg-static only', [], { packages: ['playwright', 'playwright-core', 'ffmpeg-static'] }],
  ['T2', 'fail', /npm i gifski/, 'an install without the gifski package', [], { without: ['gifski'] }],
  ['T3', 'fail', /no magick on the PATH/, 'a PATH that holds node and python3 only', [], { barePath: true }],
  ['T4', 'pass', null, 'an install without ffmpeg-static, so the ffmpeg on the PATH encodes', [], { without: ['ffmpeg-static'] }],
  ['T5', 'pass', null, 'an install without the gifsicle and gifski packages, and both binaries on the PATH', [], { without: ['gifsicle', 'gifski'], pathTools: true }],
];

const head = execSync('git rev-parse HEAD', { encoding: 'utf8' }).trim();
console.log(`head: ${head}; node ${process.version}; ${only ? `rows ${only}` : 'all rows'}`);

function prepare([id, , , , edits, options = {}]) {
  const copy = mkdtempSync(join(tmpdir(), `break-241-${id}-`));
  execSync(`git archive HEAD skills/playwright-harness skills/playwright-gif-capture | tar -x -C ${copy}`);
  for (const [file, find, replace] of edits) {
    const path = join(copy, file);
    const text = readFileSync(path, 'utf8');
    if (text.split(find).length !== 2) throw new Error(`${id}: "${find}" is in ${file} ${text.split(find).length - 1} times`);
    writeFileSync(path, text.replace(find, () => replace));
  }
  let modules = install;
  if (options.packages || options.without) {
    modules = join(copy, 'install', 'node_modules');
    mkdirSync(modules, { recursive: true });
    const names = options.packages ?? execSync(`ls ${install}`, { encoding: 'utf8' }).trim().split('\n');
    for (const name of names)
      if (!options.without?.includes(name)) symlinkSync(join(install, name), join(modules, name));
  }
  const env = { ...process.env, TMPDIR: copy };
  if (options.barePath) {
    const bin = join(copy, 'bin');
    mkdirSync(bin);
    for (const tool of ['node', 'python3'])
      symlinkSync(execSync(`command -v ${tool}`, { encoding: 'utf8', shell: '/bin/bash' }).trim(), join(bin, tool));
    env.PATH = bin;
  }
  if (options.pathTools) {
    const bin = join(copy, 'bin');
    mkdirSync(bin);
    symlinkSync(join(install, 'gifsicle', 'vendor', 'gifsicle'), join(bin, 'gifsicle'));
    symlinkSync(join(install, 'gifski', 'bin', 'debian', 'gifski'), join(bin, 'gifski'));
    env.PATH = `${bin}:${process.env.PATH}`;
  }
  return { copy, modules, env };
}

function run(row) {
  const [id, expected, pattern, what, edits] = row;
  const { copy, modules, env } = prepare(row);
  const started = Date.now();
  return new Promise((done) => {
    const child = spawn(process.execPath, ['skills/playwright-harness/smoke/run.mjs', modules, O], { cwd: copy, env });
    let said = '';
    child.stdout.on('data', (chunk) => (said += chunk));
    child.stderr.on('data', (chunk) => (said += chunk));
    child.on('close', (code) => {
      const text = said.replaceAll(`${copy}/`, '').replaceAll(dirname(install), '<install>');
      const lines = text.split('\n');
      const failed = lines.findIndex((line) => line.startsWith('FAIL'));
      // What to print: for a failure, the FAIL line and its reasons; for a pass, the lines that
      // carry the figures a reader compares between rows.
      const keep =
        failed >= 0
          ? lines.slice(failed, failed + 4).filter((line) => !/^\s+(ffmpeg|gifsicle|gifski|magick): /.test(line))
          : lines.filter((line) => /^ok |^\s+(final|-fuzz|--lossy=80|gifski|deep-fried control|browser|ffmpeg): |^\s+(dither|lossy): |^\s+gifsicle: LCDF/.test(line));
      const outcome = code === 0 ? 'pass' : 'fail';
      const reasonHolds = outcome !== 'fail' || !pattern || pattern.test(text);
      const verdict = expected === '?' ? 'observed' : outcome === expected && reasonHolds ? 'as expected' : 'NOT AS EXPECTED';
      const out = [
        `\n== ${id} [expected ${expected}${pattern ? `, reason ${pattern}` : ''}] ${what}`,
        ...edits.map(([file, find, replace]) => `   edit ${file}:\n     - ${find.replaceAll('\n', '\n       ')}\n     + ${replace.replaceAll('\n', '\n       ')}`),
        ...keep.map((line) => `   | ${line.length > 420 ? `${line.slice(0, 420)} ...` : line}`),
        `   exit ${code} in ${((Date.now() - started) / 1000).toFixed(0)} s: ${outcome}, ${verdict}`,
      ];
      done({ id, expected, outcome, verdict, out: out.join('\n') });
    });
  });
}

const wanted = rows.filter(([id]) => !only || only.includes(id));
const results = [];
const queue = [...wanted];
await Promise.all(
  Array.from({ length: 12 }, async () => {
    for (let row = queue.shift(); row; row = queue.shift()) results.push(await run(row));
  }),
);
results.sort((a, b) => wanted.findIndex(([id]) => id === a.id) - wanted.findIndex(([id]) => id === b.id));
for (const result of results) console.log(result.out);
const count = (verdict) => results.filter((result) => result.verdict === verdict).length;
console.log(
  `\ntally: ${results.length} rows; ${count('as expected')} as expected ` +
    `(${results.filter((r) => r.verdict === 'as expected' && r.expected === 'fail').length} must-fail, ` +
    `${results.filter((r) => r.verdict === 'as expected' && r.expected === 'pass').length} must-pass), ` +
    `${count('observed')} observed, ${count('NOT AS EXPECTED')} not as expected` +
    (count('NOT AS EXPECTED') ? `: ${results.filter((r) => r.verdict === 'NOT AS EXPECTED').map((r) => r.id).join(', ')}` : ''),
);
