// Live must-fail controls. Each row makes one text edit in a scratch checkout of the head, runs
// one shipped case through the real runner and real headless Chromium, prints what the run said,
// and puts the file back. Start it from the root of a scratch checkout (never the one under proof).
// usage: node live-edits.mjs <install node_modules>
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const install = process.argv[2];
const S = 'skills/playwright-camera-mask-testing/smoke/';
const KIT = `${S}kit.mjs`;
const PAGE = `${S}fixtures/camera/index.html`;
const rows = [
  ['E0', 'no edit (control)', null, '', '', ['empty-scene', 'person', 'moving-subject', 'green-ball']],
  ['E1', 'empty-scene is given the person fixture as its feed', KIT, "'../fixtures/office-empty.png'", "'../fixtures/person-web.png'", ['empty-scene']],
  ['E2', 'the cutoff is 0.04 in place of 0.75', KIT, 'export const CUTOFF = 0.75;', 'export const CUTOFF = 0.04;', ['empty-scene']],
  ['E3', 'person is given the empty office as its feed', KIT, "export const PERSON = fileURLToPath(new URL('../fixtures/person-web.png'", "export const PERSON = fileURLToPath(new URL('../fixtures/office-empty.png'", ['person']],
  ['E4', 'the page inverts the mask', PAGE, 'const person = alpha / 255 >= CUTOFF;', 'const person = alpha / 255 < CUTOFF;', ['person', 'empty-scene']],
  ['E5', 'the page keeps pixels that are not the feed\'s own (inverted colours)', PAGE, 'person ? frame.data[at + channel] : REPLACEMENT[channel]', 'person ? 255 - frame.data[at + channel] : REPLACEMENT[channel]', ['person']],
  ['E6', 'the page leaves the background as it was', PAGE, 'person ? frame.data[at + channel] : REPLACEMENT[channel]', 'frame.data[at + channel]', ['person']],
  ['E7', 'the page drops the mask on every other frame', PAGE, 'const person = alpha / 255 >= CUTOFF;', 'const person = painted % 2 === 0 && alpha / 255 >= CUTOFF;', ['moving-subject']],
  ['E8', 'the page draws the mask 32 px to the right on every other frame', PAGE, 'softContext.drawImage(segmentationMask, 0, 0, width, height);', 'softContext.drawImage(segmentationMask, painted % 2 ? 32 : 0, 0, width, height);', ['moving-subject']],
  ['E9', 'the page draws the mask 16 px to the right on every other frame', PAGE, 'softContext.drawImage(segmentationMask, 0, 0, width, height);', 'softContext.drawImage(segmentationMask, painted % 2 ? 16 : 0, 0, width, height);', ['moving-subject']],
  ['E10', 'the page draws the mask 8 px to the right on every other frame', PAGE, 'softContext.drawImage(segmentationMask, 0, 0, width, height);', 'softContext.drawImage(segmentationMask, painted % 2 ? 8 : 0, 0, width, height);', ['moving-subject']],
  ['E11', 'the page draws the mask 32 px to the right on every frame (steady, wrong)', PAGE, 'softContext.drawImage(segmentationMask, 0, 0, width, height);', 'softContext.drawImage(segmentationMask, 32, 0, width, height);', ['moving-subject', 'person']],
  ['E12', 'the moving feed does not move', KIT, "x='120+120*sin(PI*t)'", "x='120'", ['moving-subject']],
  ['E13', 'the fake-device flag is absent', KIT, "    '--use-fake-device-for-media-stream',\n", '', ['green-ball']],
  ['E14', 'person never writes its feed file', `${S}person.case.mjs`, 'note(generateFeed(ffmpeg, stillFeed(PERSON, FEED)));', '', ['person']],
  ['E15', 'the page stops repainting the frame after the first', PAGE, 'feedContext.drawImage(video, 0, 0);', 'if (painted === 0) feedContext.drawImage(video, 0, 0);', ['green-ball']],
  ['E16', 'the dead feed has even dimensions (a healthy feed in the must-fail case)', KIT, 'scale=641:481', 'scale=640:480', ['broken/dead-feed']],
];

let failed = 0;
let ran = 0;
for (const [id, what, file, find, put, cases] of rows) {
  const before = file ? readFileSync(file, 'utf8') : '';
  if (file) {
    const parts = before.split(find);
    if (parts.length !== 2) throw new Error(`${id}: the text to edit occurs ${parts.length - 1} times in ${file}`);
    writeFileSync(file, parts.join(put));
  }
  console.log(`\n== ${id}: ${what} ==`);
  if (file) console.log(`   ${file}\n   - ${find.trim()}\n   + ${put.trim() || '(removed)'}`);
  try {
    for (const name of cases) {
      const run = spawnSync('node', ['skills/playwright-harness/smoke/run.mjs', install, `${S}${name}.case.mjs`], { encoding: 'utf8' });
      const lines = `${run.stdout}${run.stderr}`.split('\n').map((line) => line.replaceAll(process.cwd(), '<checkout>'));
      const keep = lines.filter((line) => /^(ok|FAIL) |^ {6}(threw|pageerror|console|undeclared|unexpected|declared|no screenshot|[a-z ]*error)/i.test(line) || /^ {6}(?!ffmpeg|screenshot:|getUserMedia|frames read|frame  media| +\d+ +\d)/.test(line));
      for (const line of keep) console.log(`   ${line.length > 700 ? `${line.slice(0, 700)} ...` : line}`);
      console.log(`   [exit ${run.status}]`);
      ran += 1;
      if (run.status !== 0) failed += 1;
    }
  } finally {
    if (file) writeFileSync(file, before);
  }
}
console.log(`\n${ran} case runs over ${rows.length} rows: ${failed} exited non-zero, ${ran - failed} exited 0`);
const dirty = spawnSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).stdout.trim();
console.log(`checkout after the last row: ${dirty === '' ? 'clean' : dirty}`);
