// flows.md, "Responsive sweep": full-page screenshots of the home page at the recipe's three
// viewports. The page lays three panels out in a row, changes to two columns below 1024 px, and
// to one below 600 px, so each screenshot must show a different layout, read from its pixels.

import { PANELS, panelRows, withFlowSite } from './flow-site.mjs';

const EXPECTED = {
  desktop: { rows: [[0, 1, 2]], narrow: false, narrowest: false },
  tablet: { rows: [[0, 1], [2]], narrow: true, narrowest: false },
  mobile: { rows: [[0], [1], [2]], narrow: true, narrowest: true },
};

export default {
  run: ({ page, screenshot, note }) =>
    withFlowSite(async (site) => {
      const TARGET_URL = site.url;
      const layouts = new Set();

      for (const v of [
        { name: 'desktop', width: 1440, height: 900 },
        { name: 'tablet', width: 768, height: 1024 },
        { name: 'mobile', width: 375, height: 812 },
      ]) {
        await page.setViewportSize(v);
        await page.goto(TARGET_URL, { waitUntil: 'networkidle' });
        const shot = await screenshot(page, v.name, { fullPage: true });

        const rows = JSON.stringify(panelRows(shot, PANELS));
        const media = await page.evaluate(() => ({
          narrow: matchMedia('(max-width: 1023px)').matches,
          narrowest: matchMedia('(max-width: 599px)').matches,
        }));
        note(
          `${v.name} ${v.width}x${v.height}: screenshot ${shot.width}x${shot.height}, panel rows ${rows}, ` +
            `max-width 1023px ${media.narrow}, max-width 599px ${media.narrowest}`,
        );
        const { rows: wanted, ...breakpoints } = EXPECTED[v.name];
        if (shot.width !== v.width)
          throw new Error(
            `the ${v.name} screenshot is ${shot.width} wide; the viewport is ${v.width}`,
          );
        if (rows !== JSON.stringify(wanted))
          throw new Error(
            `the ${v.name} screenshot shows ${rows}; expected ${JSON.stringify(wanted)}`,
          );
        if (JSON.stringify(media) !== JSON.stringify(breakpoints))
          throw new Error(`the ${v.name} viewport is on the wrong side of a breakpoint`);
        // Stacked, the page is taller than the viewport; only a full-page screenshot holds it all.
        if (v.name === 'mobile' && shot.height <= v.height)
          throw new Error(`the mobile screenshot is ${shot.height} tall; fullPage did not apply`);
        layouts.add(rows);
      }

      if (layouts.size !== 3) throw new Error('two viewports produced the same layout');
    }),
};
