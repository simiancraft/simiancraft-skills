// Green-ball mode: Chromium's built-in synthetic camera. `getUserMedia` resolves, the feed paints
// headless, the frames move, and the page's effect runs on them with no page errors. The feed has
// no person in it, so nothing here reads the mask's shape.

import {
  cameraFlags,
  cameraTools,
  count,
  differs,
  greenIn,
  matching,
  openCamera,
  REPLACEMENT,
  region,
  TILE_WIDTH,
  TILES,
} from './kit.mjs';

export default {
  launch: { args: cameraFlags() },

  async run({ page, serve, scratch, screenshot, note }) {
    const camera = await openCamera({ page, serve, scratch }, cameraTools(scratch).mediapipe);
    const { width, height, frameRate } = camera.video;
    note(`getUserMedia resolved: ${width}x${height} at ${frameRate} fps`);

    // The live <video> itself: the synthetic feed is a green field with a lighter green pie.
    const live = region(await screenshot(page.locator('#camera'), 'camera'));
    const green = count(greenIn(live));
    note(
      `live video ${live.width}x${live.height}: ${green} of ${live.rgb.length / 3} px are green`,
    );
    if (green < 0.9 * (live.rgb.length / 3))
      throw new Error('the live video is not the green synthetic feed');

    // Twelve frames in time order: each differs from the one before it, so the feed is moving.
    const strip = await screenshot(page.locator('#strip'), 'strip');
    const tiles = Array.from({ length: TILES }, (_, tile) =>
      region(strip, tile * TILE_WIDTH, 0, TILE_WIDTH, strip.height / 2),
    );
    const moved = tiles.slice(1).map((tile, at) => count(differs(tile, tiles[at], 32)));
    note(`px changed between successive frames: ${moved.join(', ')}`);
    if (moved.some((changed) => changed < 100))
      throw new Error('two successive frames are the same');

    // The effect ran on the last frame: the composite is that frame under the mask, and the
    // replacement colour everywhere else.
    const [mask, out] = [
      matching(region(await screenshot(page.locator('#mask'), 'mask')), [255, 255, 255]),
      matching(region(await screenshot(page.locator('#out'), 'out')), REPLACEMENT),
    ];
    note(`effect: ${count(out)} px replaced, ${count(mask)} px kept, of ${mask.length}`);
    if (count(out) + count(mask) !== mask.length)
      throw new Error('the composite does not follow the mask');
  },
};
