// The documented ANGLE relaunch: the same known draw is visible, and the renderer string names a
// real adapter. This case needs a host with a GPU the launch can reach. On another host, if the
// case gets as far as a renderer string and that string holds a documented software marker, the
// hardware check refuses it and the case fails. It can also fail earlier, with no renderer string
// read (a navigation timeout has been seen), so a failure here does not always quote a renderer.

import { ANGLE_ARGS, drawAndReadRenderer, requireRenderer } from './webgl.mjs';

export default {
  launch: { args: ANGLE_ARGS },

  async run({ page, screenshot, note }) {
    note(`launch: chromium.launch({ headless: true, args: ${JSON.stringify(ANGLE_ARGS)} })`);
    const renderer = await drawAndReadRenderer({ page, screenshot, note });
    note(requireRenderer(renderer, 'hardware'));
  },
};
