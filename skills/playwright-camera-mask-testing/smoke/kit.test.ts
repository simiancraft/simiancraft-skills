import { afterAll, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decodePng } from '../../playwright-harness/smoke/kit.mjs';
import {
  cameraFlags,
  cameraTools,
  count,
  deadFeed,
  describeY4m,
  differs,
  feedFile,
  GROUND,
  greenIn,
  MOTION_LIMITS,
  matching,
  motionFaults,
  movingFeed,
  outlineChange,
  type Picture,
  type RunRead,
  readFrame,
  readStrip,
  region,
  spread,
  stillFeed,
  subjectIn,
  TILE_WIDTH,
  TILES,
} from './kit.mjs';

const scratch = mkdtempSync(join(tmpdir(), 'pw-camera-kit-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** A picture of `width` by `height` whose pixel at (x, y) is `paint(x, y)`. */
function picture(
  width: number,
  height: number,
  paint: (x: number, y: number) => number[],
): Picture {
  const rgb = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) rgb.set(paint(x, y), (y * width + x) * 3);
  return { width, height, rgb };
}

/** A map of `width` by `height` set inside the rectangle from (left, top) to (right, bottom). */
function box(width: number, height: number, [left, top, right, bottom]: number[]): Uint8Array {
  return Uint8Array.from({ length: width * height }, (_, at) => {
    const [x, y] = [at % width, Math.floor(at / width)];
    return x >= left! && x < right! && y >= top! && y < bottom! ? 1 : 0;
  });
}

describe('the camera launch flags', () => {
  it('are the three documented flags in green-ball mode', () => {
    expect(cameraFlags()).toEqual([
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      '--autoplay-policy=no-user-gesture-required',
    ]);
  });

  it('add the capture file beside the fake device for a file-backed feed', () => {
    const flags = cameraFlags('/tmp/person-web.y4m');
    expect(flags).toContain('--use-fake-device-for-media-stream');
    expect(flags).toContain('--use-file-for-fake-video-capture=/tmp/person-web.y4m');
    expect(flags).toHaveLength(4);
  });

  it('name a feed file per run and per feed', () => {
    expect(feedFile('person')).toBe(join(tmpdir(), `pw-camera-feed-${process.pid}-person.y4m`));
    expect(feedFile('person')).not.toBe(feedFile('empty-scene'));
  });
});

describe('the feed commands', () => {
  it('make a still feed with the documented command', () => {
    expect(stillFeed('fixtures/person-web.png', '/tmp/person-web.y4m').join(' ')).toBe(
      '-loop 1 -i fixtures/person-web.png -t 2 -r 15 -pix_fmt yuv420p /tmp/person-web.y4m',
    );
  });

  it('make a moving feed that slides the frame over ground of the fixture colour', () => {
    const command = movingFeed('person-web.png', 'moving.y4m');
    const filter = command[command.indexOf('-vf') + 1]!;
    expect(filter).toContain('pad=880:480:120:0:color=0xcdd0d4');
    expect(filter).toContain("crop=640:480:x='120+120*sin(PI*t)':y=0");
    expect(command.slice(-3)).toEqual(['-pix_fmt', 'yuv420p', 'moving.y4m']);
  });

  it('make a dead feed by giving the still command odd dimensions', () => {
    const command = deadFeed('person-web.png', 'dead.y4m');
    expect(command.join(' ')).toContain('-pix_fmt yuv420p -vf scale=641:481 dead.y4m');
  });
});

describe('describeY4m', () => {
  const header = 'YUV4MPEG2 W640 H480 F15:1 Ip A1:1 C420jpeg XYSCSS=420JPEG\n';

  it('reads the size, rate, and chroma, and counts the frames from the file size', () => {
    const bytes = header.length + 30 * ('FRAME\n'.length + 640 * 480 * 1.5);
    expect(describeY4m(Buffer.from(header), bytes)).toEqual({
      width: 640,
      height: 480,
      fps: 15,
      chroma: '420jpeg',
      frames: 30,
    });
  });

  it('counts whole frames at odd dimensions, where the chroma planes round up', () => {
    const odd = 'YUV4MPEG2 W641 H481 F15:1 Ip A1:1 C420jpeg\n';
    const bytes = odd.length + 30 * ('FRAME\n'.length + 641 * 481 + 2 * 321 * 241);
    expect(describeY4m(Buffer.from(odd), bytes).frames).toBe(30);
  });

  it('refuses a file that is not y4m', () => {
    expect(() => describeY4m(Buffer.from('RIFF....AVI \n'), 100)).toThrow('not a y4m file');
  });
});

describe('cameraTools', () => {
  it('names the packages to install when the scratch link does not hold them', () => {
    const bare = join(scratch, 'bare', 'case');
    mkdirSync(bare, { recursive: true });
    expect(() => cameraTools(bare)).toThrow('npm i ffmpeg-static @mediapipe/selfie_segmentation');
  });

  it('resolves the ffmpeg binary and the MediaPipe package through node_modules above', () => {
    const modules = join(scratch, 'install', 'node_modules');
    const mediapipe = join(modules, '@mediapipe', 'selfie_segmentation');
    mkdirSync(join(modules, 'ffmpeg-static'), { recursive: true });
    mkdirSync(mediapipe, { recursive: true });
    writeFileSync(join(modules, 'ffmpeg-static', 'index.js'), "module.exports = '/bin/ffmpeg';");
    writeFileSync(join(mediapipe, 'package.json'), '{ "name": "@mediapipe/selfie_segmentation" }');
    const deep = join(scratch, 'install', 'skill', 'smoke', 'case');
    mkdirSync(deep, { recursive: true });
    expect(cameraTools(deep)).toEqual({ ffmpeg: '/bin/ffmpeg', mediapipe });
  });
});

describe('reading a screenshot', () => {
  const shot = {
    width: 4,
    height: 2,
    pixel: (x: number, y: number) => [x * 10, y * 10, 7, 255],
  };

  it('cuts a region out as packed RGB, dropping alpha', () => {
    const cut = region(shot, 1, 1, 2, 1);
    expect(cut).toEqual({ width: 2, height: 1, rgb: Uint8Array.from([10, 10, 7, 20, 10, 7]) });
    expect(region(shot).rgb).toHaveLength(4 * 2 * 3);
  });

  it('matches a colour within a tolerance on every channel', () => {
    const colours = picture(
      3,
      1,
      (x) =>
        [
          [205, 208, 212],
          [200, 214, 212],
          [205, 208, 180],
        ][x]!,
    );
    expect([...matching(colours, GROUND)]).toEqual([1, 1, 0]);
    expect([...matching(colours, GROUND, 0)]).toEqual([1, 0, 0]);
    expect(count(matching(colours, GROUND, 40))).toBe(3);
  });

  it('finds green where green leads both other channels', () => {
    const colours = picture(
      3,
      1,
      (x) =>
        [
          [0, 140, 0],
          [80, 255, 20],
          [200, 220, 200],
        ][x]!,
    );
    expect([...greenIn(colours)]).toEqual([1, 1, 0]);
  });

  it('marks the pixels where two pictures differ on any channel', () => {
    const one = picture(3, 1, () => [10, 10, 10]);
    const other = picture(3, 1, (x) => [10, 10, x === 1 ? 60 : 14]);
    expect([...differs(one, other)]).toEqual([0, 1, 0]);
    expect(count(differs(one, other, 2))).toBe(3);
  });

  it('reads a flat frame as no spread and a varied one as wide', () => {
    expect(spread(picture(8, 8, () => [0, 0, 0]))).toBe(0);
    expect(spread(picture(8, 8, (x) => (x < 4 ? [0, 0, 0] : [255, 255, 255])))).toBeCloseTo(127.5);
  });

  it('takes everything that is not the flat ground for the subject', () => {
    const frame = picture(
      3,
      1,
      (x) =>
        [
          [207, 205, 214],
          [120, 160, 230],
          [20, 24, 40],
        ][x]!,
    );
    expect([...subjectIn(frame)]).toEqual([0, 1, 1]);
  });
});

describe('readFrame', () => {
  const [width, height] = [40, 40];
  const subject = box(width, height, [10, 10, 30, 30]);

  it('reads a mask that is the subject as a whole interior and no edge disagreement', () => {
    expect(readFrame(subject, subject, width, 3)).toEqual({
      subject: 400,
      mask: 400,
      centre: 19.5,
      interior: 1,
      edge: 0,
    });
  });

  it('reads a hole in the middle of the mask as lost interior, not as edge', () => {
    const holed = subject.map((value, at) =>
      box(width, height, [18, 18, 22, 22])[at] ? 0 : value,
    );
    const read = readFrame(subject, holed, width, 3);
    expect(read.interior).toBeCloseTo(1 - 16 / 196);
    expect(read.edge).toBe(0);
  });

  it('reads a mask that overshoots or undershoots the outline as edge, not as interior', () => {
    const wide = readFrame(subject, box(width, height, [8, 10, 30, 30]), width, 3);
    expect(wide.interior).toBe(1);
    expect(wide.edge).toBeCloseTo(40 / 400);
    const narrow = readFrame(subject, box(width, height, [12, 10, 30, 30]), width, 3);
    expect(narrow.interior).toBe(1);
    expect(narrow.edge).toBeCloseTo(40 / 400);
  });

  it('gives the same read wherever the subject and its mask sit together', () => {
    const moved = box(width, height, [15, 10, 35, 30]);
    const there = readFrame(moved, moved, width, 3);
    expect(there.centre).toBe(24.5);
    expect({ ...there, centre: 19.5 }).toEqual(readFrame(subject, subject, width, 3));
  });

  it('reads an empty frame as no subject', () => {
    const none = new Uint8Array(width * height);
    expect(readFrame(none, none, width, 3)).toMatchObject({ subject: 0, mask: 0, interior: 0 });
  });
});

describe('outlineChange', () => {
  const [width, height] = [40, 40];
  const mask = box(width, height, [10, 10, 30, 30]);

  it('reads a mask that moved as far as its subject did as no change', () => {
    expect(outlineChange(mask, box(width, height, [15, 10, 35, 30]), width, 5)).toBe(0);
    expect(outlineChange(mask, box(width, height, [4, 10, 24, 30]), width, -6)).toBe(0);
    expect(outlineChange(mask, mask, width, 0)).toBe(0);
  });

  it('counts both sides of a mask that moved further than its subject', () => {
    // The subject moved 5 px and the mask 7: a 2 px band differs on each side, 20 rows tall.
    expect(outlineChange(mask, box(width, height, [17, 10, 37, 30]), width, 5)).toBe(2 * 2 * 20);
  });

  it('leaves out the columns that slide in from outside the picture', () => {
    const atTheEdge = box(width, height, [30, 10, 40, 30]);
    const cutOff = box(width, height, [35, 10, 40, 30]);
    expect(outlineChange(atTheEdge, cutOff, width, 5)).toBe(0);
  });
});

describe('motionFaults', () => {
  const limits = MOTION_LIMITS;
  /** A steady mask on a subject that travels 5 px a frame. */
  const steady: RunRead[] = Array.from({ length: 6 }, (_, index) => ({
    subject: 8000,
    mask: 7700 + (index % 2) * 60,
    centre: 100 + index * 5,
    interior: 0.999,
    edge: 0.06 + (index % 2) * 0.02,
    slip: index === 0 ? 0 : 0.07,
  }));
  const withFrame = (index: number, change: Partial<RunRead>): RunRead[] =>
    steady.map((frame, at) => (at === index ? { ...frame, ...change } : frame));

  it('passes a steady mask on a moving subject', () => {
    expect(motionFaults(steady, limits)).toEqual([]);
  });

  it('refuses a subject that does not move', () => {
    const still = steady.map((frame) => ({ ...frame, centre: 100 }));
    expect(motionFaults(still, limits)).toEqual([
      'the subject travelled 0.0 px; a moving read needs 20',
    ]);
  });

  it('reports a mask that drops out for one frame as flicker, coming and going', () => {
    const faults = motionFaults(withFrame(3, { mask: 0, interior: 0, edge: 0.3 }), limits);
    expect(faults).toContain('frame 3: the mask keeps 0.0% of the interior');
    expect(faults).toContain("frames 2 to 3: the mask's size jumps 96.3% (flicker)");
    expect(faults).toContain("frames 3 to 4: the mask's size jumps 96.3% (flicker)");
  });

  it('reports an edge that wanders between successive frames as edge crawl', () => {
    expect(motionFaults(withFrame(2, { edge: 0.18 }), limits)).toEqual([
      'frames 1 to 2: the edge moves 10.0% (edge crawl)',
      'frames 2 to 3: the edge moves 10.0% (edge crawl)',
    ]);
  });

  it('reports a mask that slips against the subject as edge crawl, whatever the edge figure', () => {
    expect(motionFaults(withFrame(4, { slip: 0.27 }), limits)).toEqual([
      'frames 3 to 4: the mask slips over 27.0% of the subject (edge crawl)',
    ]);
  });

  it('reports a mask that is steady and wrong at the edge', () => {
    const loose = steady.map((frame) => ({ ...frame, edge: 0.25 }));
    expect(motionFaults(loose, limits)).toHaveLength(steady.length);
    expect(motionFaults(loose, limits)[0]).toBe(
      'frame 0: mask and subject disagree on 25.0% at the edge',
    );
  });

  it('refuses a run in which a frame shows no subject', () => {
    expect(motionFaults(withFrame(1, { subject: 0 }), limits)).toEqual([
      'a frame shows no subject at all',
    ]);
  });
});

describe('readStrip', () => {
  const tileHeight = 24;
  /** A strip whose tile `t` shows a 40x12 subject starting at x = 20 + 10t, masked by `mask`. */
  const strip = (mask: (tile: number, x: number, y: number) => boolean) => ({
    width: TILES * TILE_WIDTH,
    height: 2 * tileHeight,
    pixel(x: number, y: number) {
      const [tile, inTile, row] = [Math.floor(x / TILE_WIDTH), x % TILE_WIDTH, y % tileHeight];
      const left = 20 + 10 * tile;
      const inSubject = inTile >= left && inTile < left + 40 && row >= 6 && row < 18;
      if (y < tileHeight) return inSubject ? [30, 60, 120, 255] : [...GROUND, 255];
      return mask(tile, inTile - left, row) && inSubject ? [255, 255, 255, 255] : [0, 0, 0, 255];
    },
  });

  it('reads each tile against its own frame, so a moving subject reads steady', () => {
    const frames = readStrip(
      strip(() => true),
      2,
    );
    expect(frames).toHaveLength(TILES);
    expect(frames.map(({ centre }) => centre)).toEqual(
      Array.from({ length: TILES }, (_, tile) => 39.5 + 10 * tile),
    );
    expect(new Set(frames.map(({ edge, interior }) => `${edge} ${interior}`))).toEqual(
      new Set(['0 1']),
    );
  });

  it('shows a mask that loses a slice in one tile only', () => {
    const frames = readStrip(
      strip((tile, x) => tile !== 5 || x >= 10),
      2,
    );
    expect(frames.filter(({ edge }) => edge > 0)).toHaveLength(1);
    expect(frames[5]!.mask).toBe(30 * 12);
  });

  it('reads no slip in a mask that travels with its subject', () => {
    const frames = readStrip(
      strip(() => true),
      2,
    );
    expect(frames.map(({ slip }) => slip)).toEqual(Array.from({ length: TILES }, () => 0));
  });

  it('reads the slice a mask loses as slip, going and coming back', () => {
    const frames = readStrip(
      strip((tile, x) => tile !== 5 || x >= 10),
      2,
    );
    expect(frames.map(({ slip }) => slip)).toEqual(
      Array.from({ length: TILES }, (_, tile) => (tile === 5 || tile === 6 ? 120 / 480 : 0)),
    );
  });
});

// A strip screenshot kept from a live moving-subject run (headless Chromium 161, MediaPipe Selfie
// Segmentation 0.1.1675465747): twelve frames of the person fixture sliding sideways, each above
// the mask the model gave it.
describe('the strip from a live moving-subject run', () => {
  const live = decodePng(
    readFileSync(new URL('./fixtures/moving-subject-strip.png', import.meta.url)),
  );
  const tileHeight = live.height / 2;
  /** The same strip with every mask drawn `shift(tile)` pixels to the right of where it was. */
  const withMasksShifted = (shift: (tile: number) => number) => ({
    ...live,
    pixel(x: number, y: number) {
      if (y < tileHeight) return live.pixel(x, y);
      const tile = Math.floor(x / TILE_WIDTH);
      const from = (x % TILE_WIDTH) - shift(tile);
      const inTile = from >= 0 && from < TILE_WIDTH;
      return inTile ? live.pixel(tile * TILE_WIDTH + from, y) : [0, 0, 0, 255];
    },
  });
  const pairs = Array.from({ length: TILES - 1 }, (_, index) => index + 1);

  it('is a stable mask: nothing slips by more than 9% of the subject', () => {
    const frames = readStrip(live, 3);
    expect(motionFaults(frames, MOTION_LIMITS)).toEqual([]);
    const slips = frames.map(({ slip }) => slip);
    expect(Math.max(...slips)).toBeGreaterThan(0.08);
    expect(Math.max(...slips)).toBeLessThan(0.09);
  });

  it('fails every pair of frames when the masks shift two pixels left and right by turns', () => {
    const frames = readStrip(
      withMasksShifted((tile) => (tile % 2 === 0 ? 2 : -2)),
      3,
    );
    const slips = frames.slice(1).map(({ slip }) => slip);
    expect(Math.min(...slips)).toBeGreaterThan(0.24);
    expect(Math.max(...slips)).toBeLessThan(0.31);
    const faults = motionFaults(frames, MOTION_LIMITS);
    expect(faults).toHaveLength(pairs.length);
    for (const index of pairs)
      expect(faults[index - 1]).toStartWith(`frames ${index - 1} to ${index}: the mask slips over`);
    // The slip is the only read that sees it: every other limit holds on the shifted strip.
    expect(motionFaults(frames, { ...MOTION_LIMITS, slip: 1 })).toEqual([]);
  });
});
