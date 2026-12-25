// flows.md, "Crawl for broken links": the crawl over a page of links whose fates the site decides.
// It must flag the dead absolute links and spare the live one. The recipe's three caveats are
// then each shown: a host that rejects HEAD is flagged though GET finds it live; a redirect is
// followed to its target, and only an unfollowed 3xx fails `ok()`; and relative links are never
// asked for, dead or not.

import { withFlowSite } from './flow-site.mjs';

const check = (holds, message) => {
  if (!holds) throw new Error(message);
};

export default {
  run: ({ page, screenshot, note }) =>
    withFlowSite(async (site) => {
      const TARGET_URL = `${site.url}/links`;
      const refused = `http://127.0.0.1:${site.downPort}/`;

      // The recipe, as written.
      await page.goto(TARGET_URL, { waitUntil: 'load' });
      const hrefs = [
        ...new Set(
          await page.locator('a[href^="http"]').evaluateAll((as) => as.map((a) => a.href)),
        ),
      ];
      const asked = site.requests.length;
      const broken = [];
      for (const url of hrefs) {
        const r = await page.request.head(url).catch(() => null);
        // biome-ignore lint/complexity/useOptionalChain: the recipe's own line, run as flows.md has it
        if (!r || !r.ok()) broken.push({ url, status: r?.status() ?? 'ERR' });
      }

      const verdicts = hrefs.map((url) => {
        const status = broken.find((entry) => entry.url === url)?.status;
        return `${url.replace(site.url, '')} ${status === undefined ? 'live' : `BROKEN ${status}`}`;
      });
      const log = site.requests.slice(asked).map(({ method, path }) => `${method} ${path}`);
      note(
        `crawled ${hrefs.length} of ${await page.locator('a').count()} links: ${verdicts.join('; ')}`,
      );
      note(`request log: ${log.join(', ')}`);
      check(
        JSON.stringify(broken) ===
          JSON.stringify([
            { url: `${site.url}/missing`, status: 404 },
            { url: refused, status: 'ERR' },
            { url: `${site.url}/get-only`, status: 405 },
          ]),
        `the crawl flagged ${JSON.stringify(broken)}`,
      );
      check(hrefs.includes(`${site.url}/ok`), 'the crawl never saw the live link');

      // Caveat: some hosts reject HEAD. The link is live to GET, ranged to keep the answer small.
      const got = await page.request.get(`${site.url}/get-only`, {
        headers: { range: 'bytes=0-0' },
      });
      note(`/get-only: HEAD ${broken[2].status}, GET ${got.status()} ok() ${got.ok()}`);
      check(got.ok(), 'the HEAD-rejecting link is not live to GET either');

      // Caveat: 3xx. The crawl's request follows a redirect, so the log shows the target asked for
      // and the link is live; the redirect itself, unfollowed, is a 302 that fails ok().
      const followed = await page.request.head(`${site.url}/moved`);
      const raw = await page.request.head(`${site.url}/moved`, { maxRedirects: 0 });
      note(
        `/moved: followed -> ${followed.status()} ${followed.url().replace(site.url, '')} ok() ${followed.ok()}; ` +
          `unfollowed -> ${raw.status()} location ${raw.headers().location} ok() ${raw.ok()}`,
      );
      check(log.join().includes('HEAD /moved,HEAD /ok'), 'the crawl did not follow the redirect');
      check(
        followed.ok() && followed.url() === `${site.url}/ok`,
        'the followed redirect is not live',
      );
      check(raw.status() === 302 && !raw.ok(), 'the unfollowed redirect did not fail ok()');

      // Caveat: relative links are skipped by the selector. Both are dead and neither was asked for.
      const skipped = ['/missing-root-relative', '/missing-protocol-relative'];
      check(
        !skipped.some((path) => log.join().includes(path)),
        'the crawl asked for a relative link',
      );
      for (const path of skipped) {
        const direct = await page.request.head(`${site.url}${path}`);
        note(`${path}: never crawled; asked directly -> ${direct.status()}`);
        check(direct.status() === 404, `${path} is not dead; the skip hides nothing`);
      }

      (await screenshot(page.locator('#links'), 'links')).expectPixel(470, 4, [250, 240, 200]);
    }),
};
