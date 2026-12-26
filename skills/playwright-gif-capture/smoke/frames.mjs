// Reading captured media back as frames, so a case asserts on what a capture or an encode actually
// holds: ffmpeg decodes anything it opens (PNG frames, a WebM, a GIF) to pixels, and a GIF's own
// blocks say how many frames it has, how long each shows, and whether it loops. Nothing here
// touches Playwright, so it is tested without a browser.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { join } from 'node:path';

/**
 * One decoded frame. `rgb` is its pixels, three bytes each, row by row.
 * @typedef {{ width: number, height: number, rgb: Buffer, pixel: (x: number, y: number) => number[] }} Frame
 */

/**
 * The ffmpeg to encode and decode with. `ffmpeg-static` is tried first, resolved from `from` the
 * way Node resolves a bare import there, so a case's scratch directory finds it through the run's
 * `node_modules` link: the install the skill documents (`npm i ffmpeg-static`). Without that
 * package, an `ffmpeg` on the PATH is used.
 * @param {string} from the directory to resolve `ffmpeg-static` from
 * @param {Record<string, string | undefined>} [env] the environment whose PATH is searched
 * @returns {{ path: string, version: string }}
 */
export function resolveFfmpeg(from, env = process.env) {
  const candidates = ['ffmpeg'];
  try {
    const packaged = createRequire(join(from, 'resolve.cjs'))('ffmpeg-static');
    if (typeof packaged === 'string') candidates.unshift(packaged);
  } catch {
    // Not installed there; the PATH is still to try.
  }
  for (const path of candidates) {
    const probe = spawnSync(path, ['-version'], { encoding: 'utf8', env });
    if (probe.status === 0) return { path, version: probe.stdout.split('\n')[0] ?? '' };
  }
  throw new Error(
    `no ffmpeg: ffmpeg-static does not resolve from ${from}, and none is on the PATH; ` +
      'run `npm i ffmpeg-static` in the install the run was given',
  );
}

/**
 * Runs ffmpeg and resolves to what it wrote to stdout. A non-zero exit throws with the command
 * and the end of what ffmpeg said, so a recipe whose filter or flag has gone stale fails by name.
 * @param {string} ffmpeg the binary, from `resolveFfmpeg`
 * @param {string[]} args
 * @returns {Buffer}
 */
export function runFfmpeg(ffmpeg, args) {
  const done = spawnSync(ffmpeg, ['-hide_banner', '-nostdin', '-v', 'error', ...args], {
    maxBuffer: 2 ** 30,
  });
  if (done.status === 0) return done.stdout;
  const said = done.error?.message ?? done.stderr.toString().trim().split('\n').slice(-3).join(' ');
  throw new Error(`ffmpeg ${args.join(' ')} failed (exit ${done.status}): ${said}`);
}

/**
 * Wraps `rgb` (three bytes a pixel, row by row) as a frame.
 * @param {number} width
 * @param {number} height
 * @param {Buffer} rgb
 * @returns {Frame}
 */
export function frameOf(width, height, rgb) {
  if (rgb.length !== width * height * 3)
    throw new Error(`a ${width}x${height} frame is ${width * height * 3} bytes, not ${rgb.length}`);
  return {
    width,
    height,
    rgb,
    pixel(x, y) {
      if (
        !Number.isInteger(x) ||
        !Number.isInteger(y) ||
        x < 0 ||
        y < 0 ||
        x >= width ||
        y >= height
      )
        throw new Error(`pixel (${x}, ${y}) is outside the ${width}x${height} frame`);
      const at = (y * width + x) * 3;
      return [rgb.readUInt8(at), rgb.readUInt8(at + 1), rgb.readUInt8(at + 2)];
    },
  };
}

/**
 * The frames in a stream of binary PPM images (`P6`, 8 bits a channel), one after another, which
 * is what ffmpeg writes for `-f image2pipe -c:v ppm`. Each image carries its own size, so nothing
 * about the source has to be assumed.
 * @param {Buffer} stream
 * @returns {Frame[]}
 */
export function parsePpm(stream) {
  const frames = [];
  for (let offset = 0; offset < stream.length; ) {
    const header = /^P6\s+(\d+)\s+(\d+)\s+255\s/.exec(
      stream.toString('latin1', offset, offset + 64),
    );
    if (!header) throw new Error(`no PPM image at byte ${offset} of the decoded stream`);
    const [width, height] = [Number(header[1]), Number(header[2])];
    const start = offset + header[0].length;
    const end = start + width * height * 3;
    if (end > stream.length)
      throw new Error(`the decoded stream ends inside frame ${frames.length}`);
    frames.push(frameOf(width, height, stream.subarray(start, end)));
    offset = end;
  }
  return frames;
}

