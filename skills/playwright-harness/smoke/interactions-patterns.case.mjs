// references/interactions.md, "Robust patterns": the three snippets, inlined as written. The
// retried click fails its first attempt and lands its second; the consent dismissal runs on a
// visit that has a banner and on one that has none; the table extraction returns known rows.

import { checks, DONE, FIXTURE, PAGE } from './interactions.mjs';

const BANNER = [200, 0, 100]; // the fixture's consent banner
const COVER = [200, 120, 0]; // and the cover over a button that cannot be clicked yet
const ROWS = [
  ['Bolt M6', '120', '0.08'],
  ['Washer', '300', '0.02'],
  ['Hex nut', '85', '0.05'],
];

// The reference's retry, as written.
async function clickWithRetry(loc, tries = 3) {
  for (let i = 0; i < tries; i++) {
    try {
      await loc.click({ timeout: 2000 });
      return;
    } catch (e) {
      if (i === tries - 1) throw e;
    }
  }
}

export default {
  context: { viewport: { width: 640, height: 360 } },

  async run({ page, serve, screenshot, note }) {
    const { confirm, paint } = checks(note);
    const url = `${await serve(FIXTURE)}/patterns.html`;
    const at = (id) => page.locator(`#${id}`);

    // The reference's consent dismissal, as written.
    const dismissConsent = async () => {
      const consent = page.getByRole('button', { name: /accept|agree|got it/i });
      if (await consent.count())
        await consent
          .first()
          .click()
          .catch(() => {});
    };
    /** What one visit shows: the banner, the buttons the dismissal looks for, and the page's own click count. */
    const visit = async () => ({
      banners: await at('banner').count(),
      consentButtons: await page.getByRole('button', { name: /accept|agree|got it/i }).count(),
      counted: await at('clicks').textContent(),
    });

    // A first visit: the banner is there, and the dismissal clicks it away.
    await page.goto(url, { waitUntil: 'load' });
    confirm('first visit, before the dismissal', await visit(), {
      banners: 1,
      consentButtons: 1,
      counted: 'clicks: 0',
    });
    const bannerBox = await at('banner').boundingBox();
    paint(await screenshot(page, 'first-visit'), '#banner', bannerBox, BANNER);
    await dismissConsent();
    confirm('first visit, after the dismissal', await visit(), {
      banners: 0,
      consentButtons: 0,
      counted: 'clicks: 1',
    });

    // A second visit: the page kept the answer and builds no banner, and the dismissal finds
    // nothing, clicks nothing, and does not throw.
    await page.reload({ waitUntil: 'load' });
    const bannerless = { banners: 0, consentButtons: 0, counted: 'clicks: 0' };
    confirm('second visit, before the dismissal', await visit(), bannerless);
    await dismissConsent();
    confirm('second visit, after the dismissal', await visit(), bannerless);

    // The retried click. A cover intercepts the click on Save, so the first attempt times out;
    // the case lifts the cover when that attempt fails, not on a timer, so the first attempt
    // always fails and the second always lands. Each attempt's outcome is recorded on the way.
    const attempts = [];
    const recorded = (locator, afterFailure) => ({
      async click(options) {
        try {
          await locator.click(options);
          attempts.push('clicked');
        } catch (error) {
          attempts.push(error.name);
          note(`a click attempt failed: ${error.message.split('\n')[0]}`);
          await afterFailure?.();
          throw error;
        }
      },
    });
    paint(
      await screenshot(page, 'covered'),
      'the cover on #save',
      await at('saving').boundingBox(),
      COVER,
    );
    await clickWithRetry(
      recorded(at('save'), () => at('saving').evaluate((cover) => cover.remove())),
    );
    confirm('clickWithRetry on #save, attempts', attempts, ['TimeoutError', 'clicked']);
    confirm('what the page counted', await at('saves').textContent(), 'saves: 1');

    // A click that never lands is thrown once the tries run out, not swallowed.
    attempts.length = 0;
    const gaveUp = await clickWithRetry(recorded(at('stuck')), 2).then(
      () => 'returned',
      (error) => `threw ${error.name}`,
    );
    confirm('clickWithRetry on #stuck with 2 tries', gaveUp, 'threw TimeoutError');
    confirm('clickWithRetry on #stuck, attempts', attempts, ['TimeoutError', 'TimeoutError']);
    confirm('what the page counted', await at('stuck-clicks').textContent(), 'stuck clicks: 0');

    // The reference's table extraction, as written.
    const rows = await page.locator('table tbody tr').evaluateAll((trs) =>
      // biome-ignore lint/performance/useDomNodeTextContent: the reference's recipe reads rendered text, which leaves out a cell's hidden text
      trs.map((tr) => [...tr.querySelectorAll('td')].map((td) => td.innerText.trim())),
    );
    confirm('rows extracted from the table', rows, ROWS);

    const last = await screenshot(page, 'second-visit');
    paint(last, 'the place #banner had on the first visit', bannerBox, PAGE);
    paint(last, '#save', await at('save').boundingBox(), DONE);
    paint(last, 'the cover on #stuck', await at('jammed').boundingBox(), COVER);
  },
};
