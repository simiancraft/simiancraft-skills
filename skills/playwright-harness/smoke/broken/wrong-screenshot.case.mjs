// Must fail: the page is clean, and it paints red where the case expects green.

const PAGE = `data:text/html,${encodeURIComponent(`<!doctype html>
<div id="root" style="width: 80px; height: 40px; background: rgb(200, 0, 0)"></div>`)}`;

export default {
  async run({ page, screenshot }) {
    await page.goto(PAGE, { waitUntil: 'load' });
    (await screenshot(page.locator('#root'), 'root')).expectPixel(40, 20, [0, 128, 0]);
  },
};
