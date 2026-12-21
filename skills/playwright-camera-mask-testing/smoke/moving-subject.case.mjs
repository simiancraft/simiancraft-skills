// Temporal stability: a still fixture cannot show flicker or edge crawl, so the subject is made to
// move (the person fixture sliding sideways) and twelve successive frames are read in time order.
// Each tile of the strip holds a frame and its mask, so each mask is judged against where the
// subject is in that frame: the subject's motion moves nothing, and what is left is the mask's own.

import { rmSync } from 'node:fs';
import {
  cameraFlags,
  cameraTools,
  feedFile,
  generateFeed,
  motionFaults,
  movingFeed,
  openCamera,
  PERSON,
  readStrip,
} from './kit.mjs';

const FEED = feedFile('moving-subject');
// Measured on this fixture and model with room to spare; they bound a stable mask, not a tuned one.
const LIMITS = { travel: 20, interior: 0.97, edge: 0.2, flicker: 0.08, crawl: 0.08 };

export default {
  launch: { args: cameraFlags(FEED) },

  async run({ page, serve, scratch, screenshot, note }) {
    const { ffmpeg, mediapipe } = cameraTools(scratch);
    try {
      note(generateFeed(ffmpeg, movingFeed(PERSON, FEED)));
      const camera = await openCamera({ page, serve, scratch }, mediapipe);
      const frames = readStrip(await screenshot(page.locator('#strip'), 'strip'), 3);

      note('frame  media s  subject x  subject px  mask px  interior  edge');
      frames.forEach((frame, index) => {
        const cells = [
          String(index).padStart(5),
          camera.frames[index].mediaTime.toFixed(3).padStart(7),
          frame.centre.toFixed(1).padStart(9),
          String(frame.subject).padStart(10),
          String(frame.mask).padStart(7),
          `${(frame.interior * 100).toFixed(1)}%`.padStart(8),
          `${(frame.edge * 100).toFixed(1)}%`.padStart(5),
        ];
        note(cells.join('  '));
      });
      const faults = motionFaults(frames, LIMITS);
      if (faults.length > 0) throw new Error(faults.join('; '));
    } finally {
      rmSync(FEED, { force: true });
    }
  },
};
