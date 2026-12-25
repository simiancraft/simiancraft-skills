// flows.md, "Tag automated traffic or inject an auth header": a context made with
// `extraHTTPHeaders` must send them on every request. Read back, through
// `route.request().headers()` or on the server, the key is lowercase, and the title-cased key the
// context was given finds nothing. The run's default context is the control: it sends neither.

import { withFlowSite } from './flow-site.mjs';

const AUTH = 'Bearer flow-smoke';

export default {
  run: ({ page, newContext, screenshot, note }) =>
    withFlowSite(async (site) => {
      // The recipe, with the auth header given outright in place of the environment's.
      const ctx = await newContext({
        extraHTTPHeaders: {
          'X-Automated-By': 'playwright',
          Authorization: AUTH,
        },
      });
      const tagged = await ctx.newPage();
      let routed;
      await tagged.route('**/api/echo', (route) => {
        routed = route.request().headers();
        return route.continue();
      });
      const [answered] = await Promise.all([
        tagged.waitForResponse('**/api/echo'),
        tagged.goto(`${site.url}/headers`, { waitUntil: 'load' }),
      ]);
      const { headers: served, wire } = await answered.json();
      await tagged.locator('#echo[data-loaded]').waitFor();

      const names = (headers) =>
        Object.keys(headers).filter((name) => /automated|authorization/i.test(name));
      note(`set on the context: X-Automated-By, Authorization`);
      note(`route.request().headers(): ${names(routed).join(', ')}`);
      note(
        `the server's parsed headers: ${names(served).join(', ')}; names on the wire: ${wire.filter((name) => /automated|authorization/i.test(name)).join(', ')}`,
      );
      note(
        `echoed: x-automated-by: ${served['x-automated-by']}, authorization: ${served.authorization}`,
      );
      for (const [where, headers] of [
        ['route.request().headers()', routed],
        ['the server', served],
      ]) {
        if (headers['x-automated-by'] !== 'playwright' || headers.authorization !== AUTH)
          throw new Error(`${where} did not see the extra headers under lowercase keys`);
        if ('X-Automated-By' in headers || 'Authorization' in headers)
          throw new Error(`${where} reports a title-cased key`);
      }
      // Every request of the context carries them: the document as well as the fetch.
      const document = site.requests.find(({ path }) => path === '/headers');
      if (document.headers['x-automated-by'] !== 'playwright')
        throw new Error('the navigation request did not carry the extra header');
      if (!(await tagged.locator('#echo').textContent()).includes('x-automated-by: playwright'))
        throw new Error('the page does not show the echoed header');
      (await screenshot(tagged.locator('#echo'), 'echo')).expectPixel(470, 4, [60, 40, 120]);

      // The control: a context without the option sends neither header.
      const [plain] = await Promise.all([
        page.waitForResponse('**/api/echo'),
        page.goto(`${site.url}/headers`, { waitUntil: 'load' }),
      ]);
      const { headers: bare } = await plain.json();
      note(`default context: [${names(bare).join(', ')}]`);
      if (names(bare).length > 0) throw new Error('a context without the option sent the headers');
    }),
};
