// Person mode: person-web.png becomes a temporary y4m (ffmpeg-static, the documented command),
// Chromium plays it as the camera, and MediaPipe selfie segmentation masks it. Read: the subject's
// silhouette is kept, pixel for pixel, and the ground around it is replaced.

import { rmSync } from 'node:fs';
import {
  CUTOFF,
  cameraFlags,
  cameraTools,
  count,
  differs,
  feedFile,
  generateFeed,
  matching,
  openCamera,
  PERSON,
  REPLACEMENT,
  readFrame,
  region,
  stillFeed,
  subjectIn,
} from './kit.mjs';

const FEED = feedFile('person');

export default {
  launch: { args: cameraFlags(FEED) },

  async run({ page, serve, scratch, screenshot, note }) {
    const { ffmpeg, mediapipe } = cameraTools(scratch);
    try {
      note(generateFeed(ffmpeg, stillFeed(PERSON, FEED)));
      const camera = await openCamera({ page, serve, scratch }, mediapipe);
      const { width, height, frameRate } = camera.video;
      note(`getUserMedia resolved: ${width}x${height} at ${frameRate} fps`);
      note(
        `frames read at media times ${camera.frames.map(({ mediaTime }) => mediaTime.toFixed(2)).join(', ')} s`,
      );

      await screenshot(page.locator('#strip'), 'strip');
      const feed = region(await screenshot(page.locator('#feed'), 'feed'));
      const mask = matching(
        region(await screenshot(page.locator('#mask'), 'mask')),
        [255, 255, 255],
      );
      const out = region(await screenshot(page.locator('#out'), 'out'));

      // The mask against the subject: its interior is whole, and it ends at the subject's edge.
      const subject = subjectIn(feed);
      const read = readFrame(subject, mask, feed.width, 6);
      note(
        `mask at ${CUTOFF}: subject ${read.subject} px, mask ${read.mask} px, ` +
          `interior kept ${(read.interior * 100).toFixed(1)}%, edge disagreement ${(read.edge * 100).toFixed(1)}%`,
      );
      if (read.interior < 0.98) throw new Error('the mask has holes in the subject');
      if (read.edge > 0.15) throw new Error("the mask does not follow the subject's edge");

      // The composite against the feed: the subject is the feed's own pixels (kept, sharp), and
      // the ground is the replacement colour.
      const replaced = matching(out, REPLACEMENT);
      const changed = differs(out, feed, 2);
      const foreign = changed.filter((differ, at) => differ === 1 && replaced[at] === 0).length;
      const [keptSubject, replacedGround] = [
        subject.filter((isSubject, at) => isSubject === 1 && replaced[at] === 0).length,
        subject.filter((isSubject, at) => isSubject === 0 && replaced[at] === 1).length,
      ];
      const ground = subject.length - read.subject;
      note(`subject kept: ${keptSubject} of ${read.subject} px are the feed's own pixels`);
      note(`ground replaced: ${replacedGround} of ${ground} px are rgb(${REPLACEMENT.join(', ')})`);
      if (foreign > 0) throw new Error(`${foreign} kept px are not the feed's own pixels`);
      if (count(replaced) + read.mask !== mask.length)
        throw new Error('the composite does not follow the mask');
      if (keptSubject < 0.9 * read.subject) throw new Error('the subject was not kept');
      if (replacedGround < 0.98 * ground) throw new Error('the background was not replaced');
    } finally {
      rmSync(FEED, { force: true });
    }
  },
};
