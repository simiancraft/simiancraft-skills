// One build served two ways. At the server root its absolute asset paths (`/_app/...`,
// `/static/...`) load; mounted under a sub-path, as a project Pages site deploys, the same paths
// 404 and the page is left unstyled and unhydrated. Serving at the root hides that; the nested
// mount, built the way the skill documents, catches it.

import { mkdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BUILD = fileURLToPath(new URL('./fixtures/build', import.meta.url));
const ASSETS = ['/_app/app.js', '/static/style.css'];

export default {
  // The nested mount's two failed loads are the point of the case; anything else still fails it.
  expectErrors: [/status of 404.*\/_app\/app\.js\)$/, /status of 404.*\/static\/style\.css\)$/],

  async run({ page, serve, screenshot, note, scratch, errors }) {
    const statuses = new Map();
    page.on('response', (response) =>
      statuses.set(new URL(response.url()).pathname, response.status()),
    );
    const visit = async (label, url, expected) => {
      statuses.clear();
      await page.goto(url, { waitUntil: 'load' });
      const seen = [...statuses].map(([path, status]) => `${status} ${path}`).join(', ');
      note(`${label}: ${seen}`);
      for (const [path, status] of Object.entries(expected))
        if (statuses.get(path) !== status)
          throw new Error(`${label}: ${path} answered ${statuses.get(path)}; expected ${status}`);
      return page.locator('#root');
    };

    const root = await serve(BUILD);
    const atRoot = await visit('root', `${root}/`, {
      '/': 200,
      [ASSETS[0]]: 200,
      [ASSETS[1]]: 200,
    });
    if (errors.length > 0) throw new Error(`the root build reported errors: ${errors.join('; ')}`);
    if ((await atRoot.textContent()) !== 'hydrated') throw new Error('the root build did not run');
    (await screenshot(atRoot, 'root')).expectPixel(230, 110, [0, 128, 0]);

    const site = join(scratch, 'site');
    mkdirSync(site);
    symlinkSync(BUILD, join(site, 'base-path'), 'dir');
    const nested = await serve(site);
    const atNested = await visit('nested', `${nested}/base-path/`, {
      '/base-path/': 200,
      [ASSETS[0]]: 404,
      [ASSETS[1]]: 404,
    });
    if ((await atNested.textContent()) !== 'not hydrated')
      throw new Error('the nested mount ran a script that should have been a 404');
    const shot = await screenshot(atNested, 'nested');
    shot.expectPixel(shot.width - 10, shot.height - 2, [255, 255, 255]);
  },
};
