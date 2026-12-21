// Must fail: the feed is a y4m with odd dimensions, the malformed file the skill warns about.
// Chromium accepts it and `getUserMedia` resolves, with no error anywhere, and no frame ever
// plays. The page never reads a frame, so the case fails as a dead feed.

import { rmSync } from 'node:fs';
import {
  cameraFlags,
  cameraTools,
  deadFeed,
  feedFile,
  generateFeed,
  openCamera,
  PERSON,
} from '../kit.mjs';

const FEED = feedFile('dead-feed');

export default {
  launch: { args: cameraFlags(FEED) },

  async run({ page, serve, scratch, note }) {
    const { ffmpeg, mediapipe } = cameraTools(scratch);
    try {
      note(generateFeed(ffmpeg, deadFeed(PERSON, FEED)));
      await openCamera({ page, serve, scratch }, mediapipe, 10_000);
    } finally {
      rmSync(FEED, { force: true });
    }
  },
};
