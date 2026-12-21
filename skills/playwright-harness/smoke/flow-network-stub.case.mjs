// flows.md, "Stub the network for a deterministic UI state": the items page lists what the site's
// API answers. With `page.route` fulfilling `[]` in its place, the page must render its empty
// state, and the site must see no request for the API at all.

import { ITEMS, withFlowSite } from './flow-site.mjs';

export default {
  run: ({ page, screenshot, note }) =>
    withFlowSite(async (site) => {
      const calls = () => site.requests.filter(({ path }) => path === '/api/items').length;

      // Unstubbed, the backend has items and the page lists them.
      await page.goto(`${site.url}/items`, { waitUntil: 'load' });
      await page.locator('#items li').first().waitFor();
      const listed = await page.locator('#items li').allTextContents();
      note(
        `unstubbed: [${listed.join(', ')}], empty state visible ${await page.locator('#empty').isVisible()}, API calls ${calls()}`,
      );
      if (listed.join() !== ITEMS.join() || calls() !== 1)
        throw new Error('the unstubbed page does not list what the API answers');

      // The recipe.
      await page.route('**/api/items', (route) =>
        route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }),
      );
      await page.goto(`${site.url}/items`, { waitUntil: 'load' });
      await page.getByText('No items yet').waitFor();
      const left = await page.locator('#items li').count();
      note(
        `stubbed with []: "${await page.locator('#empty').textContent()}", list items ${left}, API calls ${calls()}`,
      );
      if (left !== 0 || (await page.locator('#items').isVisible()))
        throw new Error('the stubbed page still lists items');
      if (calls() !== 1) throw new Error('the stubbed request reached the backend');
      (await screenshot(page.locator('#empty'), 'empty-state')).expectPixel(350, 50, [150, 90, 0]);
    }),
};
