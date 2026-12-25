// What the camera cases share: the documented launch flags, the ffmpeg commands that make each
// feed, the page they all open (fixtures/camera), and the reads they take from its screenshots.
// The feed is the only thing that varies from case to case.

import { spawnSync } from 'node:child_process';
import {
  closeSync,
  copyFileSync,
  mkdirSync,
  openSync,
  readSync,
  statSync,
  symlinkSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The segmentation-confidence cutoff the shipped fixtures are documented against. */
export const CUTOFF = 0.75;
/** The flat ground of person-web.png (`#CDD0D4`): whatever is not this colour is the subject. */
export const GROUND = [205, 208, 212];
/** What the page paints wherever the mask says "not a person". */
export const REPLACEMENT = [255, 0, 255];
/** The page's strip: this many frames in time order, each tile this wide. */
export const TILES = 12;
export const TILE_WIDTH = 320;

export const PERSON = fileURLToPath(new URL('../fixtures/person-web.png', import.meta.url));
export const OFFICE = fileURLToPath(new URL('../fixtures/office-empty.png', import.meta.url));
const PAGE = fileURLToPath(new URL('./fixtures/camera/index.html', import.meta.url));
const PACKAGES = 'ffmpeg-static @mediapipe/selfie_segmentation';

/**
 * Where a case's temporary feed goes. Chromium takes the path at launch, before the case has a
 * scratch directory, and opens the file only when the page asks for the camera; so the path is
 * fixed here, per run, and the case writes the file before it opens the page.
 * @param {string} name
 * @returns {string}
 */
export function feedFile(name) {
  return join(tmpdir(), `pw-camera-feed-${process.pid}-${name}.y4m`);
}

/**
 * The launch flags the skill documents: green-ball mode with no `file`, a file-backed feed with one.
 * @param {string} [file]
 * @returns {string[]}
 */
export function cameraFlags(file) {
  return [
    '--use-fake-device-for-media-stream',
    ...(file ? [`--use-file-for-fake-video-capture=${file}`] : []),
    '--use-fake-ui-for-media-stream',
    '--autoplay-policy=no-user-gesture-required',
  ];
}

/**
 * The documented still-fixture command: two seconds of `source` at 15 fps, which Chromium loops.
 * @param {string} source
 * @param {string} out
 * @returns {string[]}
 */
export function stillFeed(source, out) {
  return ['-loop', '1', '-i', source, '-t', '2', '-r', '15', '-pix_fmt', 'yuv420p', out];
}

/**
 * A moving subject from the still fixture: the frame slides sideways over a wider ground of the
 * same colour, 120 px either way and back every two seconds, so the two-second loop has no jump.
 * @param {string} source
 * @param {string} out
 * @returns {string[]}
 */
export function movingFeed(source, out) {
  const ground = GROUND.map((value) => value.toString(16).padStart(2, '0')).join('');
  const slide = `pad=880:480:120:0:color=0x${ground},crop=640:480:x='120+120*sin(PI*t)':y=0`;
  const input = ['-loop', '1', '-framerate', '15', '-i', source];
  return [...input, '-t', '2', '-r', '15', '-vf', slide, '-pix_fmt', 'yuv420p', out];
}

/**
 * A dead feed: the still command with odd dimensions, which the skill warns about. Chromium
 * accepts the file, `getUserMedia` resolves, and no frame ever plays.
 * @param {string} source
 * @param {string} out
 * @returns {string[]}
 */
export function deadFeed(source, out) {
  const still = stillFeed(source, out);
  return [...still.slice(0, -1), '-vf', 'scale=641:481', out];
}

/**
 * What a y4m file holds, from its first line and its size: every frame is the marker `FRAME`,
 * a newline, and one 4:2:0 picture, whose chroma planes round up on an odd dimension.
 * @param {Buffer} head the first bytes of the file, through its header line at least
 * @param {number} bytes the file's size
 * @returns {{ width: number, height: number, fps: number, chroma: string, frames: number }}
 */
export function describeY4m(head, bytes) {
  const end = head.indexOf('\n');
  const header = head.toString('latin1', 0, Math.max(end, 0));
  const field = (/** @type {string} */ tag) => new RegExp(` ${tag}(\\S+)`).exec(header)?.[1] ?? '';
  if (!header.startsWith('YUV4MPEG2 ')) throw new Error('not a y4m file');
  const [width, height] = [Number(field('W')), Number(field('H'))];
  const [rate, scale] = field('F').split(':').map(Number);
  const picture = width * height + 2 * Math.ceil(width / 2) * Math.ceil(height / 2);
  return {
    width,
    height,
    fps: (rate ?? 0) / (scale ?? 1),
    chroma: field('C') || '420jpeg',
    frames: (bytes - end - 1) / ('FRAME\n'.length + picture),
  };
}

/**
 * The two packages the camera cases need beside playwright, resolved through the run's scratch
 * `node_modules` link: the ffmpeg binary, and the MediaPipe package the page loads its model from.
 * @param {string} scratch the case's scratch directory
 * @returns {{ ffmpeg: string, mediapipe: string }}
 */
export function cameraTools(scratch) {
  const installed = createRequire(join(scratch, 'resolve.cjs'));
  try {
    const ffmpeg = installed('ffmpeg-static');
    const mediapipe = dirname(installed.resolve('@mediapipe/selfie_segmentation/package.json'));
    if (typeof ffmpeg !== 'string')
      throw new Error('ffmpeg-static has no binary for this platform');
    return { ffmpeg, mediapipe };
  } catch (error) {
    const why = error instanceof Error ? error.message.split('\n')[0] : String(error);
    throw new Error(
      `the camera cases need more than playwright in the install the run names; ` +
        `run \`npm i ${PACKAGES}\` there (${why})`,
    );
  }
}

/**
 * Runs one feed command and says what it wrote. The feed is the command's last argument.
 * @param {string} ffmpeg
 * @param {string[]} command
 * @returns {string}
 */
export function generateFeed(ffmpeg, command) {
  const out = command.at(-1) ?? '';
  const made = spawnSync(ffmpeg, ['-y', '-v', 'error', ...command], { encoding: 'utf8' });
  if (made.status !== 0)
    throw new Error(`ffmpeg ${command.join(' ')} failed: ${made.error?.message ?? made.stderr}`);
  const { size } = statSync(out);
  const head = Buffer.alloc(256);
  const file = openSync(out, 'r');
  readSync(file, head);
  closeSync(file);
  const { width, height, fps, chroma, frames } = describeY4m(head, size);
  return (
    `ffmpeg ${command.slice(0, -1).join(' ')} -> ${width}x${height} C${chroma}, ` +
    `${frames} frames at ${fps} fps, ${(size / 1e6).toFixed(1)} MB`
  );
}

/**
 * What the page reports about itself once it holds.
 * @typedef {object} Camera
 * @property {string} state
 * @property {string} reason
 * @property {{ mediaTime: number, peak: number, kept: number }[]} frames
 * @property {{ width: number, height: number, frameRate: number }} video
 */

/**
 * Opens the camera page and waits until it holds: the strip is full, so every canvas shows one
 * frame. The page is served from the case's scratch directory beside a link to the installed
 * MediaPipe package, so the model loads from the same origin. A feed that plays no frame never
 * gets there, and that is reported as a dead feed, not as a bare timeout.
 * @param {{ page: any, serve: (dir: string) => Promise<string>, scratch: string }} run
 * @param {string} mediapipe
 * @param {number} [patienceMs]
 * @returns {Promise<Camera>}
 */
export async function openCamera({ page, serve, scratch }, mediapipe, patienceMs = 30_000) {
  const site = join(scratch, 'site');
  mkdirSync(site);
  copyFileSync(PAGE, join(site, 'index.html'));
  symlinkSync(mediapipe, join(site, 'mediapipe'), 'dir');
  const url = await serve(site);
  await page.goto(`${url}/?cutoff=${CUTOFF}`, { waitUntil: 'load' });

  const settled = () => ['held', 'failed'].includes(/** @type {any} */ (globalThis).camera.state);
  const reached = await page
    .waitForFunction(settled, null, { timeout: patienceMs })
    .then(() => true)
    .catch(() => false);
  /** @type {Camera} */
  const camera = await page.evaluate(() => {
    const video = /** @type {any} */ (globalThis).document.getElementById('camera');
    const [track] = video.srcObject?.getVideoTracks() ?? [];
    const { width = 0, height = 0, frameRate = 0 } = track?.getSettings() ?? {};
    return { .../** @type {any} */ (globalThis).camera, video: { width, height, frameRate } };
  });
  if (camera.state === 'failed') throw new Error(`the camera did not start: ${camera.reason}`);
  if (!reached || camera.state !== 'held')
    throw new Error(
      `dead feed: getUserMedia resolved (${camera.video.width}x${camera.video.height}) and the ` +
        `page read ${camera.frames.length} of ${TILES} frames in ${patienceMs} ms`,
    );
  return camera;
}

/**
 * Part of a screenshot as packed RGB, so a read can walk every pixel of it.
 * @typedef {{ width: number, height: number, rgb: Uint8Array }} Picture
 */

/**
 * Cuts a rectangle out of a screenshot the run decoded; the whole screenshot by default.
 * @param {{ width: number, height: number, pixel: (x: number, y: number) => number[] }} shot
 * @param {number} [left]
 * @param {number} [top]
 * @param {number} [width]
 * @param {number} [height]
 * @returns {Picture}
 */
export function region(
  shot,
  left = 0,
  top = 0,
  width = shot.width - left,
  height = shot.height - top,
) {
  const rgb = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      rgb.set(shot.pixel(left + x, top + y).slice(0, 3), (y * width + x) * 3);
  return { width, height, rgb };
}

/**
 * Which pixels match `colour`: 1 where every channel is within `tolerance` of it, 0 elsewhere.
 * @param {Picture} picture
 * @param {number[]} colour
 * @param {number} [tolerance]
 * @returns {Uint8Array}
 */
export function matching({ rgb }, colour, tolerance = 8) {
  const [r = 0, g = 0, b = 0] = colour;
  const match = new Uint8Array(rgb.length / 3);
  for (let at = 0; at < match.length; at++) {
    const [dr, dg, db] = [rgb[at * 3] - r, rgb[at * 3 + 1] - g, rgb[at * 3 + 2] - b];
    match[at] = Math.max(Math.abs(dr), Math.abs(dg), Math.abs(db)) <= tolerance ? 1 : 0;
  }
  return match;
}

/**
 * Which pixels are green: 1 where the green channel leads both red and blue by `lead` or more.
 * @param {Picture} picture
 * @param {number} [lead]
 * @returns {Uint8Array}
 */
export function greenIn({ rgb }, lead = 60) {
  const green = new Uint8Array(rgb.length / 3);
  for (let at = 0; at < green.length; at++)
    green[at] = rgb[at * 3 + 1] - Math.max(rgb[at * 3], rgb[at * 3 + 2]) >= lead ? 1 : 0;
  return green;
}

/**
 * Where two pictures of one size differ: 1 where any channel is more than `tolerance` apart.
 * @param {Picture} one
 * @param {Picture} other
 * @param {number} [tolerance]
 * @returns {Uint8Array}
 */
export function differs(one, other, tolerance = 8) {
  const differ = new Uint8Array(one.rgb.length / 3);
  for (let at = 0; at < one.rgb.length; at++)
    if (Math.abs(one.rgb[at] - other.rgb[at]) > tolerance) differ[Math.floor(at / 3)] = 1;
  return differ;
}

/**
 * How many of a map's pixels are set.
 * @param {Uint8Array} map
 * @returns {number}
 */
export function count(map) {
  let total = 0;
  for (const value of map) total += value;
  return total;
}

/**
 * How far a picture's brightness spreads (the standard deviation of its luma, 0 to 127.5). A
 * frame that never arrived is flat; a real scene is not.
 * @param {Picture} picture
 * @returns {number}
 */
export function spread({ rgb }) {
  const pixels = rgb.length / 3;
  let [sum, squares] = [0, 0];
  for (let at = 0; at < rgb.length; at += 3) {
    const luma = 0.299 * rgb[at] + 0.587 * rgb[at + 1] + 0.114 * rgb[at + 2];
    sum += luma;
    squares += luma * luma;
  }
  return Math.sqrt(Math.max(squares / pixels - (sum / pixels) ** 2, 0));
}

/**
 * One frame's mask read against where the subject is in that same frame, so the read holds
 * whatever the subject's motion. Sizes are in pixels, shares are of the subject.
 * @typedef {object} FrameRead
 * @property {number} subject the subject's area in the feed
 * @property {number} mask the mask's area
 * @property {number} centre the subject's mean x in the feed
 * @property {number} interior the share of the subject's core the mask keeps
 * @property {number} edge the area outside the core where mask and subject disagree, over the subject's area
 */

/**
 * Reads a mask against the subject. The core is every subject pixel with subject `depth` pixels
 * away on all four sides; a hole there is the mask dropping the person. Everything else is edge:
 * mask past the subject, or subject the mask misses near its outline.
 * @param {Uint8Array} subject 1 where the feed shows the subject
 * @param {Uint8Array} mask 1 where the mask says person
 * @param {number} width
 * @param {number} depth
 * @returns {FrameRead}
 */
export function readFrame(subject, mask, width, depth) {
  const height = subject.length / width;
  let [area, kept, sumX, core, coreKept, differ] = [0, 0, 0, 0, 0, 0];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = y * width + x;
      const [isSubject, isMask] = [subject[at] === 1, mask[at] === 1];
      if (isSubject) [area, sumX] = [area + 1, sumX + x];
      if (isMask) kept += 1;
      const deep =
        isSubject &&
        x >= depth &&
        x < width - depth &&
        y >= depth &&
        y < height - depth &&
        subject[at - depth] === 1 &&
        subject[at + depth] === 1 &&
        subject[at - depth * width] === 1 &&
        subject[at + depth * width] === 1;
      if (deep) [core, coreKept] = [core + 1, coreKept + (isMask ? 1 : 0)];
      else if (isSubject !== isMask) differ += 1;
    }
  }
  return {
    subject: area,
    mask: kept,
    centre: area > 0 ? sumX / area : Number.NaN,
    interior: core > 0 ? coreKept / core : 0,
    edge: area > 0 ? differ / area : Number.POSITIVE_INFINITY,
  };
}

