// A probe, not a shipped case: what the link-crawl recipe's request does with each kind of 3xx.
// It starts its own small site (every answer decided here), then asks each path three ways: the
// recipe's `page.request.head(url)`, the same with `maxRedirects: 0`, and a GET. Run it through the
// shipped runner from the root of a checkout:
//   node skills/playwright-harness/smoke/run.mjs <install>/node_modules <this file>
import { createServer } from 'node:http';

const ROUTES = {
  '/ok': [200, {}],
  '/gone': [404, {}],
  '/r301': [301, { location: '/ok' }],
  '/r302': [302, { location: '/ok' }],
  '/r303': [303, { location: '/ok' }],
  '/r307': [307, { location: '/ok' }],
  '/r308': [308, { location: '/ok' }],
  '/to-dead': [302, { location: '/gone' }],
  '/chain': [302, { location: '/r301' }],
  '/no-location': [302, {}],
  '/r300': [300, {}],
  '/r304': [304, {}],
  '/again': [302, { location: '/again' }],
};

export default {
  run: async ({ page, screenshot, note }) => {
    const log = [];
    const server = createServer((request, response) => {
      const path = new URL(request.url, 'http://127.0.0.1').pathname;
      log.push(`${request.method} ${path}`);
      const [status, headers] = ROUTES[path] ?? [404, {}];
      response.writeHead(status, headers);
      response.end();
    });
    await new Promise((ready) => server.listen(0, '127.0.0.1', ready));
    const origin = `http://127.0.0.1:${server.address().port}`;
    await page.goto(`${origin}/ok`);
    // The runner's gate wants one screenshot read; this one is of a plain green page.
    await page.setContent('<body style="margin:0;background:rgb(0,128,0)">');
    (await screenshot(page, 'probe')).expectPixel(4, 4, [0, 128, 0]);
    const said = (r) => `${r.status()} ok() ${r.ok()} at ${r.url().replace(origin, '')}`;
    const tried = (work) => work.then(said, (error) => `THREW ${error.message.split('\n')[0].replace(origin, '')}`);
    try {
      for (const path of Object.keys(ROUTES)) {
        const [status, headers] = ROUTES[path];
        const from = log.length;
        // The recipe's two lines, as flows.md has them.
        const r = await page.request.head(`${origin}${path}`).catch(() => null);
        const verdict = !r || !r.ok() ? `BROKEN ${r?.status() ?? 'ERR'}` : 'live';
        const asked = log.slice(from).join(', ');
        const followed = await tried(page.request.head(`${origin}${path}`));
        const unfollowed = await tried(page.request.head(`${origin}${path}`, { maxRedirects: 0 }));
        const got = await tried(page.request.get(`${origin}${path}`));
        note(`${path} answers ${status}${headers.location ? ` location ${headers.location}` : ''}`);
        note(`    the recipe: ${verdict}; the site was asked: ${asked.length > 80 ? `${asked.slice(0, 80)}... (${log.length - from} requests)` : asked}`);
        note(`    head, followed:   ${followed}`);
        note(`    head, maxRedirects 0: ${unfollowed}`);
        note(`    get, followed:    ${got}`);
      }
    } finally {
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
    }
  },
};
