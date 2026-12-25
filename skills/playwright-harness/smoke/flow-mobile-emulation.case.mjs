// flows.md, "Mobile device emulation": a context seeded from `devices['iPhone 13']` must report
// the descriptor's metrics from inside the page (device pixel ratio, touch, user agent), send that
// user agent to the server, take a tap as a touch, and paint at the phone's pixel density. The
// run's default context is the control: it must report none of these.

import { PANELS, panelRows, withFlowSite } from './flow-site.mjs';

const read = (page) =>
  page.evaluate(() => ({
    dpr: window.devicePixelRatio,
    touchPoints: navigator.maxTouchPoints,
    touchEvents: 'ontouchstart' in window,
    userAgent: navigator.userAgent,
    width: window.innerWidth,
  }));

export default {
  run: ({ page, newContext, playwright, screenshot, note }) =>
    withFlowSite(async (site) => {
      const { devices } = playwright;
      const iPhone = devices['iPhone 13'];
      const ctx = await newContext({ ...iPhone });
      const phone = await ctx.newPage();
      await phone.goto(`${site.url}/`, { waitUntil: 'load' });

      const seen = await read(phone);
      const sent = site.requests.find(({ path }) => path === '/').headers['user-agent'];
      note(
        `descriptor: DPR ${iPhone.deviceScaleFactor}, hasTouch ${iPhone.hasTouch}, viewport ${iPhone.viewport.width}x${iPhone.viewport.height}`,
      );
      note(
        `page: DPR ${seen.dpr}, maxTouchPoints ${seen.touchPoints}, ontouchstart ${seen.touchEvents}, innerWidth ${seen.width}`,
      );
      note(`page user agent: ${seen.userAgent}`);
      note(`server saw user agent: ${sent}`);
      if (seen.dpr !== iPhone.deviceScaleFactor || seen.dpr !== 3)
        throw new Error(
          `the page reports DPR ${seen.dpr}; the descriptor says ${iPhone.deviceScaleFactor}`,
        );
      if (seen.touchPoints < 1 || !seen.touchEvents) throw new Error('the page reports no touch');
      if (
        seen.userAgent !== iPhone.userAgent ||
        !/iPhone/.test(seen.userAgent) ||
        sent !== iPhone.userAgent
      )
        throw new Error('the page or the server did not see the iPhone user agent');
      if (seen.width !== iPhone.viewport.width)
        throw new Error(
          `the page is ${seen.width} wide; the descriptor says ${iPhone.viewport.width}`,
        );

      await phone.getByRole('button', { name: 'Tap here' }).tap();
      const touched = await phone.locator('#touch').textContent();
      note(`tap: "${touched}"`);
      if (touched !== 'touchstart with 1 touch') throw new Error('the tap was not a touch');

      // Painted at the phone's density, in the one-column layout a phone's width selects.
      const shot = await screenshot(phone, 'iphone-13', { fullPage: true });
      const rows = JSON.stringify(panelRows(shot, PANELS));
      note(`screenshot: ${shot.width}x${shot.height}, panel rows ${rows}`);
      if (shot.width !== iPhone.viewport.width * iPhone.deviceScaleFactor)
        throw new Error(
          `the screenshot is ${shot.width} wide; expected ${iPhone.viewport.width} x ${iPhone.deviceScaleFactor}`,
        );
      if (rows !== '[[0],[1],[2]]') throw new Error(`the phone shows ${rows}; expected one column`);

      // The control: a plain context is a desktop with a mouse.
      await page.goto(`${site.url}/`, { waitUntil: 'load' });
      const plain = await read(page);
      const refusal = await page
        .getByRole('button', { name: 'Tap here' })
        .tap()
        .then(
          () => 'accepted',
          (error) => error.message.split('\n')[0],
        );
      note(
        `default context: DPR ${plain.dpr}, maxTouchPoints ${plain.touchPoints}, ontouchstart ${plain.touchEvents}, tap: ${refusal}`,
      );
      if (
        plain.dpr !== 1 ||
        plain.touchPoints !== 0 ||
        plain.touchEvents ||
        /iPhone/.test(plain.userAgent) ||
        refusal === 'accepted'
      )
        throw new Error(
          'the default context already reports phone metrics; the read proves nothing',
        );
    }),
};
