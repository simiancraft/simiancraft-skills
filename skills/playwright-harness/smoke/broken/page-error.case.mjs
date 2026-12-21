// Must fail: the page throws and the case declares no expected error.

const PAGE = `data:text/html,${encodeURIComponent(`<!doctype html>
<div id="root" style="width: 80px; height: 40px; background: rgb(0, 128, 0)"></div>
<script>throw new Error('injected page error');</script>`)}`;

export default {
  async run({ page, screenshot }) {
    await page.goto(PAGE, { waitUntil: 'load' });
    (await screenshot(page.locator('#root'), 'root')).expectPixel(40, 20, [0, 128, 0]);
  },
};
