// The default headless launch: a known WebGL draw is visible, and the renderer string names the
// software path. The discriminator must say `software` even though the string may open `ANGLE (`.

import { drawAndReadRenderer, requireRenderer } from './webgl.mjs';

export default {
  async run({ page, screenshot, note }) {
    note('launch: chromium.launch({ headless: true }), no GPU arguments');
    const renderer = await drawAndReadRenderer({ page, screenshot, note });
    note(requireRenderer(renderer, 'software'));
  },
};
