import { afterEach, describe, expect, it } from 'bun:test';
import net from 'node:net';
import { ACCOUNT, ITEMS, PANELS, panelRows, startFlowSite, withFlowSite } from './flow-site.mjs';

type Site = Awaited<ReturnType<typeof startFlowSite>>;

const started: Site[] = [];
afterEach(async () => {
  await Promise.all(started.splice(0).map((site) => site.stop()));
});

/** A flow site that is stopped when the test ends. */
async function site(): Promise<Site> {
  const made = await startFlowSite();
  started.push(made);
  return made;
}

/** Whether something accepts a connection on a loopback port. */
function accepts(port: number): Promise<boolean> {
  return new Promise((done) => {
    const socket = net.connect(port, '127.0.0.1');
    socket.once('connect', () => {
      socket.destroy();
      done(true);
    });
    socket.once('error', () => done(false));
  });
}

/** Sends one request as written, byte for byte, and resolves to the whole answer. */
function raw(port: number, request: string): Promise<string> {
  return new Promise((done, fail) => {
    const socket = net.connect(port, '127.0.0.1', () => socket.write(request));
    let answer = '';
    socket.on('data', (chunk) => {
      answer += chunk;
    });
    socket.once('end', () => done(answer));
    socket.once('error', fail);
  });
}

