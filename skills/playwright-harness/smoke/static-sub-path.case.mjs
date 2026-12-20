// One build served two ways. At the server root its absolute asset paths (`/_app/...`,
// `/static/...`) load; mounted under a sub-path, as a project Pages site deploys, the same paths
// 404 and the page is left unstyled and unhydrated. Serving at the root hides that; the nested
// mount, built the way the skill documents, catches it.

import { mkdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BUILD = fileURLToPath(new URL('./fixtures/build', import.meta.url));
const ASSETS = ['/_app/app.js', '/static/style.css'];
const NOT_FOUND =
  'console: Failed to load resource: the server responded with a status of 404 (File not found)';

export default {
  // The nested mount's two failed loads are the point of the case; anything else still fails it.
  // Each pattern is one whole error for one asset at the server's own root, so a 404 for any other
  // path, even one ending the same way, is undeclared. Only the port is open here, because it is
  // not known until the mount is served; `run` closes it.
  expectErrors: [
    /^console: Failed to load resource: the server responded with a status of 404 \(File not found\) \(http:\/\/127\.0\.0\.1:\d+\/_app\/app\.js\)$/,
    /^console: Failed to load resource: the server responded with a status of 404 \(File not found\) \(http:\/\/127\.0\.0\.1:\d+\/static\/style\.css\)$/,
  ],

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

    // Exactly the two asset URLs of this mount, once each, and nothing else.
    const wanted = ASSETS.map((path) => `${NOT_FOUND} (${nested}${path})`).sort();
    if ([...errors].sort().join('\n') !== wanted.join('\n'))
      throw new Error(
        `the nested mount reported [${errors.join('; ')}]; expected exactly [${wanted.join('; ')}]`,
      );
  },
};
