// Method A, through to a GIF: step the fixture's render hook at equal intervals, screenshot each
// step, and encode the frames with the documented palette command. Every claim is read back from
// the media itself: the times the page logged, the ball's place in each decoded frame, the GIF's
// own loop and delay blocks, and the loop playing in the browser. The whole baseline is then made
// a second time and must come out identical.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ANIMATION, CANVAS, FPS, FRAMES, GIF_WIDTH, makeBaseline } from './baseline.mjs';
import {
  centroid,
  contactSheet,
  decodeFrames,
  fingerprint,
  readGif,
  resolveFfmpeg,
} from './frames.mjs';

const STEP = 360 / FRAMES; // degrees the ball travels between two frames
const ORBIT = 180; // the fixture's orbit radius, in canvas pixels
const BALL_AREA = Math.PI * 40 ** 2; // the fixture's ball, in canvas pixels
/** The ball's own colour, rgb(255, 200, 0); its glow never gets this bright. */
const isBall = (r, g, b) => r > 235 && g > 180 && b < 60;

function check(holds, message) {
  if (!holds) throw new Error(message);
}

/**
 * The ball's angle about the image's centre in each image, in degrees, after requiring each image
 * to hold one ball of the size and orbit the fixture draws at this scale.
 */
function ballAngles(images, label) {
  return images.map((image, index) => {
    const scale = image.width / CANVAS.width;
    const ball = centroid(image, isBall);
    check(ball, `${label} ${index} holds no ball`);
    const [dx, dy] = [ball.x - (image.width - 1) / 2, ball.y - (image.height - 1) / 2];
    const [area, orbit] = [ball.count / scale ** 2, Math.hypot(dx, dy) / scale];
    check(
      Math.abs(area / BALL_AREA - 1) < 0.05 && Math.abs(orbit - ORBIT) < 2,
      `${label} ${index}: the ball covers ${area.toFixed(0)} px at ${orbit.toFixed(1)} px from the centre; the fixture draws ${BALL_AREA.toFixed(0)} px at ${ORBIT}`,
    );
    return (Math.atan2(dy, dx) * 180) / Math.PI;
  });
}

/** The turn from each angle to the next, in degrees within (-180, 180]; `wrap` adds last to first. */
function turns(angles, wrap) {
  const pairs = angles.map((angle, index) => [angle, angles[(index + 1) % angles.length]]);
  return (wrap ? pairs : pairs.slice(0, -1)).map(([from, to]) => ((to - from + 540) % 360) - 180);
}

/** Requires every frame-to-frame turn, the wrap from last to first included, to be one `STEP`. */
function checkEvenlySpaced(images, label, note) {
  const steps = turns(ballAngles(images, label), true);
  const [least, most] = [Math.min(...steps), Math.max(...steps)];
  note(
    `${label}s: ${images.length}, the ball turns ${least.toFixed(2)} to ${most.toFixed(2)} degrees between each pair, wrap included (one step is ${STEP})`,
  );
  check(
    steps.every((step) => Math.abs(step - STEP) < 0.5),
    `${label}s are not evenly spaced: turns of ${least.toFixed(2)} to ${most.toFixed(2)} degrees, expected ${STEP}`,
  );
}

