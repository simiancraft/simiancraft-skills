// Empty-scene mode: office-empty.png as the camera, the same flags. Nothing in it is a person, so
// at the documented 0.75 cutoff the whole frame must be background: no pixel of any frame's mask
// is set, and the replacement covers the composite edge to edge.

import { rmSync } from 'node:fs';
import {
  CUTOFF,
  cameraFlags,
  cameraTools,
  count,
  feedFile,
  generateFeed,
  matching,
  OFFICE,
  openCamera,
  REPLACEMENT,
  region,
  spread,
  stillFeed,
} from './kit.mjs';

const FEED = feedFile('empty-scene');

export default {
  launch: { args: cameraFlags(FEED) },

  async run({ page, serve, scratch, screenshot, note }) {
    const { ffmpeg, mediapipe } = cameraTools(scratch);
    try {
      note(generateFeed(ffmpeg, stillFeed(OFFICE, FEED)));
      const camera = await openCamera({ page, serve, scratch }, mediapipe);
      const { width, height, frameRate } = camera.video;
      note(`getUserMedia resolved: ${width}x${height} at ${frameRate} fps`);

      // An empty mask means something only if the office is really in the frame: a frame that
      // never arrived is flat, and a flat frame has no person in it either.
      const feed = region(await screenshot(page.locator('#feed'), 'feed'));
      note(`feed ${feed.width}x${feed.height}: brightness spread ${spread(feed).toFixed(1)}`);
      if (spread(feed) < 20) throw new Error('the feed is flat; the office is not in the frame');

      const mask = matching(region(await screenshot(page.locator('#mask'), 'mask')), [0, 0, 0], 0);
      const out = matching(region(await screenshot(page.locator('#out'), 'out')), REPLACEMENT, 0);
      note(`mask at ${CUTOFF}: ${mask.length - count(mask)} of ${mask.length} px set`);
      note(`composite: ${count(out)} of ${out.length} px are rgb(${REPLACEMENT.join(', ')})`);
      if (count(mask) !== mask.length) throw new Error('phantom cutout: the mask is set somewhere');
      if (count(out) !== out.length) throw new Error('phantom cutout: the replacement has a gap');

      // The same over time: the lower half of the strip is twelve successive masks.
      const strip = await screenshot(page.locator('#strip'), 'strip');
      const masks = matching(region(strip, 0, strip.height / 2), [0, 0, 0], 0);
      const peak = Math.max(...camera.frames.map((frame) => frame.peak));
      note(
        `twelve successive masks: ${masks.length - count(masks)} px set; peak confidence ${peak.toFixed(3)}`,
      );
      if (count(masks) !== masks.length) throw new Error('phantom cutout in an earlier frame');
      if (peak >= CUTOFF)
        throw new Error(`the page reports confidence ${peak} at or over the cutoff`);
    } finally {
      rmSync(FEED, { force: true });
    }
  },
};