/** Signs in with `password` and resolves to the answer, unfollowed. */
function signIn(to: Site, password: string): Promise<Response> {
  return fetch(`${to.url}/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ email: ACCOUNT.email, password }).toString(),
    redirect: 'manual',
  });
}

describe('the flow site', () => {
  it('serves every page the flow recipes drive', async () => {
    const { url } = await site();
    for (const path of ['/', '/login', '/contact', '/links', '/items', '/headers']) {
      const response = await fetch(`${url}${path}`);
      expect([path, response.status]).toEqual([path, 200]);
      expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8');
      expect(await response.text()).toContain('<title>');
    }
  });

  it('answers 404 for what it does not serve, to GET and to HEAD', async () => {
    const { url } = await site();
    expect((await fetch(`${url}/missing`)).status).toBe(404);
    expect((await fetch(`${url}/missing`, { method: 'HEAD' })).status).toBe(404);
    expect((await fetch(`${url}/`, { method: 'POST' })).status).toBe(404);
  });

  it('counts a login only when the account matches', async () => {
    const made = await site();
    const refused = await signIn(made, 'wrong');
    expect(refused.status).toBe(401);
    expect(refused.headers.get('set-cookie')).toBeNull();
    expect(made.logins).toBe(0);

    const accepted = await signIn(made, ACCOUNT.password);
    expect(accepted.status).toBe(303);
    expect(accepted.headers.get('location')).toBe('/dashboard');
    expect(accepted.headers.get('set-cookie')).toMatch(/^session=[\w-]+; Path=\/; HttpOnly$/);
    expect(made.logins).toBe(1);
  });

  it('opens the dashboard to a session it issued and to no other', async () => {
    const made = await site();
    const cookie = (await signIn(made, ACCOUNT.password)).headers.get('set-cookie')!.split(';')[0]!;
    const dashboard = (headers: Record<string, string>) =>
      fetch(`${made.url}/dashboard`, { headers, redirect: 'manual' });

    const signedIn = await dashboard({ cookie });
    expect(signedIn.status).toBe(200);
    expect(await signedIn.text()).toContain(`Signed in as ${ACCOUNT.email}`);

    const strangers = [{}, { cookie: 'session=made-up' }, { cookie: `other=1; ${cookie}x` }];
    for (const headers of strangers as Record<string, string>[]) {
      const turnedAway = await dashboard(headers);
      expect(turnedAway.status).toBe(302);
      expect(turnedAway.headers.get('location')).toBe('/login');
    }
    expect((await dashboard({ cookie: `other=1; ${cookie}` })).status).toBe(200);
    expect(made.logins).toBe(1);
  });

  it('keeps an answer back until the hold is released', async () => {
    const made = await site();
    const release = made.hold('/api/contact');
    const filled = { name: 'Ada Lovelace', email: 'ada@example.com', message: 'Hello.' };
    let settled = false;
    const posted = fetch(`${made.url}/api/contact`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(filled),
    }).finally(() => {
      settled = true;
    });

    // The request has arrived, and other paths are still answered, while this one waits.
    while (!made.requests.some(({ path }) => path === '/api/contact')) await Bun.sleep(1);
    expect((await fetch(`${made.url}/ok`)).status).toBe(200);
    expect(settled).toBe(false);
    expect(made.contacts).toEqual([]);

    release();
    expect(await (await posted).json()).toEqual({ received: true, name: 'Ada Lovelace' });
    expect(made.contacts).toEqual([filled]);

    // Released, the path is answered at once again.
    const again = await fetch(`${made.url}/api/contact`, { method: 'POST', body: '{"name":"B"}' });
    expect(await again.json()).toEqual({ received: true, name: 'B' });
  });

  it('rejects HEAD on the one path that answers only GET', async () => {
    const { url } = await site();
    const head = await fetch(`${url}/get-only`, { method: 'HEAD' });
    expect(head.status).toBe(405);
    expect(head.headers.get('allow')).toBe('GET');
    expect((await fetch(`${url}/get-only`)).status).toBe(200);

    const live = await fetch(`${url}/ok`, { method: 'HEAD' });
    expect(live.status).toBe(200);
    expect(await live.text()).toBe('');
  });

  it('answers /moved with a redirect to a live page', async () => {
    const { url } = await site();
    const unfollowed = await fetch(`${url}/moved`, { method: 'HEAD', redirect: 'manual' });
    expect(unfollowed.status).toBe(302);
    expect(unfollowed.headers.get('location')).toBe('/ok');
    const followed = await fetch(`${url}/moved`);
    expect([followed.status, followed.url]).toEqual([200, `${url}/ok`]);
  });

  it('writes its own origin and its down port into the links page', async () => {
    const { url, port, downPort } = await site();
    const hrefs = [...(await (await fetch(`${url}/links`)).text()).matchAll(/href="([^"]+)"/g)];
    expect(hrefs.map((match) => match[1])).toEqual([
      `${url}/ok`,
      `${url}/missing`,
      `http://127.0.0.1:${downPort}/`,
      `${url}/get-only`,
      `${url}/moved`,
      '/missing-root-relative',
      `//127.0.0.1:${port}/missing-protocol-relative`,
    ]);
  });

  it('holds a port down while its own port is up', async () => {
    const { port, downPort } = await site();
    expect(downPort).not.toBe(port);
    expect(await accepts(port)).toBe(true);
    expect(await accepts(downPort)).toBe(false);

    // And nothing else can take it: the port is in use, though nothing listens on it.
    const taken = await new Promise((done) => {
      const other = net.createServer();
      other.once('error', (error: NodeJS.ErrnoException) => done(error.code));
      other.listen(downPort, '127.0.0.1', () => other.close(() => done('listening')));
    });
    expect(taken).toBe('EADDRINUSE');
  });

  it('answers the items and echoes request headers under lowercase keys', async () => {
    const { url, port } = await site();
    expect(await (await fetch(`${url}/api/items`)).json()).toEqual(ITEMS);

    const answer = await raw(
      port,
      'GET /api/echo HTTP/1.1\r\nHost: flow\r\nX-Automated-By: playwright\r\nConnection: close\r\n\r\n',
    );
    const echo = JSON.parse(answer.slice(answer.indexOf('{'), answer.lastIndexOf('}') + 1));
    expect(echo.headers['x-automated-by']).toBe('playwright');
    expect(echo.headers['X-Automated-By']).toBeUndefined();
    expect(echo.wire).toContain('X-Automated-By');
  });

  it('logs each request with its method, path, and headers, in arrival order', async () => {
    const made = await site();
    await fetch(`${made.url}/ok?from=test`, { method: 'HEAD' });
    await fetch(`${made.url}/missing`, { headers: { 'x-test': 'yes' } });
    expect(made.requests.map(({ method, path }) => `${method} ${path}`)).toEqual([
      'HEAD /ok',
      'GET /missing',
    ]);
    expect(made.requests[1]!.headers['x-test']).toBe('yes');
  });

  it('stops with a connection open and an answer held', async () => {
    const made = await startFlowSite();
    made.hold('/ok');
    const waiting = fetch(`${made.url}/ok`).then(
      (response) => response.status,
      () => 'dropped',
    );
    while (made.requests.length === 0) await Bun.sleep(1);

    await made.stop();
    expect(['dropped', 200]).toContain(await waiting);
    expect(await accepts(made.port)).toBe(false);
  });
});

