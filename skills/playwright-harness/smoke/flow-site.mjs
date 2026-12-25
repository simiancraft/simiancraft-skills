// The flow site: one small local web site for the recipes in ../references/flows.md, with every
// response under the case's control. `python3 -m http.server` only serves files; these recipes
// need a login that sets a session, a form post, a route that rejects HEAD, a redirect, an
// endpoint that echoes its request headers, and a log of what was asked for. The site runs inside
// the case's own process on a port the operating system picks, bound to loopback. Nothing here
// touches Playwright, so the gate tests it without a browser.

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import net from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PAGES = fileURLToPath(new URL('./fixtures/flows', import.meta.url));

/** The one account the site signs in: the defaults the login recipe falls back to. */
export const ACCOUNT = { email: 'test@example.com', password: 'password123' };
/** What `/api/items` answers when nothing stubs it. */
export const ITEMS = ['Alpha', 'Bravo', 'Charlie'];
/** The colours of the home page's three panels, in document order. */
export const PANELS = [
  [200, 40, 40],
  [40, 160, 60],
  [40, 80, 200],
];

/**
 * One answer. `html`, `json`, and `text` are alternatives for the body; none means no body.
 * @typedef {{ status?: number, headers?: Record<string, string>, html?: string, json?: unknown, text?: string }} Reply
 */

/**
 * One request as the site received it. `headers` is Node's parsed form, keys lowercased.
 * @typedef {{ method: string, path: string, headers: import('node:http').IncomingHttpHeaders }} Seen
 */

/**
 * A page from fixtures/flows, with each `{{name}}` replaced by `values[name]`.
 * @param {string} name
 * @param {Record<string, string | number>} [values]
 * @returns {Reply}
 */
function page(name, values = {}) {
  const html = readFileSync(join(PAGES, `${name}.html`), 'utf8');
  return { html: html.replace(/\{\{(\w+)\}\}/g, (_, key) => String(values[key])) };
}

/**
 * Reads a request body to its end.
 * @param {import('node:http').IncomingMessage} request
 * @returns {Promise<string>}
 */
