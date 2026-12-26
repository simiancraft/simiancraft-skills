// Reading the canvas fixture's motion back: where its ball is in an image, and how far it turns
// from one image to the next. The images are decoded frames or screenshots, at any scale of the
// canvas, so the same read serves a capture, an encode, and a GIF cut down to a byte budget.

import { centroid } from './frames.mjs';

/** The width of the fixture's canvas, which an image's own width is measured against for its scale. */
const CANVAS_WIDTH = 960;
/** The fixture's orbit radius, in canvas pixels. */
export const ORBIT = 180;
/** The fixture's ball, in canvas pixels. */
const BALL_AREA = Math.PI * 40 ** 2;
/**
 * The ball's own colour, rgb(255, 200, 0); its glow never gets this bright.
 * @param {number} r
 * @param {number} g
 * @param {number} b
 */
const isBall = (r, g, b) => r > 235 && g > 180 && b < 60;

/**
 * An image the ball can be found in: a decoded frame, or a screenshot the run read back.
 * @typedef {{ width: number, height: number, pixel: (x: number, y: number) => number[] }} Image
 */

/**
 * @param {unknown} holds
 * @param {string} message
 * @returns {asserts holds}
 */
function check(holds, message) {
  if (!holds) throw new Error(message);
}

/**
 * The ball's angle about the image's centre in each image, in degrees, after requiring each image
 * to hold one ball of the size and orbit the fixture draws at this scale.
 * @param {Image[]} images
 * @param {string} label what to call one image in an error
 * @returns {number[]}
 */
export function ballAngles(images, label) {
  return images.map((image, index) => {
    const scale = image.width / CANVAS_WIDTH;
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

/**
 * The turn from each angle to the next, in degrees from -180 up to but not 180; `wrap` adds last to first.
 * @param {number[]} angles
 * @param {boolean} wrap
 * @returns {number[]}
 */
export function turns(angles, wrap) {
  const pairs = angles.map((angle, index) => [angle, angles[(index + 1) % angles.length]]);
  return (wrap ? pairs : pairs.slice(0, -1)).map(([from, to]) => ((to - from + 540) % 360) - 180);
}

/**
 * Requires every image-to-image turn, the wrap from last to first included, to be one `step`:
 * the images are one whole period, evenly spaced, so the loop closes without a jump.
 * @param {Image[]} images
 * @param {string} label what to call one image in the note and in an error
 * @param {number} step the degrees the ball travels between two images
 * @param {(text: string) => void} note
 */
export function checkEvenlySpaced(images, label, step, note) {
  const steps = turns(ballAngles(images, label), true);
  const [least, most] = [Math.min(...steps), Math.max(...steps)];
  note(
    `${label}s: ${images.length}, the ball turns ${least.toFixed(2)} to ${most.toFixed(2)} degrees between each pair, wrap included (one step is ${step})`,
  );
  check(
    steps.every((turn) => Math.abs(turn - step) < 0.5),
    `${label}s are not evenly spaced: turns of ${least.toFixed(2)} to ${most.toFixed(2)} degrees, expected ${step}`,
  );
}