/**
 * Decodes `input` (ffmpeg arguments up to and including `-i <source>`, then any `-vf` filter) to
 * frames. The source is whatever ffmpeg opens: a `f%04d.png` pattern, a WebM, a GIF.
 * @param {string} ffmpeg the binary, from `resolveFfmpeg`
 * @param {string[]} input
 * @returns {Frame[]}
 */
export function decodeFrames(ffmpeg, input) {
  return parsePpm(runFfmpeg(ffmpeg, [...input, '-f', 'image2pipe', '-c:v', 'ppm', '-']));
}

/**
 * Writes every frame of `source` side by side into one PNG at `out`, eight to a row, each scaled
 * to 240 px wide: the picture eyes need to judge motion, banding, and the wrap of a loop.
 * @param {string} ffmpeg the binary, from `resolveFfmpeg`
 * @param {string} source anything ffmpeg opens; a GIF, usually
 * @param {number} frames how many frames `source` holds
 * @param {string} out
 * @returns {string} `out`
 */
export function contactSheet(ffmpeg, source, frames, out) {
  const tile = `scale=240:-1,tile=8x${Math.ceil(frames / 8)}`;
  runFfmpeg(ffmpeg, ['-y', '-i', source, '-vf', tile, '-frames:v', '1', out]);
  return out;
}

/**
 * Writes frames of `gif` under the same frames of its source into one PNG at `out`, every
 * `every`th frame a column, at the GIF's own size: the picture eyes need to judge what an encode
 * cost. `source` must hold as many frames as the GIF, one for one.
 * @param {string} ffmpeg the binary, from `resolveFfmpeg`
 * @param {object} sheet
 * @param {string[]} sheet.source ffmpeg arguments that name the source the GIF was made from
 * @param {string} sheet.gif
 * @param {number} sheet.width the GIF's width, which the source is scaled to
 * @param {number} sheet.frames how many frames the GIF holds
 * @param {number} sheet.every
 * @param {string} sheet.out
 * @returns {string} `out`
 */
export function comparisonSheet(ffmpeg, { source, gif, width, frames, every, out }) {
  // A GIF's frames carry its own delays and the source's a frame rate, and vstack pairs frames by
  // time, so both are renumbered to one frame a second: frame n of one is stacked on frame n of
  // the other.
  const pairs =
    `[0:v]setpts=N/TB,scale=${width}:-1:flags=lanczos,format=rgb24[source];` +
    `[1:v]setpts=N/TB,format=rgb24[encoded];` +
    `[source][encoded]vstack,select='not(mod(n\\,${every}))',tile=${Math.ceil(frames / every)}x1`;
  runFfmpeg(ffmpeg, ['-y', ...source, '-i', gif, '-filter_complex', pairs, '-frames:v', '1', out]);
  return out;
}

/**
 * A digest of a frame's size and pixels: two frames share one only when they are the same image.
 * @param {Frame} frame
 * @returns {string}
 */
export function fingerprint(frame) {
  return createHash('sha256')
    .update(`${frame.width}x${frame.height}:`)
    .update(frame.rgb)
    .digest('hex');
}

/** The side of the square blocks `difference` averages over, in pixels. */
const BLOCK = 8;
/** How far a block's average colour may be from the reference's, in levels of 255, before it counts as smeared. */
const SMEAR = 8;

/**
 * How far `frame` is from `reference`, which must be the same size. `mean` is the mean difference
 * of a channel, in levels of 255. `smeared` is the share of 8 px blocks whose average colour is
 * more than 8 levels off in some channel. Dither and lossy noise average out inside a block, so
 * they raise `mean` and leave `smeared` near zero; a band of one flat colour, a palette entry
 * that is gone, or a trail left from an earlier frame is wrong over the whole block and counts.
 * Rows and columns past the last whole block are left out of `smeared`.
 * @param {Frame} frame
 * @param {Frame} reference
 * @returns {{ mean: number, smeared: number }}
 */