async function bodyOf(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * Starts the flow site. `url` is its origin and `port` its port. `downPort` is a loopback port
 * that refuses connections for as long as the site is up: it is the local end of a connection the
 * site holds open, so nothing listens on it and nothing else can take it.
 * `requests` logs every request in arrival order; `logins` counts accepted sign-ins; `contacts`
 * holds each contact form the site accepted. `hold(path)` makes the site keep every answer for
 * `path` back until the function it returns is called. `stop` ends the site.
 * @returns {Promise<{
 *   url: string,
 *   port: number,
 *   downPort: number,
 *   requests: Seen[],
 *   contacts: unknown[],
 *   readonly logins: number,
 *   hold: (path: string) => () => void,
 *   stop: () => Promise<void>,
 * }>}
 */
export async function startFlowSite() {
  /** @type {Seen[]} */
  const requests = [];
  /** @type {unknown[]} */
  const contacts = [];
  /** @type {Set<string>} */
  const sessions = new Set();
  /** @type {Map<string, { until: Promise<void>, release: () => void }>} */
  const held = new Map();
  let [logins, port, downPort] = [0, 0, 0];

  /**
   * @param {string} method
   * @param {string} path
   * @param {import('node:http').IncomingMessage} request
   * @param {string} body
   * @returns {Reply}
   */
  function answer(method, path, request, body) {
    const reading = method === 'GET' || method === 'HEAD';
    const origin = `http://127.0.0.1:${port}`;

    if (path === '/login' && method === 'POST') {
      const form = new URLSearchParams(body);
      if (form.get('email') !== ACCOUNT.email || form.get('password') !== ACCOUNT.password)
        return { status: 401, text: 'wrong email or password' };
      logins += 1;
      const session = randomUUID();
      sessions.add(session);
      return {
        status: 303,
        headers: { location: '/dashboard', 'set-cookie': `session=${session}; Path=/; HttpOnly` },
      };
    }
    if (path === '/api/contact' && method === 'POST') {
      const contact = JSON.parse(body);
      contacts.push(contact);
      return { json: { received: true, name: contact.name } };
    }
    // A host that answers GET and rejects HEAD, as the link-crawl recipe warns some do.
    if (path === '/get-only' && method === 'HEAD')
      return { status: 405, headers: { allow: 'GET' } };
    if (!reading) return { status: 404, text: 'not found' };

    if (path === '/') return page('index');
    if (path === '/login') return page('login');
    if (path === '/dashboard') {
      const session = /(?:^|;\s*)session=([^;]+)/.exec(request.headers.cookie ?? '')?.[1];
      if (!session || !sessions.has(session))
        return { status: 302, headers: { location: '/login' } };
      return page('dashboard', { email: ACCOUNT.email });
    }
    if (path === '/contact') return page('contact');
    if (path === '/links') return page('links', { origin, port, downPort });
    if (path === '/ok' || path === '/get-only') return { html: '<!doctype html><p>ok</p>' };
    if (path === '/moved') return { status: 302, headers: { location: '/ok' } };
    if (path === '/items') return page('items');
    if (path === '/api/items') return { json: ITEMS };
    if (path === '/headers') return page('headers');
    if (path === '/api/echo') {
      // `headers` is the parsed form a server framework hands over; `wire` keeps the names as sent.
      const wire = request.rawHeaders.filter((_, index) => index % 2 === 0);
      return { json: { headers: request.headers, wire } };
    }
    return { status: 404, text: 'not found' };
  }

  const server = createServer(async (request, response) => {
    const method = request.method ?? 'GET';
    const path = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
    requests.push({ method, path, headers: request.headers });
    try {
      const body = await bodyOf(request);
      await held.get(path)?.until;
      const { status = 200, headers = {}, html, json, text } = answer(method, path, request, body);
      const [type, payload] =
        html !== undefined
          ? ['text/html; charset=utf-8', html]
          : json !== undefined
            ? ['application/json', JSON.stringify(json)]
            : ['text/plain; charset=utf-8', text ?? ''];
      response.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', ...headers });
      response.end(method === 'HEAD' ? undefined : payload);
    } catch (error) {
      response.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
      response.end(error instanceof Error ? error.message : String(error));
    }
  });

  await new Promise((ready, fail) => {
    server.once('error', fail);
    server.listen(0, '127.0.0.1', () => ready(undefined));
  });
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('the flow site has no port');
  port = address.port;

  // The down port: the local end of a connection that is never written to. The port is in use, so
  // nothing else can bind it, and nothing accepts on it, so a connection to it is refused. Its
  // far end is a listener of its own, not the site, which would time an idle connection out.
  /** @type {import('node:net').Socket[]} */
  const peers = [];
  const anchor = net.createServer((peer) => peers.push(peer));
  await new Promise((ready, fail) => {
    anchor.once('error', fail);
    anchor.listen(0, '127.0.0.1', () => ready(undefined));
  });
  const anchored = anchor.address();
  if (anchored === null || typeof anchored === 'string')
    throw new Error('the flow site has no anchor for its down port');
  const holder = net.connect(anchored.port, '127.0.0.1');
  await new Promise((connected, fail) => {
    holder.once('error', fail);
    holder.once('connect', () => connected(undefined));
  });
  holder.on('error', () => {}); // a reset as the site stops is not a failure
  if (holder.localPort === undefined) throw new Error('the flow site has no down port');
  downPort = holder.localPort;

  return {
    url: `http://127.0.0.1:${port}`,
    port,
    downPort,
    requests,
    contacts,
    get logins() {
      return logins;
    },
    hold(path) {
      /** @type {() => void} */
      let release = () => {};
      const until = new Promise((resolve) => {
        release = () => resolve(undefined);
      });
      held.set(path, { until, release });
      return () => {
        if (held.get(path)?.until === until) held.delete(path);
        release();
      };
    },
    async stop() {
      for (const { release } of held.values()) release();
      held.clear();
      for (const end of [holder, ...peers]) end.destroy();
      const closed = [anchor, server].map(
        (listener) => new Promise((done) => listener.close(() => done(undefined))),
      );
      // A browser that is still open keeps its connections alive; close does not wait for them.
      server.closeAllConnections();
      await Promise.all(closed);
    },
  };
}

/**
 * Starts the flow site, runs `work` against it, and stops it whatever `work` did.
 * @template T
 * @param {(site: Awaited<ReturnType<typeof startFlowSite>>) => Promise<T>} work
 * @returns {Promise<T>}
 */
export async function withFlowSite(work) {
  const site = await startFlowSite();
  try {
    return await work(site);
  } finally {
    await site.stop();
  }
}

/**
 * The layout a screenshot shows, read from its pixels: the rows of panels, top to bottom, each row
 * the panels met left to right, as indexes into `palette`. Three panels side by side read
 * `[[0, 1, 2]]`; two above one read `[[0, 1], [2]]`; stacked, `[[0], [1], [2]]`. Pixels of no
 * panel colour (the page behind, text, a blended edge) are passed over, and every `step`th pixel
 * is sampled each way.
 * @param {{ width: number, height: number, pixel: (x: number, y: number) => number[] }} image
 * @param {number[][]} palette one `[r, g, b]` per panel
 * @param {number} [step]
 * @returns {number[][]}
 */
export function panelRows(image, palette, step = 4) {
  /** @param {number[]} pixel */
  const panelOf = (pixel) =>
    palette.findIndex((colour) => colour.every((value, c) => Math.abs(value - pixel[c]) <= 8));

  /** @type {number[][]} */
  const rows = [];
  for (let y = 0; y < image.height; y += step) {
    /** @type {number[]} */
    const across = [];
    for (let x = 0; x < image.width; x += step) {
      const panel = panelOf(image.pixel(x, y));
      if (panel !== -1 && across.at(-1) !== panel) across.push(panel);
    }
    if (across.length > 0 && rows.at(-1)?.join() !== across.join()) rows.push(across);
  }
  return rows;
}
