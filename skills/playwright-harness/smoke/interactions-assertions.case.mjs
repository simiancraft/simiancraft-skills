// references/interactions.md, "Assert (raw playwright, no `expect`)": each documented read returns
// the known state of a controlled page, then the new state after the page and the script change
// it. The yes-or-no reads are each made on an element that answers yes and on one that answers
// no, the count on a match and on no match, and the attribute on one that is set and one that is
// not, so one of those reads that always answered the same way would fail. The two text reads
// have no such pair: both are made on #total alone, where a hidden span makes them differ. Nor
// has inputValue: it is read on three controls that all hold a value. Nothing here comes from
// @playwright/test.

import { checks, DONE, FIXTURE, IDLE } from './interactions.mjs';

export default {
  context: { viewport: { width: 640, height: 400 } },

  async run({ page, serve, screenshot, note }) {
    const { confirm, paint } = checks(note);
    await page.goto(`${await serve(FIXTURE)}/assertions.html`, { waitUntil: 'load' });
    const at = (id) => page.locator(`#${id}`);

    /** What is read, how, and its value before and after the change. */
    const reads = [
      ['#fruits li count', () => page.locator('#fruits li').count(), 3, 4],
      ['#fruits .missing count', () => page.locator('#fruits .missing').count(), 0, 0],
      ['#shown isVisible', () => at('shown').isVisible(), true, true],
      ['#concealed isVisible', () => at('concealed').isVisible(), false, true],
      ['#absent isVisible', () => at('absent').isVisible(), false, false],
      [
        '#total textContent',
        () => at('total').textContent(),
        'Total: 3 (draft)',
        'Total: 4 (draft)',
      ],
      ['#total innerText', () => at('total').innerText(), 'Total: 3', 'Total: 4'],
      [
        "#guide getAttribute('href')",
        () => at('guide').getAttribute('href'),
        'docs/guide.html',
        'docs/guide-v2.html',
      ],
      ["#guide getAttribute('target')", () => at('guide').getAttribute('target'), null, null],
      ['#terms isChecked', () => at('terms').isChecked(), false, true],
      ['#updates isChecked', () => at('updates').isChecked(), true, false],
      ['#pay isEnabled', () => at('pay').isEnabled(), false, true],
      ['#change isEnabled', () => at('change').isEnabled(), true, true],
      // The live value moves with fill and selectOption; the value attribute, read on #title
      // only, stays as written.
      ['#title inputValue', () => at('title').inputValue(), 'draft', 'final'],
      ["#title getAttribute('value')", () => at('title').getAttribute('value'), 'draft', 'draft'],
      ['#body (a textarea) inputValue', () => at('body').inputValue(), 'draft body', 'final body'],
      ['#state (a select) inputValue', () => at('state').inputValue(), 'open', 'closed'],
    ];

    for (const [what, read, before] of reads)
      confirm(`before the change, ${what}`, await read(), before);
    const untouched = await screenshot(page, 'before');
    paint(untouched, '#shown', await at('shown').boundingBox(), IDLE);
    paint(untouched, '#pay', await at('pay').boundingBox(), IDLE);

    await page.getByRole('button', { name: 'Change everything' }).click();
    await at('title').fill('final');
    await at('body').fill('final body');
    await at('state').selectOption('closed');

    for (const [what, read, , after] of reads)
      confirm(`after the change, ${what}`, await read(), after);
    const changed = await screenshot(page, 'after');
    paint(changed, '#concealed', await at('concealed').boundingBox(), DONE);
    paint(changed, '#pay', await at('pay').boundingBox(), DONE);

    // Gate and throw, as the reference writes it: silent on an element that is there, and a throw
    // at once, with no wait, on one that is not.
    const gate = async (locator) => {
      if (!(await locator.isVisible())) throw new Error('CTA missing');
      return 'passed';
    };
    const thrown = (error) => `threw ${error.message}`;
    confirm('the gate on #pay, which is visible', await gate(at('pay')), 'passed');
    confirm('the gate on #absent', await gate(at('absent')).catch(thrown), 'threw CTA missing');
  },
};
