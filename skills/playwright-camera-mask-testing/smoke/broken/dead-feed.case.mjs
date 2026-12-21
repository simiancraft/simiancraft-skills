// Must fail: the feed is a y4m with odd dimensions, the malformed file the skill warns about.
// Chromium accepts it and `getUserMedia` resolves, with no error anywhere, and no frame ever
// plays. The page never reads a frame, so the case fails as a dead feed.
//
// That is its only reason to fail. Past the open it reads a frame from a screenshot, as a passing
// case does, so the same case on a feed that plays (the same command at 640x480) passes.

import { rmSync } from 'node:fs';
import {
  cameraFlags,
  cameraTools,
  deadFeed,
  feedFile,
  generateFeed,
  openCamera,
  PERSON,
  region,
  spread,
} from '../kit.mjs';

const FEED = feedFile('dead-feed');

export default {
  launch: { args: cameraFlags(FEED) },

  async run({ page, serve, scratch, screenshot, note }) {
    const { ffmpeg, mediapipe } = cameraTools(scratch);
    try {
      note(generateFeed(ffmpeg, deadFeed(PERSON, FEED)));
      const camera = await openCamera({ page, serve, scratch }, mediapipe, 10_000);
      const { width, height } = camera.video;
      note(`getUserMedia resolved: ${width}x${height}; ${camera.frames.length} frames read`);

      const feed = region(await screenshot(page.locator('#feed'), 'feed'));
      const contrast = spread(feed);
      note(
        `frame read from the screenshot: ${feed.width}x${feed.height}, spread ${contrast.toFixed(1)}`,
      );
      if (contrast < 20) throw new Error('the frame the page read is flat: nothing played');
    } finally {
      rmSync(FEED, { force: true });
    }
  },
};
