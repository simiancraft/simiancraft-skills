// A probe case for the shipped runner: what the time printed by the waits case is made of, and why
// the three waitFor calls print a longer time than the other click-triggered waits. It serves the
// shipped waits fixture unchanged. An init script, added by this probe to the page it drives,
// replaces the fixture's 300 ms timer with the delay under test and records, inside the page, when
// the click arrived and when the timer fired. The checkout is only read.
//
// For each delay and each wait, exactly as the shipped case's drive() does it, the wait is started
// first and settled with the click through Promise.all. Three times are taken from before
// Promise.all: when click() settled, when the wait settled, and when both had (the figure the
// shipped case prints).
// usage (from the root of a checkout):
//   node skills/playwright-harness/smoke/run.mjs <install>/node_modules wait-timing.case.mjs
import { resolve } from 'node:path';

const DELAYS = [0, 100, 200, 250, 300, 500, 800, 1300];
const WAITS = [
  ["#panel.waitFor({ state: 'visible' })", 'Show the panel', (page) => page.locator('#panel').waitFor({ state: 'visible' })],
  ["#note.waitFor({ state: 'attached' })", 'Attach the note', (page) => page.locator('#note').waitFor({ state: 'attached' })],
  ["#spinner.waitFor({ state: 'hidden' })", 'Hide the spinner', (page) => page.locator('#spinner').waitFor({ state: 'hidden' })],
  ['waitForResponse(/api/me, ok)', 'Load the profile', (page) => page.waitForResponse((r) => r.url().includes('/api/me') && r.ok())],
  ['waitForFunction(window.__ready === true)', 'Prepare', (page) => page.waitForFunction(() => window.__ready === true)],
];

export default {
  context: { viewport: { width: 640, height: 360 } },
  async run({ page, serve, screenshot, note }) {
    const base = await serve(resolve('skills/playwright-harness/smoke/fixtures/interactions'));
    await page.addInitScript(() => {
      const delay = Number(new URLSearchParams(location.search).get('delay'));
      const real = window.setTimeout;
      window.setTimeout = (fn, ms, ...rest) =>
        real(() => { window.__firedAt = performance.now(); fn(); }, ms === 300 ? delay : ms, ...rest);
      document.addEventListener('click', () => { window.__clickAt = performance.now(); }, true);
    });
    const ms = (n) => String(Math.round(n)).padStart(5);
    const waitSettled = {};
    note('delay = the page timer between the click and the change (300 in the shipped fixture); all times in ms');
    note('delay | in page, click to timer | click() settled | wait settled | both settled (what the case prints) | wait');
    for (const delay of DELAYS) {
      for (const [recipe, button, wait] of WAITS) {
        await page.goto(`${base}/waits.html?delay=${delay}`, { waitUntil: 'load' });
        const t0 = performance.now();
        let clickAt; let waitAt;
        await Promise.all([
          wait(page).then(() => { waitAt = performance.now() - t0; }),
          page.getByRole('button', { name: button }).click().then(() => { clickAt = performance.now() - t0; }),
        ]);
        const both = performance.now() - t0;
        const inPage = await page.evaluate(() => window.__firedAt - window.__clickAt);
        (waitSettled[recipe] ??= []).push(Math.round(waitAt));
        note(`${ms(delay)} | ${ms(inPage)} | ${ms(clickAt)} | ${ms(waitAt)} | ${ms(both)} | ${recipe}`);
      }
    }
    note(`when each wait settled, by delay ${JSON.stringify(DELAYS)}:`);
    for (const [recipe, times] of Object.entries(waitSettled)) note(`  ${JSON.stringify(times)}  ${recipe}`);
    await screenshot(page, 'last-page'); // the runner fails a case that reads no screenshot
  },
};