/**
 * How many pixels two successive masks differ on once the later one is slid back `slide` pixels,
 * which puts a subject that moved `slide` pixels to the right where it was the frame before. The
 * columns that slide in from outside the picture are not compared: nothing was seen there.
 * @param {Uint8Array} before the earlier frame's mask
 * @param {Uint8Array} after the later frame's mask
 * @param {number} width
 * @param {number} slide how far right the subject moved between the two frames
 * @returns {number}
 */
export function outlineChange(before, after, width, slide) {
  let differ = 0;
  for (let at = 0; at < before.length; at++) {
    const from = (at % width) + slide;
    if (from >= 0 && from < width && before[at] !== after[at + slide]) differ += 1;
  }
  return differ;
}

/**
 * A frame's read as one of a run in time order. `slip` is how much of the mask moved against the
 * subject since the frame before: the area on which the two masks differ once their subjects are
 * laid over one another, over the subject's area. The first frame has none before it and reads 0.
 * @typedef {FrameRead & { slip: number }} RunRead
 */

/**
 * What a run of frames must hold to: the subject travels at least `travel` pixels; every mask
 * keeps `interior` of the core and disagrees on at most `edge`; and from one frame to the next the
 * mask's size changes by at most `flicker`, the edge figure by at most `crawl`, and the mask
 * slips against the subject by at most `slip`.
 * @typedef {{ travel: number, interior: number, edge: number, flicker: number, crawl: number, slip: number }} Limits
 */

