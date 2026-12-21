// Must fail: the case declares an error the page never causes.

const PAGE = `data:text/html,${encodeURIComponent(`<!doctype html>
<div id="root" style="width: 80px; height: 40px; background: rgb(0, 128, 0)"></div>`)}`;

export default {
  expectErrors: ['pageerror: an error this page never throws'],

  async run({ page, screenshot }) {
    await page.goto(PAGE, { waitUntil: 'load' });
    (await screenshot(page.locator('#root'), 'root')).expectPixel(40, 20, [0, 128, 0]);
  },
};
