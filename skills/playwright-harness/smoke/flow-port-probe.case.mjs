// flows.md, "Find the target without hardcoding": the port probe, run over one port that is up
// (the flow site) and one that is down. It must report the up port and leave the down port out;
// the port it reports is then the target the page is driven on.

import net from 'node:net';
import { withFlowSite } from './flow-site.mjs';

// The recipe's probe, as written.
const probe = (port) =>
  new Promise((res) => {
    const s = net.connect(port, '127.0.0.1');
    const done = (v) => {
      clearTimeout(t);
      s.destroy();
      res(v);
    };
    const t = setTimeout(() => done(false), 300);
    s.on('connect', () => done(true));
    s.on('error', () => done(false));
  });

export default {
  run: ({ page, screenshot, note }) =>
    withFlowSite(async (site) => {
      // The recipe lists the usual dev ports; on a shared machine those are in no known state, so
      // the list here is one port known to be up and one known to be down, the down one first.
      const PORTS = [site.downPort, site.port];
      const up = (await Promise.all(PORTS.map(async (p) => (await probe(p)) && p))).filter(Boolean);
      note(`probed ${PORTS.join(', ')}: up is [${up.join(', ')}]`);
      note(`${site.downPort} is down, ${site.port} is the flow site`);
      if (up.length !== 1 || up[0] !== site.port)
        throw new Error(`the probe reported [${up.join(', ')}]; only ${site.port} is up`);

      const TARGET_URL = `http://127.0.0.1:${up[0]}`;
      const response = await page.goto(TARGET_URL, { waitUntil: 'load' });
      note(`GET ${TARGET_URL} -> ${response.status()}, title "${await page.title()}"`);
      if (response.status() !== 200 || (await page.title()) !== 'Flow site')
        throw new Error('the detected port does not serve the flow site');
      (await screenshot(page.locator('header'), 'target')).expectPixel(4, 4, [30, 30, 46]);
    }),
};
