// Must fail: the sub-path case, then one more 404 than it declares. The extra request ends in the
// same `/_app/app.js` as a declared one, so a declaration loose enough to match on that ending
// would let it through.

import subPath from '../static-sub-path.case.mjs';

export default {
  ...subPath,

  async run(given) {
    await subPath.run(given);
    const { page, note } = given;
    const reported = page.waitForEvent('console', (message) => message.type() === 'error');
    const status = await page.evaluate(() =>
      fetch('/other/_app/app.js').then((response) => response.status),
    );
    await reported;
    note(`extra: ${status} /other/_app/app.js`);
  },
};
