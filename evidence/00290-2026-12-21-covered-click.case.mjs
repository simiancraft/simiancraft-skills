// A probe case for the shipped runner: why the first attempt on the covered Save button fails, in
// Playwright's own words, and what the page shows at the button's centre before and after the
// cover is lifted. It serves the shipped fixture and changes nothing.
// usage (from the root of a checkout):
//   node skills/playwright-harness/smoke/run.mjs <install>/node_modules covered-click.case.mjs
import { resolve } from 'node:path';

export default {
  context: { viewport: { width: 640, height: 360 } },
  async run({ page, serve, screenshot, note }) {
    await page.goto(`${await serve(resolve('skills/playwright-harness/smoke/fixtures/interactions'))}/patterns.html`, { waitUntil: 'load' });
    const save = page.locator('#save');
    const box = await save.boundingBox();
    const centre = [box.x + box.width / 2, box.y + box.height / 2];
    const topmost = () => page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.id, centre);
    note(`#save: isVisible ${await save.isVisible()}, isEnabled ${await save.isEnabled()}; topmost element at its centre: #${await topmost()}`);
    const error = await save.click({ timeout: 2000 }).then(() => null, (thrown) => thrown);
    note(`click({ timeout: 2000 }) on the covered #save: ${error?.name}`);
    const log = [...new Set(error.message.split('\n').map((line) => line.trim().replace(/^- /, '')).filter(Boolean))];
    for (const line of log) note(`  | ${line}`);
    note(`the page counted: ${await page.locator('#saves').textContent()}`);
    await page.locator('#saving').evaluate((cover) => cover.remove());
    note(`cover lifted; topmost element at the centre of #save: #${await topmost()}`);
    await save.click({ timeout: 2000 });
    note(`click({ timeout: 2000 }) again: landed; the page counted: ${await page.locator('#saves').textContent()}`);
    await screenshot(page, 'after-second-click');
  },
};
