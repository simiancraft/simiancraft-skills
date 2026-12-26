// The target-size workflow of `references/gif-optimization.md`: encode good, measure, and while
// the GIF is over its byte budget apply the next cheapest cut and measure again, stopping at the
// first version that fits. The walk itself knows nothing about ffmpeg; it is handed the encode, so
// it is tested without one.

/**
 * The dials an encode is made with. `seconds` and `fps` decide the frames captured; `width`,
 * `colors`, and `dither` go to the palette encode; `lossy` above 0 adds a gifsicle pass.
 * @typedef {{ width: number, seconds: number, fps: number, colors: number, dither: string, lossy: number }} Settings
 */

/**
 * One cut: the axis it spends, and the dials it turns.
 * @typedef {{ axis: string, change: Partial<Settings> }} Cut
 */

/** Where the workflow starts: 720 px, 16 fps, 256 colours, an ordered dither, over two periods. */
export const START = Object.freeze({
  width: 720,
  seconds: 4,
  fps: 16,
  colors: 256,
  dither: 'bayer:bayer_scale=5',
  lossy: 0,
});

/**
 * The cuts, cheapest first, in the order the reference gives its axes: dimensions, duration, fps,
 * colours, dither, and a lossy pass last. One step an axis; the fixture's one period is 2 s, the
 * shortest loop that still wraps without a jump.
 * @type {readonly Cut[]}
 */
export const CUTS = Object.freeze([
  { axis: 'dimensions', change: { width: 480 } },
  { axis: 'duration', change: { seconds: 2 } },
  { axis: 'fps', change: { fps: 12 } },
  { axis: 'colours', change: { colors: 128 } },
  { axis: 'dither', change: { dither: 'none' } },
  { axis: 'lossy', change: { lossy: 80 } },
]);

/**
 * The settings as a run's notes print them.
 * @param {Settings} settings
 * @returns {string}
 */
export function describe({ width, seconds, fps, colors, dither, lossy }) {
  const pass = lossy > 0 ? `, --lossy=${lossy}` : '';
  return `${width} px, ${seconds} s, ${fps} fps, ${colors} colours, dither ${dither}${pass}`;
}

/**
 * Walks the cuts until the encode fits: encodes `start`, and while the last encode is over
 * `budget` bytes applies the next cut and encodes again. No cut is applied once a version fits.
 * Resolves to every version made, in order, and whether the last one fits; `fits` is false when
 * the cuts ran out first.
 * @template {{ bytes: number }} Encoded
 * @param {object} walk
 * @param {Settings} walk.start
 * @param {readonly Cut[]} walk.cuts
 * @param {number} walk.budget the most bytes the GIF may be
 * @param {(settings: Settings) => Encoded | Promise<Encoded>} walk.encode
 * @returns {Promise<{ trail: ({ axis: string, settings: Settings } & Encoded)[], fits: boolean }>}
 */
export async function fitToBudget({ start, cuts, budget, encode }) {
  let settings = start;
  const trail = [{ axis: 'start', settings, ...(await encode(settings)) }];
  const fits = () => /** @type {Encoded} */ (trail.at(-1)).bytes <= budget;
  for (const cut of cuts) {
    if (fits()) break;
    settings = { ...settings, ...cut.change };
    trail.push({ axis: cut.axis, settings, ...(await encode(settings)) });
  }
  return { trail, fits: fits() };
}
