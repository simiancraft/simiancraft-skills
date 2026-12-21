// flows.md, "Fill and submit a form, verify the result": fill the contact form, submit it, and
// wait on the success signal. The site holds its answer back until the case releases it, so the
// signal is shown absent while the request is in flight and the wait is shown to end on the
// signal itself; no timeout is slept through.

import { withFlowSite } from './flow-site.mjs';

const FILLED = { name: 'Ada Lovelace', email: 'ada@example.com', message: 'Hello.' };

export default {
  run: ({ page, screenshot, note }) =>
    withFlowSite(async (site) => {
      const TARGET_URL = site.url;
      const release = site.hold('/api/contact');
      const signal = page.getByText(/thank you|received/i);

      await page.goto(`${TARGET_URL}/contact`);
      await page.getByLabel('Name').fill(FILLED.name);
      await page.getByLabel('Email').fill(FILLED.email);
      await page.getByLabel('Message').fill(FILLED.message);
      await Promise.all([
        page.waitForRequest('**/api/contact'),
        page.getByRole('button', { name: /send|submit/i }).click(),
      ]);

      // In flight: the site has the request and has not answered it.
      let released = false;
      const arrived = signal.waitFor().then(() => released); // the success signal, not a timeout
      arrived.catch(() => {}); // awaited below; a check that throws first must not leave it unhandled
      const pending = await page.locator('#result').textContent();
      note(
        `in flight: status reads "${pending}", success signals on the page: ${await signal.count()}`,
      );
      if ((await signal.count()) !== 0 || site.contacts.length !== 0)
        throw new Error('the success signal showed before the site answered');

      released = true;
      release();
      if (!(await arrived)) throw new Error('the wait ended before the site answered');
      note(`after the answer: "${await signal.textContent()}"`);
      note(`the site received ${JSON.stringify(site.contacts)}`);
      if (JSON.stringify(site.contacts) !== JSON.stringify([FILLED]))
        throw new Error('the site did not receive the form as it was filled');
      (await screenshot(page.locator('#result'), 'result')).expectPixel(350, 50, [0, 110, 90]);
    }),
};
