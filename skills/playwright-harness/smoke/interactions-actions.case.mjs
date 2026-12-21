// references/interactions.md, "Act": each documented action is confirmed by what it leaves on the
// page, which writes a readout from the events it received. For fill, pressSequentially,
// selectOption, check, and uncheck the control's live value is read back beside the readout, and
// for the first two the readout tells set at once from typed key by key. The upload, the
// double-click, and the hover are confirmed by the readout alone; press('Enter') by the readout
// and the field the page then empties; keyboard.press('Control+A') by the field a Backspace after
// it leaves empty. The screenshot must show every readout unpainted before the actions and painted
// after them.

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checks, DONE, FIXTURE, IDLE } from './interactions.mjs';

const UPLOAD = { name: 'upload.txt', text: 'eleven byte' };
const READOUTS = ['name', 'code', 'size', 'news', 'plan', 'upload', 'tag', 'twice', 'hint'];

export default {
  context: { viewport: { width: 640, height: 480 } },

  async run({ page, serve, screenshot, scratch, note }) {
    const { confirm, paint } = checks(note);
    await page.goto(`${await serve(FIXTURE)}/actions.html`, { waitUntil: 'load' });
    const control = (id) => page.locator(`#${id}`);
    const seen = (id) => page.locator(`#${id}-seen`).textContent();
    const paintReadouts = async (shot, rgb) => {
      for (const id of READOUTS)
        paint(shot, `the readout #${id}-seen`, await control(`${id}-seen`).boundingBox(), rgb);
    };

    await paintReadouts(await screenshot(page, 'before'), IDLE);

    // fill: clears, then sets, with no keystrokes.
    confirm('#name before fill', await control('name').inputValue(), 'Old name');
    await control('name').fill('Ada Lovelace');
    confirm("#name after fill('Ada Lovelace')", await control('name').inputValue(), 'Ada Lovelace');
    confirm('the page saw', await seen('name'), 'Ada Lovelace (0 keydowns)');

    // pressSequentially: real keystrokes, one per character.
    await control('code').pressSequentially('AB-12', { delay: 50 });
    confirm("#code after pressSequentially('AB-12')", await control('code').inputValue(), 'AB-12');
    confirm('the page saw', await seen('code'), 'AB-12 (5 keydowns)');

    // selectOption: by value, then by visible label.
    confirm('#size before selectOption', await control('size').inputValue(), 'sm');
    await control('size').selectOption('md');
    confirm("#size after selectOption('md')", await control('size').inputValue(), 'md');
    confirm('the page saw', await seen('size'), 'md (Medium)');
    await control('size').selectOption({ label: 'Large' });
    confirm(
      "#size after selectOption({ label: 'Large' })",
      await control('size').inputValue(),
      'lg',
    );
    confirm('the page saw', await seen('size'), 'lg (Large)');

    // check and uncheck: a checkbox both ways, and a radio, which unchecks its neighbour.
    confirm('#news before check', await control('news').isChecked(), false);
    await control('news').check();
    confirm('#news after check()', await control('news').isChecked(), true);
    confirm('the page saw', await seen('news'), 'checked');
    await control('news').uncheck();
    confirm('#news after uncheck()', await control('news').isChecked(), false);
    confirm('the page saw', await seen('news'), 'unchecked');
    await control('plan-team').check();
    const plans = [await control('plan-free').isChecked(), await control('plan-team').isChecked()];
    confirm('#plan-free and #plan-team after check() on #plan-team', plans, [false, true]);
    confirm('the page saw', await seen('plan'), 'team');

    // setInputFiles: the page reads the file it was handed; only its readout is read here.
    const file = join(scratch, UPLOAD.name);
    writeFileSync(file, UPLOAD.text);
    await control('upload').setInputFiles(file);
    await page.locator('#upload-seen.done').waitFor({ state: 'visible' });
    confirm(
      `the page saw, after setInputFiles of ${UPLOAD.name}`,
      await seen('upload'),
      `${UPLOAD.name}, ${UPLOAD.text.length} bytes: ${UPLOAD.text}`,
    );

    // press: Enter on the field commits it; Control+A on the keyboard selects the field's text,
    // so the Backspace after it empties the field in one stroke.
    await control('tag').fill('urgent');
    await control('tag').press('Enter');
    confirm("the page saw, after press('Enter') on #tag", await seen('tag'), 'urgent');
    confirm('#tag after the page took the tag', await control('tag').inputValue(), '');
    await control('tag').fill('discard me');
    await page.keyboard.press('Control+A');
    await control('tag').press('Backspace');
    confirm(
      "#tag after keyboard.press('Control+A') and press('Backspace')",
      await control('tag').inputValue(),
      '',
    );

    // dblclick and hover: each is confirmed by the event the page received, nothing else.
    await control('twice').dblclick();
    confirm('the page saw, after dblclick() on #twice', await seen('twice'), 'double-clicked');
    await control('hint').hover();
    confirm('the page saw, after hover() on #hint', await seen('hint'), 'hovered');

    await paintReadouts(await screenshot(page, 'after'), DONE);
  },
};
