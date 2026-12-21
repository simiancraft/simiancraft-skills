// Method B, through to a GIF: record a CSS animation the page gives no hook for with
// `recordVideo`, close the context to finalize the WebM, and encode it with the documented palette
// command. The motion is read back from the decoded video and again from the GIF: the block has
// to be found in many places across its track, not merely present.

import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { ANIMATION, FPS, GIF_WIDTH, paletteGif } from './baseline.mjs';
import { centroid, contactSheet, decodeFrames, readGif, resolveFfmpeg } from './frames.mjs';

const SIZE = { width: 960, height: 540 }; // the viewport, and the size the video is recorded at
const RECORD_MS = 2000; // two passes of the fixture's 1 s slide
const BLOCK = 200; // the fixture's block is a 200 px square
const TRAVEL = 600; // and slides this far
/** The block's colour, rgb(255, 200, 0), loosely: video compression and a palette both shift it. */
const isBlock = (r, g, b) => r > 180 && g > 140 && b < 100;

function check(holds, message) {
  if (!holds) throw new Error(message);
}

/**
 * Where the block's centre is, left to right, in each image that shows the whole block, in page
 * pixels. Images from before the page painted show none and are left out.
 */
function blockPositions(images) {
  return images.flatMap((image) => {
    const scale = image.width / SIZE.width;
    const block = centroid(image, isBlock);
    const whole = block && Math.abs(block.count / scale ** 2 / BLOCK ** 2 - 1) < 0.1;
    return whole ? [block.x / scale] : [];
  });
}

/** Requires the block to be seen in many places over most of its track; resolves to a summary. */
function checkMotion(images, label) {
  const places = blockPositions(images);
  const distinct = new Set(places.map((x) => Math.round(x / 10))).size;
  const span = places.length > 0 ? Math.max(...places) - Math.min(...places) : 0;
  const summary = `${label}: ${images.length} frames, the block in ${places.length} of them, at ${distinct} distinct places spanning ${span.toFixed(0)} px of its ${TRAVEL} px track`;
  check(distinct >= 8 && span > TRAVEL * 0.6, `no real motion in the ${summary}`);
  return summary;
}

export default {
  async run({ newContext, serve, screenshot, scratch, note }) {
    const ffmpeg = resolveFfmpeg(scratch);
    note(`ffmpeg: ${ffmpeg.version} (${ffmpeg.path})`);
    const url = await serve(ANIMATION);

    const recording = await newContext({
      viewport: SIZE,
      recordVideo: { dir: join(scratch, 'video'), size: SIZE },
    });
    const page = await recording.newPage();
    await page.goto(`${url}/css.html`, { waitUntil: 'load' });

    // The screenshot gate, on the page being recorded: the backdrop, and one whole block on its row.
    // The block is mid-slide, so its two upright edges may each be a blended column.
    const live = await screenshot(page, 'recorded-page');
    live.expectPixel(10, 10, [16, 24, 72]);
    const block = centroid(live, isBlock);
    note(`recorded-page.png: ${block?.count ?? 0} block pixels, centred on row ${block?.y}`);
    check(
      block && Math.abs(block.count / BLOCK ** 2 - 1) < 0.02 && Math.abs(block.y - 269.5) < 1,
      `the page does not show one ${BLOCK} px block centred on row 269.5`,
    );

    await page.waitForTimeout(RECORD_MS); // record real-time playback
    const webm = await page.video().path();
    const before = existsSync(webm) ? `${statSync(webm).size} bytes` : 'not yet a file';
    await recording.close(); // the video finalizes on context close
    const video = readFileSync(webm);
    note(`video: ${webm}, ${before} before the context closed, ${video.length} bytes after`);
    check(
      video.subarray(0, 4).toString('hex') === '1a45dfa3',
      'the recording is not a WebM: no EBML header',
    );

    // Decoded motion in the finalized video, sampled at the rate the encode will use.
    const frames = decodeFrames(ffmpeg.path, ['-i', webm, '-vf', `fps=${FPS},scale=480:-1`]);
    check(
      frames.length >= (RECORD_MS / 1000) * FPS,
      `the video decodes to ${frames.length} frames at ${FPS} fps; ${RECORD_MS} ms were recorded`,
    );
    note(checkMotion(frames, 'video'));

    // The encode, from a recording: the same palette command with the frame rate set in the chain.
    const out = join(scratch, 'recorded.gif');
    note(
      `encode: ${paletteGif({ ffmpeg: ffmpeg.path, input: ['-i', webm], lead: `fps=${FPS},`, out })}`,
    );
    const bytes = readFileSync(out);
    const gif = readGif(bytes);
    note(
      `gif: ${bytes.length} bytes, ${gif.width}x${gif.height}, ${gif.colors} colours, ${gif.delays.length} frames, ` +
        `delays ${[...new Set(gif.delays)].sort((a, b) => a - b).join(' and ')} cs, loop ${gif.loop}`,
    );
    check(gif.loop === 0, `the GIF's loop count is ${gif.loop}; -loop 0 writes 0, repeat forever`);
    check(
      gif.width === GIF_WIDTH,
      `the GIF is ${gif.width} wide; the encode scales to ${GIF_WIDTH}`,
    );
    const encoded = decodeFrames(ffmpeg.path, ['-i', out]);
    check(
      encoded.length === gif.delays.length && encoded.length >= (RECORD_MS / 1000) * FPS,
      `the GIF decodes to ${encoded.length} frames; its blocks hold ${gif.delays.length}`,
    );
    note(checkMotion(encoded, 'gif'));

    // Every frame of the GIF side by side, for eyes.
    const sheet = join(scratch, 'recorded-frames.png');
    note(`contact sheet: ${contactSheet(ffmpeg.path, out, encoded.length, sheet)}`);
  },
};
