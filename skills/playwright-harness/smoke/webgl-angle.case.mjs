// The documented ANGLE relaunch: the same known draw is visible, and the renderer string names a
// real adapter. This case needs a host with a GPU the launch can reach; on any other host the
// renderer is still a software one, the hardware check refuses it, and the case fails.

import { ANGLE_ARGS, drawAndReadRenderer, requireRenderer } from './webgl.mjs';

export default {
  launch: { args: ANGLE_ARGS },

  async run({ page, screenshot, note }) {
    note(`launch: chromium.launch({ headless: true, args: ${JSON.stringify(ANGLE_ARGS)} })`);
    const renderer = await drawAndReadRenderer({ page, screenshot, note });
    note(requireRenderer(renderer, 'hardware'));
  },
};