/**
 * The limits the moving-subject case holds its run to. Measured on the person fixture and the
 * landscape model with room to spare; they bound a stable mask, not a tuned one. The slip limit
 * sits between what live runs read (under 10%, most of it the half pixel the subject's centre is
 * rounded by) and what a mask drawn two tile pixels left and right on alternate frames reads
 * (over 22%).
 * @type {Limits}
 */
export const MOTION_LIMITS = {
  travel: 20,
  interior: 0.97,
  edge: 0.2,
  flicker: 0.08,
  crawl: 0.08,
  slip: 0.16,
};

/**
 * The reasons a time-ordered run of frame reads is not a stable mask on a moving subject; an
 * empty list is a pass. Each mask is measured against its own frame's subject, so motion alone
 * moves nothing: a flicker is the mask's size jumping between successive frames or its interior
 * opening, and edge crawl is the edge figure wandering between successive frames, or the mask
 * slipping against the subject. The slip is what the edge figure cannot show: an outline that
 * moves from one side of the subject to the other is as wrong after as before.
 * @param {RunRead[]} frames in time order
 * @param {Limits} limits
 * @returns {string[]}
 */
export function motionFaults(frames, limits) {
  const percent = (/** @type {number} */ share) => `${(share * 100).toFixed(1)}%`;
  const faults = [];
  if (frames.some(({ subject }) => subject === 0)) return ['a frame shows no subject at all'];

  const centres = frames.map(({ centre }) => centre);
  const travel = Math.max(...centres) - Math.min(...centres);
  if (travel < limits.travel)
    faults.push(
      `the subject travelled ${travel.toFixed(1)} px; a moving read needs ${limits.travel}`,
    );

  frames.forEach((frame, index) => {
    if (frame.interior < limits.interior)
      faults.push(`frame ${index}: the mask keeps ${percent(frame.interior)} of the interior`);
    if (frame.edge > limits.edge)
      faults.push(
        `frame ${index}: mask and subject disagree on ${percent(frame.edge)} at the edge`,
      );
    const before = frames[index - 1];
    if (!before) return;
    const flicker = Math.abs(frame.mask / frame.subject - before.mask / before.subject);
    if (flicker > limits.flicker)
      faults.push(
        `frames ${index - 1} to ${index}: the mask's size jumps ${percent(flicker)} (flicker)`,
      );
    const crawl = Math.abs(frame.edge - before.edge);
    if (crawl > limits.crawl)
      faults.push(`frames ${index - 1} to ${index}: the edge moves ${percent(crawl)} (edge crawl)`);
    if (frame.slip > limits.slip)
      faults.push(
        `frames ${index - 1} to ${index}: the mask slips over ${percent(frame.slip)} of the subject (edge crawl)`,
      );
  });
  return faults;
}

