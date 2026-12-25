// Temporal stability: a still fixture cannot show flicker or edge crawl, so the subject is made to
// move (the person fixture sliding sideways) and twelve successive frames are read in time order.
// Each tile of the strip holds a frame and its mask, so each mask is judged against where the
// subject is in that frame: the subject's motion moves nothing, and what is left is the mask's own.
// Successive masks are also laid over one another where their subjects are, which shows an outline
// that slips from one side of the subject to the other while it stays as wrong as it was.

import { rmSync } from 'node:fs';
import {
  cameraFlags,
  cameraTools,
  feedFile,
  generateFeed,
  MOTION_LIMITS,
  motionFaults,
  movingFeed,
  openCamera,
  PERSON,
  readStrip,
} from './kit.mjs';

const FEED = feedFile('moving-subject');

export default {
  launch: { args: cameraFlags(FEED) },

  async run({ page, serve, scratch, screenshot, note }) {
    const { ffmpeg, mediapipe } = cameraTools(scratch);
    try {
      note(generateFeed(ffmpeg, movingFeed(PERSON, FEED)));
      const camera = await openCamera({ page, serve, scratch }, mediapipe);
      const frames = readStrip(await screenshot(page.locator('#strip'), 'strip'), 3);

      note('frame  media s  subject x  subject px  mask px  interior  edge   slip');
      frames.forEach((frame, index) => {
        const cells = [
          String(index).padStart(5),
          camera.frames[index].mediaTime.toFixed(3).padStart(7),
          frame.centre.toFixed(1).padStart(9),
          String(frame.subject).padStart(10),
          String(frame.mask).padStart(7),
          `${(frame.interior * 100).toFixed(1)}%`.padStart(8),
          `${(frame.edge * 100).toFixed(1)}%`.padStart(5),
          `${(frame.slip * 100).toFixed(1)}%`.padStart(5),
        ];
        note(cells.join('  '));
      });
      const faults = motionFaults(frames, MOTION_LIMITS);
      if (faults.length > 0) throw new Error(faults.join('; '));
    } finally {
      rmSync(FEED, { force: true });
    }
  },
};
