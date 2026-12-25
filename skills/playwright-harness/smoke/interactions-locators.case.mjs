// references/interactions.md, "Address elements": each documented way of addressing an element
// resolves the one intended element, on a page that also holds eight decoys. The decoys are spread
// over seven of the eight targets; the late target has none of its own. Every resolved target is
// clicked, the page paints what was clicked, and the screenshot must show the eight targets
// painted and the eight decoys not.

import { checks, DONE, FIXTURE, IDLE } from './interactions.mjs';

/** Elements a looser locator would reach in place of a target; none of them is to be clicked. */
const DECOYS = [
  'farewell', // other visible copy
  'sign-up', // another button
  'sign-in-link', // the same name under another role
  'phone', // another labelled field
  'cancel', // another test id
  'badge-outside', // the same class outside the panel
  'remove-ada', // another button in the same row
  'remove-grace',
];

export default {
  context: { viewport: { width: 640, height: 480 } },

  async run({ page, serve, screenshot, note }) {
    const { confirm, paint } = checks(note);
    await page.goto(`${await serve(FIXTURE)}/locators.html`, { waitUntil: 'load' });

    // Made before its element exists: a locator resolves when it is used, not when it is made.
    const late = page.getByRole('button', { name: 'Late target' });
    confirm(
      "getByRole('button', { name: 'Late target' }) count, before the page adds it",
      await late.count(),
      0,
    );
    await page.getByRole('button', { name: 'Add one more' }).click();

    /** The recipe as the reference writes it, the locator it makes, and the id it must reach. */
    const targets = [
      [
        "getByRole('button', { name: 'Sign in' })",
        page.getByRole('button', { name: 'Sign in' }),
        'sign-in',
      ],
      ["getByLabel('Email')", page.getByLabel('Email'), 'email'],
      ["getByTestId('submit')", page.getByTestId('submit'), 'send'],
      ["getByText('Welcome back')", page.getByText('Welcome back'), 'greeting'],
      ["locator('css=#panel .badge')", page.locator('css=#panel .badge'), 'badge'],
      [
        `locator('xpath=//td[text()="Grace"]/following-sibling::td/button[text()="Edit"]')`,
        page.locator('xpath=//td[text()="Grace"]/following-sibling::td/button[text()="Edit"]'),
        'edit-grace',
      ],
      [
        "getByRole('row', { name: 'Ada' }).getByRole('button', { name: 'Edit' })",
        page.getByRole('row', { name: 'Ada' }).getByRole('button', { name: 'Edit' }),
        'edit-ada',
      ],
      ['the same locator for the late target, reused once the page has added it', late, 'late'],
    ];
    for (const [recipe, locator, id] of targets) {
      // The id is read only from a single match, so none or several fail here, by count.
      const count = await locator.count();
      const found = { count, id: count === 1 ? await locator.getAttribute('id') : null };
      confirm(`${recipe} resolves`, found, { count: 1, id });
      await locator.click();
    }

    const shot = await screenshot(page, 'locators');
    for (const [, locator, id] of targets) paint(shot, `#${id}`, await locator.boundingBox(), DONE);
    for (const id of DECOYS)
      paint(shot, `the decoy #${id}`, await page.locator(`#${id}`).boundingBox(), IDLE);
  },
};
