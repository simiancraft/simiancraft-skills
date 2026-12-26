import { describe, expect, it } from 'bun:test';
import {
  CUTS,
  describe as describeSettings,
  fitToBudget,
  type Settings,
  START,
} from './budget.mjs';

/** An encode whose size is a tenth of a byte for every pixel-second-frame-colour, recorded. */
function recordingEncode() {
  const seen: Settings[] = [];
  const encode = (settings: Settings) => {
    seen.push(settings);
    const { width, seconds, fps, colors, dither, lossy } = settings;
    const bytes =
      (width * seconds * fps * colors * (dither === 'none' ? 0.8 : 1) * (lossy > 0 ? 0.5 : 1)) / 10;
    return { bytes, name: `version-${seen.length - 1}` };
  };
  return { seen, encode };
}

describe('fitToBudget', () => {
  it('encodes the start alone when it already fits', async () => {
    const { seen, encode } = recordingEncode();
    const { trail, fits } = await fitToBudget({
      start: START,
      cuts: CUTS,
      budget: 2 ** 30,
      encode,
    });

    expect(fits).toBe(true);
    expect(seen).toEqual([START]);
    expect(trail).toEqual([
      { axis: 'start', settings: START, bytes: 1_179_648, name: 'version-0' },
    ]);
  });

  it('applies the cuts in order, each on top of the last, and stops at the first that fits', async () => {
    const { seen, encode } = recordingEncode();
    // 720 -> 480 px gives 786,432; 4 -> 2 s gives 393,216; 16 -> 12 fps gives 294,912.
    const { trail, fits } = await fitToBudget({
      start: START,
      cuts: CUTS,
      budget: 300_000,
      encode,
    });

    expect(fits).toBe(true);
    expect(trail.map(({ axis, bytes }) => [axis, bytes])).toEqual([
      ['start', 1_179_648],
      ['dimensions', 786_432],
      ['duration', 393_216],
      ['fps', 294_912],
    ]);
    expect(trail.at(-1)!.settings).toEqual({ ...START, width: 480, seconds: 2, fps: 12 });
    // Nothing past the version that fits was encoded: the colours, dither, and lossy cuts are unspent.
    expect(seen).toHaveLength(4);
    expect(seen.at(-1)).toEqual({ ...START, width: 480, seconds: 2, fps: 12 });
  });

  it('counts a version of exactly the budget as fitting', async () => {
    const { encode } = recordingEncode();
    const { trail, fits } = await fitToBudget({
      start: START,
      cuts: CUTS,
      budget: 786_432,
      encode,
    });

    expect(fits).toBe(true);
    expect(trail.map(({ axis }) => axis)).toEqual(['start', 'dimensions']);
  });

  it('reports no fit, with every cut spent, when the cuts run out over budget', async () => {
    const { encode } = recordingEncode();
    const { trail, fits } = await fitToBudget({ start: START, cuts: CUTS, budget: 1000, encode });

    expect(fits).toBe(false);
    expect(trail.map(({ axis }) => axis)).toEqual(['start', ...CUTS.map(({ axis }) => axis)]);
    expect(trail.at(-1)!.settings).toEqual({
      width: 480,
      seconds: 2,
      fps: 12,
      colors: 128,
      dither: 'none',
      lossy: 80,
    });
  });

  it('waits for an encode that resolves later, and leaves the start untouched', async () => {
    const start = { ...START };
    const encode = async ({ width }: Settings) => {
      await new Promise((resolve) => setTimeout(resolve, 1));
      return { bytes: width };
    };
    const { trail, fits } = await fitToBudget({ start, cuts: CUTS, budget: 500, encode });

    expect(fits).toBe(true);
    expect(trail.map(({ bytes }) => bytes)).toEqual([720, 480]);
    expect(start).toEqual(START);
  });
});

describe('the documented walk', () => {
  it('starts at 720 px, 16 fps, 256 colours, and an ordered dither', () => {
    expect(START).toMatchObject({
      width: 720,
      fps: 16,
      colors: 256,
      dither: 'bayer:bayer_scale=5',
    });
    expect(START.lossy).toBe(0);
  });

  it('spends its axes in the order the reference gives them, the lossy pass last', () => {
    expect(CUTS.map(({ axis }) => axis)).toEqual([
      'dimensions',
      'duration',
      'fps',
      'colours',
      'dither',
      'lossy',
    ]);
  });
});

describe('describe', () => {
  it('names every dial, and the lossy pass only when there is one', () => {
    expect(describeSettings(START)).toBe(
      '720 px, 4 s, 16 fps, 256 colours, dither bayer:bayer_scale=5',
    );
    expect(describeSettings({ ...START, dither: 'none', lossy: 80 })).toBe(
      '720 px, 4 s, 16 fps, 256 colours, dither none, --lossy=80',
    );
  });
});
