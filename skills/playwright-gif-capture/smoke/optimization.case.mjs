// references/gif-optimization.md, run on the baseline the capture case regenerates: the gifsicle
// passes measured against the palette GIF, gifski and ImageMagick encodes of the same frames read
// back, and the target-size workflow walked cut by cut until a byte budget is met. Every GIF is
// judged from what it decodes to: its own loop and delay blocks, the ball's place in each frame,
// and how far each frame is from the frame it was made from. The GIF that fits is then played in
// the browser, and an encode cut too far must be refused by the same read that passes it.

import { copyFileSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  ANIMATION,
  CANVAS,
  captureFrames,
  FPS,
  FRAMES,
  GIF_WIDTH,
  makeBaseline,
  paletteGif,
} from './baseline.mjs';
import { CUTS, describe, fitToBudget, START } from './budget.mjs';
import {
  comparisonSheet,
  decodeFrames,
  difference,
  fingerprint,
  readGif,
  resolveFfmpeg,
} from './frames.mjs';
import { ballAngles, checkEvenlySpaced, turns } from './orbit.mjs';
import { resolveGifsicle, resolveGifski, resolveMagick, runTool } from './tools.mjs';

const PERIOD = FRAMES / FPS; // seconds for one orbit of the fixture
/**
 * The byte budget the walk has to meet. It sits under what the fixture weighs once dimensions,
 * duration, fps, and colours have each been cut, so the walk has to spend the dither as well.
 */
const BUDGET = 185_000;
/**
 * The most of a frame that may be smeared (see `difference`) before the GIF counts as degraded
 * too far. The clean encodes here smear under 2% of their blocks; a palette cut to 8 colours and
 * the trail a 5% ImageMagick fuzz leaves behind the ball both smear over 20%.
 */
const SMEARED = 0.05;
/** The axes the walk must have spent before it fits. */
const AXES = ['dimensions', 'duration', 'fps', 'colours', 'dither'];

function check(holds, message) {
  if (!holds) throw new Error(message);
}

const saved = (from, to) => `${((1 - to / from) * 100).toFixed(1)}% smaller`;
const percent = (share) => `${(share * 100).toFixed(2)}%`;

/**
 * Reads a GIF back: its bytes and blocks, its decoded frames, and the worst any frame is from the
 * frame it was made from. `source` is the ffmpeg arguments naming those frames, one for one.
 */
function readBack(ffmpeg, gif, source) {
  const bytes = readFileSync(gif);
  const blocks = readGif(bytes);
  const frames = decodeFrames(ffmpeg, ['-i', gif]);
  const scale = `scale=${blocks.width}:-1:flags=lanczos`;
  const reference = decodeFrames(ffmpeg, [...source, '-vf', scale]);
  check(
    frames.length === reference.length,
    `${gif} decodes to ${frames.length} frames; it was made from ${reference.length}`,
  );
  const differences = frames.map((frame, index) => difference(frame, reference[index]));
  const mean = Math.max(...differences.map((each) => each.mean));
  const smeared = Math.max(...differences.map((each) => each.smeared));
  const delays = [...new Set(blocks.delays)].sort((a, b) => a - b).join(' and ');
  const shown = blocks.delays.reduce((sum, delay) => sum + delay, 0);
  const summary =
    `${bytes.length} bytes, ${blocks.width}x${blocks.height}, ${frames.length} frames, ` +
    `delays ${delays} cs (${shown} cs in all), loop ${blocks.loop}; against its source the worst ` +
    `frame is ${mean.toFixed(2)} levels off a channel on average, ${percent(smeared)} of its blocks smeared`;
  return { gif, bytes: bytes.length, blocks, frames, reference, shown, mean, smeared, summary };
}

/**
 * Requires a GIF read back to still be the animation: every frame there and different, looping
 * forever, and the ball one equal step on in each frame, the wrap included.
 */
