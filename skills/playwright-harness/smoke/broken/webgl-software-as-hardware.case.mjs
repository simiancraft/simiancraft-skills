// Must fail: the default launch draws on the software path, and the case asks the hardware check
// to accept it. The draw and the page are clean; the renderer string alone fails the case.

import { drawAndReadRenderer, requireRenderer } from '../webgl.mjs';

export default {
  async run({ page, screenshot, note }) {
    note('launch: chromium.launch({ headless: true }), no GPU arguments');
    const renderer = await drawAndReadRenderer({ page, screenshot, note });
    note(requireRenderer(renderer, 'hardware'));
  },
};