/**
 * Reads every tile of a strip screenshot: the frame in the tile's upper half says where the
 * subject is, and the mask in its lower half is read against that. Each mask is also compared
 * with the one before it, slid by as far as the subject's centre moved (to the nearest pixel;
 * the feed slides sideways), so what is counted is the mask moving against the subject.
 * @param {{ width: number, height: number, pixel: (x: number, y: number) => number[] }} strip
 * @param {number} depth
 * @returns {RunRead[]}
 */
export function readStrip(strip, depth) {
  const tileHeight = strip.height / 2;
  /** @type {{ mask: Uint8Array, centre: number } | undefined} */
  let before;
  return Array.from({ length: TILES }, (_, tile) => {
    const frame = region(strip, tile * TILE_WIDTH, 0, TILE_WIDTH, tileHeight);
    const stencil = region(strip, tile * TILE_WIDTH, tileHeight, TILE_WIDTH, tileHeight);
    const mask = matching(stencil, [255, 255, 255], 127);
    const read = readFrame(subjectIn(frame), mask, TILE_WIDTH, depth);
    const slide = before ? Math.round(read.centre - before.centre) : 0;
    const moved = before ? outlineChange(before.mask, mask, TILE_WIDTH, slide) : 0;
    before = { mask, centre: read.centre };
    return { ...read, slip: read.subject > 0 ? moved / read.subject : 0 };
  });
}

/**
 * Where a frame of the person fixture shows the subject: everywhere it is not the flat ground.
 * The tolerance is wide because the feed has been through 4:2:0 video and back.
 * @param {Picture} frame
 * @returns {Uint8Array}
 */
export function subjectIn(frame) {
  return matching(frame, GROUND, 24).map((ground) => 1 - ground);
}
