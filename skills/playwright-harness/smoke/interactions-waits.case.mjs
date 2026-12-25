// references/interactions.md, "Wait on conditions, never the clock". Six of the documented waits
// are triggered by a click: the wait is started on a page still in its old state, a button is
// clicked, the button acts 300 ms later, and the state is read again once the wait and the click
// have both settled. The seventh, waitForLoadState('networkidle'), has no click of its own: it is
// called once waitForURL has resolved, on a page that starts its requests at its load event. A
// wait that returned early would be read in the old state, or with requests still to come, and
// fail the case.

import { checks, DONE, FIXTURE, PAGE } from './interactions.mjs';

const WANTED_FETCHES = 3; // arrived.html starts this many requests, the first at its load event

export default {
  context: { viewport: { width: 640, height: 360 } },

  async run({ page, serve, screenshot, note }) {
    const { confirm, paint } = checks(note);
    await page.goto(`${await serve(FIXTURE)}/waits.html`, { waitUntil: 'load' });
    const at = (id) => page.locator(`#${id}`);

    /**
     * One wait: read the old state, start the wait, click the button that changes the page, and
     * read the new state once the wait has resolved. The wait is started first and settled with
     * the click, so a response cannot arrive before something is waiting for it. The time printed
     * runs from before the wait is started until the wait and the click have both settled; it is
     * the two together, not the wait alone and not the time since the click.
     */
    const drive = async ({ recipe, button, wait, signal, read: [what, reading], change }) => {
      confirm(`before ${recipe}, ${what}`, await reading(), change[0]);
      const started = Date.now();
      const [resolved] = await Promise.all([
        wait(),
        page.getByRole('button', { name: button }).click(),
      ]);
      const took = `the click on "${button}" and the wait together took ${Date.now() - started} ms`;
      if (signal) confirm(`${recipe} (${took}) resolved with`, resolved, signal);
      else note(`${recipe} resolved; ${took}`);
      confirm(`after ${recipe}, ${what}`, await reading(), change[1]);
    };

    const spinnerBox = await at('spinner').boundingBox();
    await drive({
      recipe: "#panel.waitFor({ state: 'visible' })",
      button: 'Show the panel',
      wait: () => at('panel').waitFor({ state: 'visible' }),
      read: ['#panel isVisible', () => at('panel').isVisible()],
      change: [false, true],
    });
    await drive({
      recipe: "#note.waitFor({ state: 'attached' })",
      button: 'Attach the note',
      wait: () => at('note').waitFor({ state: 'attached' }),
      read: ['#note count', () => at('note').count()],
      change: [0, 1],
    });
    await drive({
      recipe: "#spinner.waitFor({ state: 'hidden' })",
      button: 'Hide the spinner',
      wait: () => at('spinner').waitFor({ state: 'hidden' }),
      read: ['#spinner isVisible', () => at('spinner').isVisible()],
      change: [true, false],
    });
    await drive({
      recipe: "waitForResponse((r) => r.url().includes('/api/me') && r.ok())",
      button: 'Load the profile',
      wait: async () => {
        const response = await page.waitForResponse((r) => r.url().includes('/api/me') && r.ok());
        const answer = `${response.status()} ${new URL(response.url()).pathname}`;
        return `${answer} ${JSON.stringify(await response.json())}`;
      },
      signal: '200 /api/me.json {"name":"Ada Lovelace"}',
      read: ['#profile textContent', () => at('profile').textContent()],
      change: ['', 'Ada Lovelace'],
    });
    await drive({
      recipe: 'waitForFunction(() => window.__ready === true)',
      button: 'Prepare',
      wait: () => page.waitForFunction(() => window.__ready === true),
      read: ['window.__ready === true', () => page.evaluate(() => window.__ready === true)],
      change: [false, true],
    });

    // The page after its five changes: what appeared is painted, and where the spinner was is bare.
    const changed = await screenshot(page, 'waits');
    for (const id of ['panel', 'note', 'profile', 'ready'])
      paint(changed, `#${id}`, await at(id).boundingBox(), DONE);
    paint(changed, 'the place #spinner left', spinnerBox, PAGE);

    await drive({
      recipe: "waitForURL('**/arrived.html')",
      button: 'Leave',
      wait: () => page.waitForURL('**/arrived.html'),
      read: ['the page path', () => new URL(page.url()).pathname],
      change: ['/waits.html', '/arrived.html'],
    });

    // waitForLoadState('networkidle'): not one of the click-triggered waits above. Nothing is
    // clicked for it; it is called once waitForURL has resolved. waitForURL has already waited for
    // the load event, and at that event arrived.html had fetched nothing; it starts its requests
    // then. The network is idle only after the last of them, so the page must by then show them
    // all. The time printed is this wait alone.
    const started = Date.now();
    await page.waitForLoadState('networkidle');
    note(
      `waitForLoadState('networkidle'), called with no click once waitForURL had resolved, took ${Date.now() - started} ms`,
    );
    confirm(
      'what the page had fetched at its load event',
      await at('at-load').textContent(),
      `fetched 0 of ${WANTED_FETCHES} at load`,
    );
    confirm(
      "after waitForLoadState('networkidle'), #fetched",
      await at('fetched').textContent(),
      `fetched ${WANTED_FETCHES} of ${WANTED_FETCHES}`,
    );
    paint(await screenshot(page, 'arrived'), '#fetched', await at('fetched').boundingBox(), DONE);
  },
};