export default {
  context: { viewport: CANVAS },

  async run({ page, serve, screenshot, scratch, note }) {
    const ffmpeg = resolveFfmpeg(scratch);
    note(`ffmpeg: ${ffmpeg.version} (${ffmpeg.path})`);
    const url = await serve(ANIMATION);
    const baseline = await makeBaseline({
      page,
      url,
      ffmpeg: ffmpeg.path,
      dir: join(scratch, 'baseline'),
    });

    // The hook: asked once a frame, 1 / FPS apart, for exactly one period.
    const { times } = baseline.frames;
    const period = await page.evaluate(() => window.__period);
    note(`hook: ${times.length} calls, at ${times.slice(0, 4).join(', ')} ... ${times.at(-1)} s`);
    check(FRAMES / FPS === period, `${FRAMES} frames at ${FPS} fps is not the ${period} s period`);
    check(
      times.length === FRAMES && times.every((time, index) => time === index / FPS),
      `the hook was not stepped ${FRAMES} times, ${1 / FPS} s apart: [${times.join(', ')}]`,
    );

    // The frames: all there, all different, and the ball one equal step on in each.
    const frames = decodeFrames(ffmpeg.path, baseline.input);
    const prints = frames.map(fingerprint);
    note(`frames: ${new Set(prints).size} distinct of ${frames.length}, in ${baseline.frames.dir}`);
    check(frames.length === FRAMES, `captured ${frames.length} frames, not ${FRAMES}`);
    check(new Set(prints).size === FRAMES, 'two captured frames are the same image');
    check(
      frames.every((frame) => frame.width === CANVAS.width && frame.height === CANVAS.height),
      `a frame is not the ${CANVAS.width}x${CANVAS.height} canvas`,
    );
    checkEvenlySpaced(frames, 'frame', note);

    // The screenshot gate: a quarter period puts the ball straight below the pivot, on the
    // gradient backdrop, and the same time drawn again is the same image the capture took.
    await page.evaluate((time) => window.__renderAtTime(time), period / 4);
    const quarter = await screenshot(page.locator('#canvas'), 'quarter-period');
    quarter.expectPixel(480, 270 + ORBIT, [255, 200, 0]);
    quarter.expectPixel(480, 270, [240, 240, 240]);
    quarter.expectPixel(660, 270, [78, 29, 108]);
    const captured = frames[FRAMES / 4];
    for (let y = 0; y < quarter.height; y += 9)
      for (let x = 0; x < quarter.width; x += 9)
        check(
          quarter.pixel(x, y).slice(0, 3).join() === captured.pixel(x, y).join(),
          `the hook drew ${period / 4} s differently the second time, at (${x}, ${y})`,
        );

    // The encode: the documented palette command, read back from the GIF's own blocks.
    note(`encode: ${baseline.command}`);
    const bytes = readFileSync(baseline.gif);
    const gif = readGif(bytes);
    const shown = gif.delays.reduce((sum, delay) => sum + delay, 0);
    note(
      `gif: ${bytes.length} bytes, ${gif.width}x${gif.height}, ${gif.colors} colours, ${gif.delays.length} frames, ` +
        `delays ${[...new Set(gif.delays)].sort((a, b) => a - b).join(' and ')} cs (${shown} cs in all), loop ${gif.loop}`,
    );
    check(gif.loop === 0, `the GIF's loop count is ${gif.loop}; -loop 0 writes 0, repeat forever`);
    check(gif.delays.length === FRAMES, `the GIF holds ${gif.delays.length} frames, not ${FRAMES}`);
    check(
      gif.width === GIF_WIDTH,
      `the GIF is ${gif.width} wide; the encode scales to ${GIF_WIDTH}`,
    );
    check(
      Math.abs(shown - period * 100) <= 1 && gif.delays.every((delay) => delay >= 6),
      `the GIF plays ${shown} cs in delays of ${gif.delays.join(', ')}; one period is ${period * 100} cs`,
    );
    const encoded = decodeFrames(ffmpeg.path, ['-i', baseline.gif]);
    check(encoded.length === FRAMES, `the GIF decodes to ${encoded.length} frames, not ${FRAMES}`);
    check(new Set(encoded.map(fingerprint)).size === FRAMES, 'two GIF frames are the same image');
    checkEvenlySpaced(encoded, 'gif frame', note);

    // Every frame of the GIF side by side, for eyes: motion, banding, and the wrap are all visible.
    const sheet = join(scratch, 'baseline-frames.png');
    note(`contact sheet: ${contactSheet(ffmpeg.path, baseline.gif, FRAMES, sheet)}`);

    // Watchable: the browser plays it. Two reads half a second apart show the ball somewhere else.
    const media = await serve(dirname(baseline.gif));
    await page.goto(`${media}/baseline.gif`, { waitUntil: 'load' });
    const first = await screenshot(page.locator('img'), 'loop-playing-1');
    await page.waitForTimeout(500);
    const second = await screenshot(page.locator('img'), 'loop-playing-2');
    const [moved] = turns(ballAngles([first, second], 'browser read'), false);
    note(`browser: the ball turned ${moved.toFixed(1)} degrees between two reads 500 ms apart`);
    check(Math.abs(moved) > STEP / 2, 'the GIF did not move between two reads in the browser');

    // Reproducible: the same call, in another directory, gives the same frames and the same GIF.
    const again = await makeBaseline({
      page,
      url,
      ffmpeg: ffmpeg.path,
      dir: join(scratch, 'again'),
    });
    const reprints = decodeFrames(ffmpeg.path, again.input).map(fingerprint);
    check(reprints.join() === prints.join(), 'a second capture gave different frames');
    check(readFileSync(again.gif).equals(bytes), 'a second encode gave a different GIF');
    note(
      `reproducible: a second capture in ${again.frames.dir} gave the same pixels, frame for frame, and its encode the same GIF, byte for byte`,
    );
  },
};
