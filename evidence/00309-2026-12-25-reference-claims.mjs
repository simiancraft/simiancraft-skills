// Measures the three passages this change adds to references/gif-optimization.md, and where the
// case's two reads of "degraded too far" (the smear limit and the ball read) fall on encodes the
// case itself does not make. It works on the files a finished run of the optimization case left
// in its scratch directory, with the checkout's own helpers (the same `difference` and
// `ballAngles` the case gates on), and writes two sheets for eyes.
//
// usage (from the root of a checkout):
//   node reference-claims.mjs <install>/node_modules <scratch>/playwright-gif-capture/smoke/optimization <out dir>
import { spawnSync } from 'node:child_process';
import { mkdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [modules, run, out] = process.argv.slice(2).map((path) => resolve(path));
const load = (name) => import(pathToFileURL(resolve('skills/playwright-gif-capture/smoke', name)).href);
const { decodeFrames, difference, resolveFfmpeg } = await load('frames.mjs');
const { ballAngles } = await load('orbit.mjs');
const { paletteGif } = await load('baseline.mjs');
const { resolveGifsicle, resolveGifski, runTool } = await load('tools.mjs');
mkdirSync(out, { recursive: true });
const ffmpeg = resolveFfmpeg(dirname(modules)).path;
const gifsicle = resolveGifsicle(dirname(modules)).path;
const bytes = (file) => statSync(file).size;
const show = (text) => console.log(text.replaceAll(`${run}/`, '').replaceAll(`${out}/`, '').replaceAll(dirname(modules), '<install>'));
const ff = (args) => {
  const done = spawnSync(ffmpeg, ['-v', 'error', '-y', ...args]);
  if (done.status !== 0) throw new Error(done.stderr.toString());
};

/** The case's read of a GIF against the frames it was made from: bytes, worst mean, worst smear, ball read. */
function read(gif, source) {
  const frames = decodeFrames(ffmpeg, ['-i', gif]);
  const reference = decodeFrames(ffmpeg, [...source, '-vf', `scale=${frames[0].width}:-1:flags=lanczos`]);
  const each = frames.map((frame, index) => difference(frame, reference[index]));
  let ball = 'the ball read accepts every frame';
  try {
    ballAngles(frames, 'frame');
  } catch (error) {
    ball = `the ball read refuses it (${error.message})`;
  }
  const smeared = Math.max(...each.map((one) => one.smeared));
  return (
    `${bytes(gif)} bytes; worst frame ${Math.max(...each.map((one) => one.mean)).toFixed(2)} levels, ` +
    `${(smeared * 100).toFixed(2)}% of blocks smeared (${smeared > 0.05 ? 'over' : 'under'} the 5% limit); ${ball}`
  );
}

show(`node ${process.version}`);

show('\n== 1. "its entry point throws if you require it, so spawn the binary by path"');
const entry = spawnSync(process.execPath, ['-e', "require('gifski')"], { cwd: dirname(modules), encoding: 'utf8' });
show(`node -e "require('gifski')": exit ${entry.status}; ${entry.stderr.split('\n').find((line) => /Error/.test(line))?.trim()}`);
const ski = resolveGifski(dirname(modules));
show(`spawned by path: ${ski.version} (${ski.path})`);
const sicle = spawnSync(process.execPath, ['-e', "console.log(typeof require('gifsicle'), typeof require('gifsicle').default)"], { cwd: dirname(modules), encoding: 'utf8' });
show(`node -e "typeof require('gifsicle'), typeof require('gifsicle').default": ${sicle.stdout.trim()}`);

show('\n== 2. "Do not run a plain -O3 over a --lossy output afterwards: it ... gives most of the saving back"');
const fit = join(run, 'budget/version-5.gif');
const lossy = join(out, 'lossy80.gif');
const again = join(out, 'lossy80-then-o3.gif');
show(`the version the walk stopped on: ${bytes(fit)} bytes`);
show(`${runTool('gifsicle', gifsicle, ['-O3', '--lossy=80', fit, '-o', lossy])}: ${bytes(lossy)} bytes`);
show(`${runTool('gifsicle', gifsicle, ['-O3', lossy, '-o', again])}: ${bytes(again)} bytes`);
const [a, b] = [decodeFrames(ffmpeg, ['-i', lossy]), decodeFrames(ffmpeg, ['-i', again])];
show(`pixels: ${a.every((frame, index) => Buffer.from(frame.rgb).equals(Buffer.from(b[index].rgb))) ? 'the same in every frame' : 'DIFFERENT'}`);
show(`of the ${bytes(fit) - bytes(lossy)} bytes --lossy=80 saved, the plain -O3 gave ${bytes(again) - bytes(lossy)} back (${(((bytes(again) - bytes(lossy)) / (bytes(fit) - bytes(lossy))) * 100).toFixed(1)}%)`);

show('\n== 3. "a glowing ball over a gradient trails faintly at 2% and plainly at 5% ... leave the fuzz off ... or stay at 1%"');
const assembled = join(run, 'magick.gif');
const baseline = ['-framerate', '16', '-i', join(run, 'baseline/frames/f%04d.png')];
show(`magick.gif (no dedupe): ${read(assembled, baseline)}`);
const tiles = [];
const CROP = 'crop=420:340:180:200';
ff([...baseline, '-vf', `select=eq(n\\,16),${CROP}`, '-frames:v', '1', join(out, 'tile-source.png')]);
tiles.push(join(out, 'tile-source.png'));
for (const fuzz of [null, '1%', '2%', '5%']) {
  const gif = join(out, `magick-fuzz-${fuzz ? fuzz.replace('%', '') : 'none'}.gif`);
  const command = runTool('magick', 'magick', [assembled, ...(fuzz ? ['-fuzz', fuzz] : []), '-layers', 'Optimize', gif]);
  show(`${command}: ${read(gif, baseline)}`);
  const tile = gif.replace(/\.gif$/, '.png');
  ff(['-i', gif, '-vf', `select=eq(n\\,16),${CROP}`, '-frames:v', '1', tile]);
  tiles.push(tile);
}
ff([...tiles.flatMap((tile) => ['-i', tile]), '-filter_complex', `hstack=inputs=${tiles.length}`, join(out, 'fuzz-trail-sheet.png')]);
show('fuzz-trail-sheet.png: frame 16, the 420x340 px at (180, 200), left to right: source, no fuzz, 1%, 2%, 5%');

show('\n== 4. where the reads fall: the final GIF\'s frames (480 px, 12 fps, undithered) on fewer colours, then -O3');
const stepped = ['-framerate', '12', '-i', join(run, 'budget/12fps-2s/f%04d.png')];
const ladder = [];
ff([...stepped, '-vf', 'select=eq(n\\,0),scale=480:-1:flags=lanczos', '-frames:v', '1', join(out, 'ladder-source.png')]);
ladder.push(join(out, 'ladder-source.png'));
for (const colors of [128, 64, 32, 16, 8]) {
  const made = join(out, `ladder-${colors}-raw.gif`);
  const gif = join(out, `ladder-${colors}.gif`);
  paletteGif({ ffmpeg, input: stepped, out: made, width: 480, colors, dither: 'none' });
  runTool('gifsicle', gifsicle, ['-O3', made, '-o', gif]);
  show(`${colors} colours, dither none: ${read(gif, stepped)}`);
  const tile = gif.replace(/\.gif$/, '.png');
  ff(['-i', gif, '-vf', 'select=eq(n\\,0)', '-frames:v', '1', tile]);
  ladder.push(tile);
}
ff([...ladder.flatMap((tile) => ['-i', tile]), '-filter_complex', `${ladder.map((_, index) => `[${index}:v]format=rgb24[t${index}]`).join(';')};${ladder.map((_, index) => `[t${index}]`).join('')}xstack=inputs=6:layout=0_0|480_0|960_0|0_270|480_270|960_270`, join(out, 'palette-ladder-sheet.png')]);
show('palette-ladder-sheet.png: frame 0; top row: source, 128, 64 colours; bottom row: 32, 16, 8 colours');

show('\n== 5. where the reads fall: gifsicle --lossy on the 720 px baseline');
for (const level of [80, 120, 160, 200]) {
  const gif = join(out, `baseline-lossy${level}.gif`);
  runTool('gifsicle', gifsicle, ['-O3', `--lossy=${level}`, join(run, 'baseline/baseline.gif'), '-o', gif]);
  show(`-O3 --lossy=${level}: ${read(gif, baseline)}`);
}
