// What the interactions cases share: where their fixture is, and the two checks they make. Both
// checks say what they read in the run output, so a passing case shows its values, not only `ok`.

import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The fixture directory the interactions cases serve. */
export const FIXTURE = fileURLToPath(new URL('./fixtures/interactions', import.meta.url));

/** The fixture's colours: a target at rest, a target the page has marked, and the page itself. */
export const [IDLE, DONE, PAGE] = [
  [220, 220, 220],
  [0, 128, 0],
  [255, 255, 255],
];

/** How far inside a target's top-left corner its pixel is read; the fixture pads targets by more. */
const INSET = 4;
/** How far a channel may be from the expected colour, as in the run's own `expectPixel`. */
const TOLERANCE = 8;

/**
 * The checks of one case, each adding a line through the case's `note` when it holds.
 * @param {(text: string) => void} note
 */
export function checks(note) {
  return {
    /**
     * Requires `actual` to be `expected`, compared as JSON so rows and lists compare by value.
     * @param {string} label what was read
     * @param {unknown} actual
     * @param {unknown} expected
     */
    confirm(label, actual, expected) {
      const [got, wanted] = [JSON.stringify(actual), JSON.stringify(expected)];
      if (got !== wanted) throw new Error(`${label}: ${got}; expected ${wanted}`);
      note(`${label}: ${got}`);
    },

    /**
     * Requires a screenshot of the page to show `rgb` just inside the top-left corner of `box`, a
     * target's bounding box in the viewport. The fixture's targets are flat there.
     * @param {{ path: string, pixel: (x: number, y: number) => number[] }} shot
     * @param {string} label the target the box belongs to
     * @param {{ x: number, y: number } | null} box
     * @param {number[]} rgb
     */
    paint(shot, label, box, rgb) {
      if (!box) throw new Error(`${label} has no box; it is not rendered`);
      const [x, y] = [Math.round(box.x) + INSET, Math.round(box.y) + INSET];
      const seen = shot.pixel(x, y).slice(0, 3);
      const read = `${basename(shot.path)} pixel (${x}, ${y}), inside ${label}, is rgb(${seen.join(', ')})`;
      if (seen.some((value, channel) => Math.abs(value - rgb[channel]) > TOLERANCE))
        throw new Error(`${read}; expected rgb(${rgb.join(', ')}) within ${TOLERANCE}`);
      note(read);
    },
  };
}
