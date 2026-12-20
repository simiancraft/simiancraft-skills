// A loose fixture directory served by `python3 -m http.server`: navigate to it, screenshot one
// element, and read the pixels the browser painted. The run's error gate requires a clean page.

import { fileURLToPath } from 'node:url';

const FIXTURE = fileURLToPath(new URL('./fixtures/loose', import.meta.url));

export default {
  async run({ page, serve, screenshot, note }) {
    const url = await serve(FIXTURE);
    const response = await page.goto(`${url}/`, { waitUntil: 'load' });
    note(`GET / -> ${response.status()}`);
    if (response.status() !== 200) throw new Error(`the fixture answered ${response.status()}`);

    const shot = await screenshot(page.locator('#root'), 'root');
    if (shot.width !== 240 || shot.height !== 120)
      throw new Error(`#root is ${shot.width}x${shot.height}; the fixture styles it 240x120`);
    shot.expectPixel(230, 110, [0, 90, 200]);
  },
};