function checkPlays(read, label, frames, note) {
  check(
    read.frames.length === frames && read.blocks.delays.length === frames,
    `${label} holds ${read.blocks.delays.length} frames and decodes to ${read.frames.length}, not ${frames}`,
  );
  check(read.blocks.loop === 0, `${label} has a loop count of ${read.blocks.loop}, not 0`);
  check(
    new Set(read.frames.map(fingerprint)).size === frames,
    `two frames of ${label} are the same image`,
  );
  checkEvenlySpaced(read.frames, `${label} frame`, 360 / frames, note);
}

/** Requires a GIF read back to be close enough to its source that it has not been deep-fried. */
function checkClean(read, label) {
  check(
    read.smeared <= SMEARED,
    `${label} is degraded too far: ${percent(read.smeared)} of a frame's blocks are smeared, over the ${percent(SMEARED)} allowed`,
  );
}

export default {
  context: { viewport: CANVAS },
  timeoutMs: 240_000, // twice the default: two more captures, and well over a dozen GIFs encoded and read back

  async run({ page, serve, screenshot, scratch, note }) {
    const ffmpeg = resolveFfmpeg(scratch);
    const gifsicle = resolveGifsicle(scratch);
    const gifski = resolveGifski(scratch);
    const magick = resolveMagick();
    for (const [name, tool] of Object.entries({ ffmpeg, gifsicle, gifski, magick }))
      note(`${name}: ${tool.version} (${tool.path})`);

    // What the capture case regenerates: one period of frames, and the palette GIF made from them.
    const url = await serve(ANIMATION);
    const baseline = await makeBaseline({
      page,
      url,
      ffmpeg: ffmpeg.path,
      dir: join(scratch, 'baseline'),
    });
    const pngs = readdirSync(baseline.frames.dir)
      .sort()
      .map((name) => join(baseline.frames.dir, name));
    const glob = join(baseline.frames.dir, 'f*.png');
    const initial = readBack(ffmpeg.path, baseline.gif, baseline.input);
    note(`baseline: ${baseline.command}`);
    note(`baseline: ${initial.summary}`);
    checkPlays(initial, 'the baseline', FRAMES, note);
    checkClean(initial, 'the baseline');

    // gifsicle, on the GIF that already exists. -O3 is lossless: fewer bytes, the same pixels.
    const tuned = join(scratch, 'gifsicle');
    const sicle = (name, args) => {
      const out = join(tuned, `${name}.gif`);
      note(`gifsicle: ${runTool('gifsicle', gifsicle.path, [...args, baseline.gif, '-o', out])}`);
      return readBack(ffmpeg.path, out, baseline.input);
    };
    mkdirSync(tuned);
    const lossless = sicle('o3', ['-O3']);
    note(`-O3: ${lossless.summary}; ${saved(initial.bytes, lossless.bytes)} than the baseline`);
    check(
      lossless.bytes < initial.bytes,
      `-O3 wrote ${lossless.bytes} bytes; the baseline is ${initial.bytes}`,
    );
    check(
      lossless.frames.map(fingerprint).join() === initial.frames.map(fingerprint).join(),
      '-O3 changed pixels; it is documented as lossless',
    );
    check(
      lossless.blocks.delays.join() === initial.blocks.delays.join() && lossless.blocks.loop === 0,
      '-O3 changed the frame delays or the loop count',
    );

    // --lossy: a real cut in bytes, and still the same animation, not deep-fried.
    const lossy = sicle('o3-lossy80', ['-O3', '--lossy=80']);
    note(`--lossy=80: ${lossy.summary}; ${saved(lossless.bytes, lossy.bytes)} than -O3 alone`);
    check(
      lossy.bytes < lossless.bytes,
      `--lossy=80 wrote ${lossy.bytes} bytes; -O3 alone wrote ${lossless.bytes}`,
    );
    check(lossy.mean > lossless.mean, '--lossy=80 changed no pixels; it is not lossy');
    checkPlays(lossy, 'the lossy GIF', FRAMES, note);
    checkClean(lossy, 'the lossy GIF');

    // The other two documented gifsicle passes: a palette dropped and a resize, after the fact.
    const fewer = sicle('o3-colors64', ['-O3', '--colors', '64']);
    note(`--colors 64: ${fewer.bytes} bytes, a colour table of ${fewer.blocks.colors}`);
    check(
      fewer.bytes < lossless.bytes && fewer.blocks.colors <= 64,
      `--colors 64 wrote ${fewer.bytes} bytes with a colour table of ${fewer.blocks.colors}`,
    );
    const narrower = sicle('resized-480', ['--resize-width', '480', '-O3']);
    note(`--resize-width 480: ${narrower.bytes} bytes, ${narrower.blocks.width} px wide`);
    check(
      narrower.bytes < lossless.bytes && narrower.blocks.width === 480,
      `--resize-width 480 wrote ${narrower.bytes} bytes, ${narrower.blocks.width} px wide`,
    );

    // gifski: frames in, GIF out, a palette for each frame. A spot-check of the documented command.
    const skiOut = join(scratch, 'gifski.gif');
    const skiArgs = ['-o', skiOut, '--fps', String(FPS), '--width', String(GIF_WIDTH)];
    runTool('gifski', gifski.path, [...skiArgs, '--quality', '90', ...pngs]);
    note(`gifski: gifski ${skiArgs.join(' ')} --quality 90 ${glob}`);
    const ski = readBack(ffmpeg.path, skiOut, baseline.input);
    note(`gifski: ${ski.summary}`);
    checkPlays(ski, 'the gifski GIF', FRAMES, note);
    checkClean(ski, 'the gifski GIF');
    check(ski.blocks.width === GIF_WIDTH, `gifski wrote ${ski.blocks.width} px, not ${GIF_WIDTH}`);
    check(
      Math.abs(ski.shown - PERIOD * 100) <= 1,
      `the gifski GIF plays ${ski.shown} cs; one period at ${FPS} fps is ${PERIOD * 100}`,
    );
    check(
      ski.mean < initial.mean,
      `gifski is ${ski.mean.toFixed(2)} levels off its source and the one-palette baseline ${initial.mean.toFixed(2)}; a palette for each frame is documented as the closer`,
    );

    // ImageMagick: assemble the frames as documented (the delay is in centiseconds, nothing is
    // scaled), then dedupe across frames, without a fuzz and with the documented 5%.
    const assembled = join(scratch, 'magick.gif');
    runTool('magick', magick.path, ['-delay', '6', '-loop', '0', ...pngs, assembled]);
    note(`magick: magick -delay 6 -loop 0 ${glob} ${assembled}`);
    const magicked = readBack(ffmpeg.path, assembled, baseline.input);
    note(`magick: ${magicked.summary}`);
    checkPlays(magicked, 'the ImageMagick GIF', FRAMES, note);
    checkClean(magicked, 'the ImageMagick GIF');
    check(
      magicked.blocks.delays.every((delay) => delay === 6) &&
        magicked.blocks.width === CANVAS.width,
      `the ImageMagick GIF is ${magicked.blocks.width} px wide with delays of ${[...new Set(magicked.blocks.delays)].join(', ')} cs; -delay 6 on ${CANVAS.width} px frames was asked for`,
    );
    const layered = (name, fuzz) => {
      const out = join(scratch, `${name}.gif`);
      const args = [assembled, ...fuzz, '-layers', 'Optimize', out];
      note(`magick: ${runTool('magick', magick.path, args)}`);
      return readBack(ffmpeg.path, out, baseline.input);
    };
    const deduped = layered('magick-optimized', []);
    note(`-layers Optimize: ${deduped.summary}; ${saved(magicked.bytes, deduped.bytes)}`);
    check(
      deduped.bytes < magicked.bytes,
      `-layers Optimize wrote ${deduped.bytes} bytes; the GIF it read is ${magicked.bytes}`,
    );
    checkPlays(deduped, 'the optimized ImageMagick GIF', FRAMES, note);
    checkClean(deduped, 'the optimized ImageMagick GIF');
    // The fixture's ball carries a glow over a gradient, the content the reference says a fuzz is
    // not free on: at 5% the ball leaves a trail of stale glow. The read has to refuse it.
    const fuzzed = layered('magick-fuzz5', ['-fuzz', '5%']);
    note(`-fuzz 5% -layers Optimize: ${fuzzed.summary}; ${saved(deduped.bytes, fuzzed.bytes)}`);
    check(
      fuzzed.bytes < deduped.bytes,
      `-fuzz 5% wrote ${fuzzed.bytes} bytes; without a fuzz it is ${deduped.bytes}`,
    );
    checkPlays(fuzzed, 'the fuzzed ImageMagick GIF', FRAMES, note);
    check(
      fuzzed.smeared > SMEARED,
      `a 5% fuzz smeared ${percent(fuzzed.smeared)} of a frame's blocks on a glow over a gradient; the reference says it leaves a trail there, and the read is meant to refuse one`,
    );

    // The target-size workflow. A cut in duration or fps is a capture of its own: the frames are
    // stepped at the clock the encode will use, so no frame is dropped or doubled.
    const walked = join(scratch, 'budget');
    const captures = new Map([[`${FPS}fps-${PERIOD}s`, baseline.frames]]);
    const framesAt = async (fps, seconds) => {
      const key = `${fps}fps-${seconds}s`;
      if (!captures.has(key))
        captures.set(
          key,
          await captureFrames({ page, url, dir: join(walked, key), fps, frames: fps * seconds }),
        );
      return captures.get(key);
    };
    let made = 0;
    const encode = async (settings) => {
      const { pattern } = await framesAt(settings.fps, settings.seconds);
      const input = ['-framerate', String(settings.fps), '-i', pattern];
      const palette = join(walked, `version-${made++}.gif`);
      const { width, colors, dither } = settings;
      const commands = [
        paletteGif({ ffmpeg: ffmpeg.path, input, out: palette, width, colors, dither }),
      ];
      if (settings.lossy === 0)
        return { gif: palette, input, bytes: statSync(palette).size, commands };
      const gif = palette.replace(/\.gif$/, `-lossy${settings.lossy}.gif`);
      const pass = ['-O3', `--lossy=${settings.lossy}`, palette, '-o', gif];
      commands.push(runTool('gifsicle', gifsicle.path, pass));
      return { gif, input, bytes: statSync(gif).size, commands };
    };
    mkdirSync(walked);
    const { trail, fits } = await fitToBudget({ start: START, cuts: CUTS, budget: BUDGET, encode });
    note(`budget: ${BUDGET} bytes`);
    trail.forEach((version, index) => {
      const before = trail[index - 1];
      const change = before ? `, ${saved(before.bytes, version.bytes)}` : '';
      const verdict = version.bytes <= BUDGET ? 'fits' : 'over';
      note(
        `${version.axis}: ${describe(version.settings)}: ${version.bytes} bytes${change}, ${verdict}`,
      );
      for (const command of version.commands) note(`  ${command}`);
      check(
        !before || version.bytes < before.bytes,
        `the ${version.axis} cut wrote ${version.bytes} bytes; the version before it is ${before?.bytes}`,
      );
    });
    const fit = trail.at(-1);
    check(fits, `the cuts ran out at ${fit.bytes} bytes, over the ${BUDGET} byte budget`);
    const spent = new Set(trail.map((version) => version.axis));
    check(
      AXES.every((axis) => spent.has(axis)),
      `the budget was met at the ${fit.axis} cut, before every one of ${AXES.join(', ')} was spent`,
    );

    // The GIF to ship: the first version that fits, through the free -O3 pass. A version that
    // came out of the lossy pass has had its -O3; a second, plain one would code the lossy pixels
    // exactly and give the bytes back, so that version ships as it is.
    const final = join(walked, 'final.gif');
    if (fit.settings.lossy === 0)
      note(`final: ${runTool('gifsicle', gifsicle.path, ['-O3', fit.gif, '-o', final])}`);
    else copyFileSync(fit.gif, final);
    const shipped = readBack(ffmpeg.path, final, fit.input);
    note(`final: ${shipped.summary}`);
    const unpassed = decodeFrames(ffmpeg.path, ['-i', fit.gif]);
    check(
      shipped.bytes <= fit.bytes &&
        shipped.frames.map(fingerprint).join() === unpassed.map(fingerprint).join(),
      `-O3 turned the ${fit.bytes} byte version that fits into ${shipped.bytes} bytes, or changed its pixels`,
    );

    // Read back: real motion, at the pace asked for, closing its loop, and not deep-fried.
    const { fps, seconds, width } = fit.settings;
    check(seconds === PERIOD, `the final GIF covers ${seconds} s; one period is ${PERIOD} s`);
    checkPlays(shipped, 'the final GIF', fps * seconds, note);
    check(
      shipped.blocks.width === width &&
        Math.abs(shipped.shown - seconds * 100) <= 1 &&
        shipped.blocks.delays.every((delay) => delay >= 6),
      `the final GIF is ${shipped.blocks.width} px wide and plays ${shipped.shown} cs in delays of ${shipped.blocks.delays.join(', ')}; ${width} px and ${seconds * 100} cs were asked for`,
    );
    checkClean(shipped, 'the final GIF');

    // The same read has to refuse an encode cut too far: the final's frames on 8 colours, undithered.
    const fried = join(walked, 'deep-fried.gif');
    const frying = { ...fit.settings, colors: 8, dither: 'none' };
    paletteGif({ ffmpeg: ffmpeg.path, input: fit.input, out: fried, ...frying });
    const control = readBack(ffmpeg.path, fried, fit.input);
    note(`deep-fried control (${describe(frying)}): ${control.summary}`);
    check(
      control.smeared > SMEARED,
      `an 8 colour, undithered encode smeared only ${percent(control.smeared)} of a frame's blocks; the read passes anything`,
    );

    // For eyes: frames of the final GIF under the same frames of its source, at the GIF's size.
    // The sheet is read back too: each column has to be one frame of the source over the same
    // frame of the GIF, or eyes would be comparing two different moments.
    const every = Math.ceil(shipped.frames.length / 3);
    const sheet = comparisonSheet(ffmpeg.path, {
      source: fit.input,
      gif: final,
      width,
      frames: shipped.frames.length,
      every,
      out: join(scratch, 'final-against-source.png'),
    });
    const [tiles] = decodeFrames(ffmpeg.path, ['-i', sheet]);
    const rows = [shipped.reference, shipped.frames];
    for (let index = 0; index < shipped.frames.length; index += every)
      rows.forEach((row, down) => {
        const frame = row[index];
        const [left, top] = [(index / every) * frame.width, down * frame.height];
        for (let y = 0; y < frame.height; y += 5)
          for (let x = 0; x < frame.width; x += 5)
            check(
              tiles.pixel(left + x, top + y).join() === frame.pixel(x, y).join(),
              `the comparison sheet's column ${index / every}, row ${down}, is not frame ${index}`,
            );
      });
    note(
      `comparison sheet (source above, final GIF below; frames ${rows[1].flatMap((_, index) => (index % every === 0 ? [index] : [])).join(', ')}): ${sheet}`,
    );

    // Final playback: the browser plays it. The pivot is still its own near-white, and two reads
    // half a second apart show the ball somewhere else.
    const media = await serve(dirname(final));
    await page.goto(`${media}/final.gif`, { waitUntil: 'load' });
    const first = await screenshot(page.locator('img'), 'final-playing-1');
    await page.waitForTimeout(500);
    const second = await screenshot(page.locator('img'), 'final-playing-2');
    check(
      first.width === width,
      `the browser shows the final GIF ${first.width} px wide, not ${width}`,
    );
    first.expectPixel(
      Math.floor(first.width / 2),
      Math.floor(first.height / 2),
      [240, 240, 240],
      24,
    );
    const [moved] = turns(ballAngles([first, second], 'browser read'), false);
    note(`browser: the ball turned ${moved.toFixed(1)} degrees between two reads 500 ms apart`);
    check(
      Math.abs(moved) > 360 / (fps * seconds) / 2,
      'the final GIF did not move between two reads in the browser',
    );
  },
};