describe('withFlowSite', () => {
  it('hands the work a running site and resolves to what the work returns', async () => {
    const status = await withFlowSite(async ({ url }) => (await fetch(`${url}/ok`)).status);
    expect(status).toBe(200);
  });

  it('stops the site when the work throws', async () => {
    let port = 0;
    const failing = withFlowSite(async (made) => {
      port = made.port;
      throw new Error('the work failed');
    });
    await expect(failing).rejects.toThrow('the work failed');
    expect(await accepts(port)).toBe(false);
  });
});

describe('panelRows', () => {
  const WHITE = [255, 255, 255];
  const [R, G, B] = PANELS as [number[], number[], number[]];

  /** An image of `cell` pixel squares, one per entry of `grid`. */
  function image(grid: number[][][], cell = 8) {
    return {
      width: grid[0]!.length * cell,
      height: grid.length * cell,
      pixel: (x: number, y: number) => grid[Math.floor(y / cell)]![Math.floor(x / cell)]!,
    };
  }

  it('reads three panels side by side as one row', () => {
    expect(panelRows(image([[R, R, G, G, B, B]]), PANELS)).toEqual([[0, 1, 2]]);
  });

  it('reads two panels above one as two rows', () => {
    const grid = [
      [R, R, G, G],
      [R, R, G, G],
      [B, B, WHITE, WHITE],
    ];
    expect(panelRows(image(grid), PANELS)).toEqual([[0, 1], [2]]);
  });

  it('reads stacked panels as one row each', () => {
    expect(panelRows(image([[R], [G], [B]]), PANELS)).toEqual([[0], [1], [2]]);
  });

  it('passes over pixels of no panel colour, between panels and inside one', () => {
    const grid = [
      [WHITE, WHITE, WHITE, WHITE, WHITE],
      [R, WHITE, R, WHITE, G],
      [WHITE, WHITE, WHITE, WHITE, WHITE],
    ];
    expect(panelRows(image(grid), PANELS)).toEqual([[0, 1]]);
    expect(panelRows(image([[WHITE, WHITE]]), PANELS)).toEqual([]);
  });

  it('takes a colour within 8 of a panel on every channel, and no further', () => {
    const near = R.map((value) => value + 8);
    const far = [R[0]! + 9, R[1]!, R[2]!];
    expect(panelRows(image([[near, G]]), PANELS)).toEqual([[0, 1]]);
    expect(panelRows(image([[far, G]]), PANELS)).toEqual([[1]]);
  });

  it('samples every step-th pixel each way', () => {
    // One pixel cells: the green column and the blue row sit between the samples of step 2.
    const grid = [
      [R, G, R],
      [B, B, B],
      [R, G, R],
    ];
    expect(panelRows(image(grid, 1), PANELS, 2)).toEqual([[0]]);
    expect(panelRows(image(grid, 1), PANELS, 1)).toEqual([[0, 1, 0], [2], [0, 1, 0]]);
  });
});
