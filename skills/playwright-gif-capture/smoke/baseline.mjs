// The baseline media: one period of the animation fixture captured frame by frame (method A in
// SKILL.md) and encoded with the documented palette command. `makeBaseline` regenerates both from
// nothing, in whatever directory it is given, so any case that needs frames and a GIF to work on
// (an optimization pass, a size budget) makes its own copy in its own scratch space.

import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runFfmpeg } from './frames.mjs';

/** The fixture directory to serve: `index.html` has the render hook, `css.html` has none. */
export const ANIMATION = fileURLToPath(new URL('./fixtures/animation', import.meta.url));
/** The capture clock, and the encode's frame rate; the two must match or ffmpeg drops frames. */
export const FPS = 16;
/** One period of the fixture (2 s) at `FPS`, so the last frame flows into the first. */
export const FRAMES = 32;
/** The fixture canvas, and the viewport that shows all of it. */
export const CANVAS = { width: 960, height: 540 };
/** The width the documented encode scales to; the height follows the source's shape. */
export const GIF_WIDTH = 720;

// The second half of the documented `-vf` chain: build one palette from the frames, then map
// every frame onto it with an ordered dither.
const PALETTE =
  'split[a][b];[a]palettegen=max_colors=256:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=5';

/**
 * Method A: step the page's render hook one frame at a time, `1 / FPS` apart, and screenshot the
 * canvas after each step. Resolves to where the frames are and the times the page logged.
 * @param {object} capture
 * @param {import('playwright').Page} capture.page
 * @param {string} capture.url the base URL `ANIMATION` is served at
 * @param {string} capture.dir where the frames go; made if missing
 * @returns {Promise<{ dir: string, pattern: string, times: number[] }>}
 */
export async function captureFrames({ page, url, dir }) {
  mkdirSync(dir, { recursive: true });
  await page.setViewportSize(CANVAS);
  await page.goto(`${url}/`, { waitUntil: 'load' });
  const target = page.locator('#canvas');

  for (let i = 0; i < FRAMES; i++) {
    const t = i / FPS; // animation time for this frame (seconds)
    await page.evaluate((t) => window.__renderAtTime?.(t), t);
    await page.waitForTimeout(30); // let the draw land
    await target.screenshot({ path: join(dir, `f${String(i).padStart(4, '0')}.png`) });
  }
  const times = await page.evaluate(() => window.__renderLog);
  return { dir, pattern: join(dir, 'f%04d.png'), times };
}

/**
 * The documented encode: scale, generate a palette, apply it, loop forever. `input` is the ffmpeg
 * arguments that name the source (`-framerate 16 -i <frames>` for method A, `-i <webm>` for method
 * B); `lead` is any filter that goes ahead of the scale (`fps=16,` for a recording). Resolves to
 * the command as a line of text, for a run's notes.
 * @param {object} encode
 * @param {string} encode.ffmpeg the binary, from `resolveFfmpeg`
 * @param {string[]} encode.input
 * @param {string} [encode.lead]
 * @param {string} encode.out the GIF to write
 * @returns {string}
 */
export function paletteGif({ ffmpeg, input, lead = '', out }) {
  const filter = `${lead}scale=${GIF_WIDTH}:-1:flags=lanczos,${PALETTE}`;
  runFfmpeg(ffmpeg, ['-y', ...input, '-vf', filter, '-loop', '0', out]);
  return `ffmpeg -y ${input.join(' ')} -vf "${filter}" -loop 0 ${out}`;
}

/**
 * Captures the fixture's one period into `<dir>/frames` and encodes `<dir>/baseline.gif` from it.
 * The same call gives the same frames and the same GIF every time.
 * @param {object} baseline
 * @param {import('playwright').Page} baseline.page
 * @param {string} baseline.url the base URL `ANIMATION` is served at
 * @param {string} baseline.ffmpeg the binary, from `resolveFfmpeg`
 * @param {string} baseline.dir
 * @returns {Promise<{ frames: { dir: string, pattern: string, times: number[] }, input: string[], gif: string, command: string }>}
 */
export async function makeBaseline({ page, url, ffmpeg, dir }) {
  const frames = await captureFrames({ page, url, dir: join(dir, 'frames') });
  const input = ['-framerate', String(FPS), '-i', frames.pattern];
  const gif = join(dir, 'baseline.gif');
  return { frames, input, gif, command: paletteGif({ ffmpeg, input, out: gif }) };
}
