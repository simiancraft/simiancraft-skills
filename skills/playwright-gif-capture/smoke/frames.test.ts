import { afterAll, describe, expect, it } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { centroid, fingerprint, frameOf, parsePpm, readGif, resolveFfmpeg } from './frames.mjs';

const scratch = mkdtempSync(join(tmpdir(), 'pw-gif-frames-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** A `width` by `height` frame painted by `paint`, which answers each pixel's `[r, g, b]`. */
function painted(width: number, height: number, paint: (x: number, y: number) => number[]) {
  const pixels = Array.from({ length: width * height }, (_, at) =>
    paint(at % width, Math.floor(at / width)),
  );
  return frameOf(width, height, Buffer.from(pixels.flat()));
}

describe('resolveFfmpeg', () => {
  /** An executable at `path` that answers `-version` the way ffmpeg does, naming itself `name`. */
  function fakeFfmpeg(path: string, name: string): string {
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, `#!/bin/sh\necho "ffmpeg version ${name}"\necho "built with nothing"\n`);
    chmodSync(path, 0o755);
    return path;
  }

  const onPath = join(scratch, 'bin');
  fakeFfmpeg(join(onPath, 'ffmpeg'), 'from-the-path');
  const nowhere = join(scratch, 'empty-bin');
  mkdirSync(nowhere);

  // An install as `npm i ffmpeg-static` leaves it: the package's export is the binary's path.
  const install = join(scratch, 'install');
  const packaged = fakeFfmpeg(join(install, 'node_modules', 'ffmpeg-static', 'ffmpeg'), 'packaged');
  writeFileSync(
    join(install, 'node_modules', 'ffmpeg-static', 'index.js'),
    `module.exports = ${JSON.stringify(packaged)};\n`,
  );
  const below = join(install, 'some-skill', 'smoke', 'a-case');
  mkdirSync(below, { recursive: true });
  const bare = join(scratch, 'bare');
  mkdirSync(bare);

  it('uses ffmpeg-static when it resolves from a directory below the install', () => {
    expect(resolveFfmpeg(below, { PATH: onPath })).toEqual({
      path: packaged,
      version: 'ffmpeg version packaged',
    });
  });

  it('uses the ffmpeg on the PATH when the package is not installed', () => {
    expect(resolveFfmpeg(bare, { PATH: onPath })).toEqual({
      path: 'ffmpeg',
      version: 'ffmpeg version from-the-path',
    });
  });

  it('refuses, naming the install to make, when there is no ffmpeg either way', () => {
    expect(() => resolveFfmpeg(bare, { PATH: nowhere })).toThrow(
      `no ffmpeg: ffmpeg-static does not resolve from ${bare}, and none is on the PATH`,
    );
  });
});

describe('parsePpm', () => {
  /** A binary PPM image, as ffmpeg writes one to a pipe. */
  const ppm = (width: number, height: number, rgb: number[]) =>
    Buffer.concat([Buffer.from(`P6\n${width} ${height}\n255\n`, 'latin1'), Buffer.from(rgb)]);

  it('reads each image of a stream as a frame of its own size', () => {
    const first = [10, 20, 30, 40, 50, 60];
    // A pixel whose bytes read as whitespace and digits must not be taken for a header.
    const second = [32, 49, 10, 255, 0, 128, 1, 2, 3];
    const frames = parsePpm(Buffer.concat([ppm(2, 1, first), ppm(1, 3, second)]));

    expect(frames.map(({ width, height }) => [width, height])).toEqual([
      [2, 1],
      [1, 3],
    ]);
    expect(frames[0]!.pixel(1, 0)).toEqual([40, 50, 60]);
    expect(frames[1]!.pixel(0, 0)).toEqual([32, 49, 10]);
    expect(frames[1]!.pixel(0, 2)).toEqual([1, 2, 3]);
  });

  it('reads no frames from an empty stream', () => {
    expect(parsePpm(Buffer.alloc(0))).toEqual([]);
  });

  it('refuses a stream cut short, and bytes that are not PPM', () => {
    const whole = ppm(2, 2, new Array(12).fill(7));
    expect(() => parsePpm(whole.subarray(0, whole.length - 1))).toThrow(
      'the decoded stream ends inside frame 0',
    );
    expect(() => parsePpm(Buffer.concat([whole, Buffer.from('GIF89a')]))).toThrow(
      `no PPM image at byte ${whole.length}`,
    );
  });
});

describe('a frame', () => {
  it('refuses pixels that do not fill its size, and a read outside it', () => {
    expect(() => frameOf(2, 2, Buffer.alloc(11))).toThrow('a 2x2 frame is 12 bytes, not 11');
    const frame = frameOf(2, 2, Buffer.alloc(12));
    expect(() => frame.pixel(2, 0)).toThrow('pixel (2, 0) is outside the 2x2 frame');
    expect(() => frame.pixel(0, 0.5)).toThrow('outside the 2x2 frame');
  });

  it('shares a fingerprint only with the same image', () => {
    const one = painted(3, 2, (x, y) => [x, y, 9]);
    expect(fingerprint(one)).toBe(fingerprint(painted(3, 2, (x, y) => [x, y, 9])));
    expect(fingerprint(one)).not.toBe(fingerprint(painted(3, 2, (x, y) => [x, y, 8])));
    // The same bytes laid out as another shape are another image.
    expect(fingerprint(frameOf(2, 3, one.rgb))).not.toBe(fingerprint(one));
  });
});

describe('centroid', () => {
  const isRed = (r: number, g: number, b: number) => r > 200 && g < 50 && b < 50;

  it('finds the count and the mean position of the matching pixels', () => {
    // A 4 by 2 red block whose corner is at (3, 5), on blue.
    const frame = painted(12, 10, (x, y) =>
      x >= 3 && x < 7 && y >= 5 && y < 7 ? [255, 0, 0] : [0, 0, 255],
    );
    expect(centroid(frame, isRed)).toEqual({ count: 8, x: 4.5, y: 5.5 });
  });

  it('is undefined when nothing matches', () => {
    expect(
      centroid(
        painted(4, 4, () => [0, 0, 255]),
        isRed,
      ),
    ).toBeUndefined();
  });

  it('reads an image whose pixels carry an alpha channel, as a screenshot does', () => {
    const screenshot = {
      width: 2,
      height: 1,
      pixel: (x: number) => [x === 1 ? 255 : 0, 0, 0, 255],
    };
    expect(centroid(screenshot, isRed)).toEqual({ count: 1, x: 1, y: 0 });
  });
});

describe('readGif', () => {
  const u16 = (value: number) => [value & 255, value >> 8];
  /** A graphic control block carrying `delay` centiseconds, then a 1 by 1 image. */
  const image = (delay: number | undefined, localColors = 0) => [
    ...(delay === undefined ? [] : [0x21, 0xf9, 4, 0, ...u16(delay), 0, 0]),
    ...[0x2c, ...u16(0), ...u16(0), ...u16(1), ...u16(1)],
    ...(localColors > 0 ? [0x80 | (Math.log2(localColors) - 1)] : [0]),
    ...new Array(localColors * 3).fill(0x2c), // table bytes that read as an image marker
    ...[2, 2, 0x4c, 0x01, 0],
  ];
  const loop = (count: number) => [
    ...[0x21, 0xff, 11, ...Buffer.from('NETSCAPE2.0', 'latin1'), 3, 1, ...u16(count), 0],
  ];
  const comment = [0x21, 0xfe, 3, 0x3b, 0x2c, 0x21, 0];
  /** A 5 by 3 GIF with a four-colour global table and `blocks` before its trailer. */
  const gif = (...blocks: number[][]) =>
    Buffer.from([
      ...Buffer.from('GIF89a', 'latin1'),
      ...u16(5),
      ...u16(3),
      ...[0x81, 0, 0],
      ...new Array(12).fill(0x21), // table bytes that read as an extension marker
      ...blocks.flat(),
      0x3b,
    ]);

  it('reads the size, the colour table, each frame delay, and a loop count of forever', () => {
    expect(readGif(gif(loop(0), image(6), image(7), image(300)))).toEqual({
      width: 5,
      height: 3,
      colors: 4,
      delays: [6, 7, 300],
      loop: 0,
    });
  });

  it('reads a finite loop count, and none when the GIF plays once', () => {
    expect(readGif(gif(loop(3), image(6))).loop).toBe(3);
    expect(readGif(gif(loop(258), image(6))).loop).toBe(258);
    expect(readGif(gif(image(6))).loop).toBeNull();
  });

  it('steps over local colour tables, other extensions, and a frame with no delay block', () => {
    const { delays, loop: count } = readGif(
      gif(comment, image(6, 4), comment, image(undefined), image(9), loop(0)),
    );
    expect(delays).toEqual([6, 0, 9]);
    expect(count).toBe(0);
  });

  it('refuses a file cut short, an unknown block, and bytes that are not a GIF', () => {
    const whole = gif(loop(0), image(6), image(7));
    expect(() => readGif(whole.subarray(0, whole.length - 4))).toThrow('inside a block');
    expect(() => readGif(gif(image(6), [0x99]))).toThrow('unreadable GIF block 0x99 at byte');
    expect(() => readGif(Buffer.from('\x89PNG\r\n\x1a\n'))).toThrow('not a GIF');
  });
});
