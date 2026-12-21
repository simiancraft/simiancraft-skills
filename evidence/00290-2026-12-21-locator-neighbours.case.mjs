// A probe case for the shipped runner: which elements of the shipped locators fixture share a row
// with which, once the page has added its late target. The eight ids under TARGETS are the ids the
// shipped locators case requires its eight locators to reach; every other .target element is a
// decoy. The checkout is only read.
// usage (from the root of a checkout):
//   node skills/playwright-harness/smoke/run.mjs <install>/node_modules locator-neighbours.case.mjs
import { resolve } from 'node:path';

const TARGETS = ['sign-in', 'email', 'send', 'greeting', 'badge', 'edit-grace', 'edit-ada', 'late'];

export default {
  context: { viewport: { width: 640, height: 480 } },
  async run({ page, serve, screenshot, note }) {
    await page.goto(`${await serve(resolve('skills/playwright-harness/smoke/fixtures/interactions'))}/locators.html`, { waitUntil: 'load' });
    await page.getByRole('button', { name: 'Add one more' }).click();
    const rows = await page.evaluate(() =>
      [...document.querySelectorAll('.row, tr')].map((row) => [...row.querySelectorAll('.target')].map((element) => element.id)),
    );
    let targets = 0; let decoys = 0; let withDecoy = 0; const bare = [];
    for (const ids of rows) {
      const mine = ids.filter((id) => TARGETS.includes(id));
      const others = ids.filter((id) => !TARGETS.includes(id));
      targets += mine.length; decoys += others.length;
      if (others.length) withDecoy += mine.length; else bare.push(...mine);
      note(`row: target ${mine.map((id) => `#${id}`).join(', ') || '(none)'}; decoys ${others.map((id) => `#${id}`).join(', ') || '(none)'}`);
    }
    const all = await page.locator('.target').count();
    note(`.target elements on the page: ${all}; targets ${targets}, decoys ${decoys}`);
    note(`targets that share a row with a decoy: ${withDecoy}; targets with no decoy in their row: ${bare.map((id) => `#${id}`).join(', ')}`);
    await screenshot(page, 'rows'); // the runner fails a case that reads no screenshot
    if (all !== 16 || targets !== 8 || decoys !== 8 || withDecoy !== 7 || bare.join() !== 'late') throw new Error('not eight targets and eight decoys spread over seven targets');
  },
};