export function difference(frame, reference) {
  const { width, height, rgb } = frame;
  if (reference.width !== width || reference.height !== height)
    throw new Error(
      `a ${width}x${height} frame cannot be compared with a ${reference.width}x${reference.height} one`,
    );
  // Read by index: a compare walks every byte of every frame, and that is too many checked reads.
  const other = reference.rgb;
  let total = 0;
  for (let at = 0; at < rgb.length; at++) total += Math.abs(rgb[at] - other[at]);

  let [blocks, smeared] = [0, 0];
  for (let top = 0; top + BLOCK <= height; top += BLOCK)
    for (let left = 0; left + BLOCK <= width; left += BLOCK) {
      const off = [0, 0, 0];
      for (let y = top; y < top + BLOCK; y++)
        for (let at = (y * width + left) * 3; at < (y * width + left + BLOCK) * 3; at++)
          off[at % 3] += rgb[at] - other[at];
      blocks += 1;
      if (off.some((sum) => Math.abs(sum) / BLOCK ** 2 > SMEAR)) smeared += 1;
    }
  return { mean: total / rgb.length, smeared: blocks === 0 ? 0 : smeared / blocks };
}

/**
 * Where the pixels `matches` accepts sit in an image: their count and their mean position.
 * `undefined` when no pixel matches. `image` is a frame or a screenshot the run read back; both
 * answer `pixel(x, y)` with the channels in red, green, blue order.
 * @param {{ width: number, height: number, pixel: (x: number, y: number) => number[] }} image
 * @param {(r: number, g: number, b: number) => boolean} matches
 * @returns {{ count: number, x: number, y: number } | undefined}
 */
export function centroid(image, matches) {
  let [count, sumX, sumY] = [0, 0, 0];
  for (let y = 0; y < image.height; y++)
    for (let x = 0; x < image.width; x++) {
      const [r = 0, g = 0, b = 0] = image.pixel(x, y);
      if (!matches(r, g, b)) continue;
      count += 1;
      sumX += x;
      sumY += y;
    }
  return count === 0 ? undefined : { count, x: sumX / count, y: sumY / count };
}

/**
 * What a GIF's own blocks say about how it plays: its size, the entries in its global colour
 * table, each frame's delay in centiseconds (one entry a frame, so the length is the frame count),
 * and `loop`, the NETSCAPE2.0 repeat count. A `loop` of 0 repeats forever; `null` means the file
 * carries no loop block, and such a GIF plays once and stops.
 * @param {Buffer} bytes
 * @returns {{ width: number, height: number, colors: number, delays: number[], loop: number | null }}
 */
export function readGif(bytes) {
  const signature = bytes.toString('latin1', 0, 6);
  if (signature !== 'GIF89a' && signature !== 'GIF87a') throw new Error('not a GIF');
  /** How many bytes the colour table a packed field describes takes; none when its flag is off. */
  const tableBytes = (/** @type {number} */ packed) =>
    packed & 0x80 ? 3 * 2 ** ((packed & 7) + 1) : 0;
  /** Reads the byte at `at`, refusing to run off the end of a cut-short file. */
  const byte = (/** @type {number} */ at) => {
    if (at >= bytes.length) throw new Error(`the GIF ends at byte ${bytes.length}, inside a block`);
    return bytes.readUInt8(at);
  };
  /** The offset just past a run of data sub-blocks and its zero-length terminator. */
  const pastSubBlocks = (/** @type {number} */ at) => {
    let next = at;
    while (byte(next) !== 0) next += byte(next) + 1;
    return next + 1;
  };

  const colors = tableBytes(byte(10)) / 3;
  const delays = [];
  /** @type {number | null} */
  let loop = null;
  let delay = 0;
  for (let offset = 13 + colors * 3; byte(offset) !== 0x3b; ) {
    const marker = byte(offset);
    if (marker === 0x21) {
      const label = byte(offset + 1);
      // A graphic control block sets the delay of the frame that follows it.
      if (label === 0xf9) delay = byte(offset + 4) | (byte(offset + 5) << 8);
      const application = bytes.toString('latin1', offset + 3, offset + 14);
      if (label === 0xff && application === 'NETSCAPE2.0' && byte(offset + 15) === 1)
        loop = byte(offset + 16) | (byte(offset + 17) << 8);
      offset = pastSubBlocks(offset + 2);
    } else if (marker === 0x2c) {
      // An image: its descriptor, a local colour table if it has one, then the compressed pixels.
      offset = pastSubBlocks(offset + 10 + tableBytes(byte(offset + 9)) + 1);
      delays.push(delay);
      delay = 0;
    } else throw new Error(`unreadable GIF block 0x${marker.toString(16)} at byte ${offset}`);
  }
  return { width: bytes.readUInt16LE(6), height: bytes.readUInt16LE(8), colors, delays, loop };
}
