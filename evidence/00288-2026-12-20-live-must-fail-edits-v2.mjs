// Live must-fail controls. Each row makes one text edit in a scratch checkout of the head, runs
// one shipped case through the real runner and real headless Chromium, prints what the run said,
// and puts the file back. Start it from the root of a scratch checkout (never the one under proof).
// Version 2: the rows of the first version keep their ids; E17 to E21 are new. Every line a run
// prints is kept except the ffmpeg command, screenshot paths, and the runner's three opening lines.
// usage: node live-must-fail-edits-v2.mjs <install node_modules> [ids, comma separated] [dir for dead-feed screenshots]
import { spawnSync } from 'node:child_process';
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';

const install = process.argv[2];
const only = process.argv[3] && process.argv[3] !== 'all' ? process.argv[3].split(',') : null;
const keepDir = process.argv[4];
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
  ['E17', 'the page draws the mask 4 px left and right by turns (2 px either way in a strip tile)', PAGE, 'softContext.drawImage(segmentationMask, 0, 0, width, height);', 'softContext.drawImage(segmentationMask, painted % 2 ? 4 : -4, 0, width, height);', ['moving-subject']],
  ['E18', 'the page draws the mask 2 px left and right by turns (1 px either way in a strip tile)', PAGE, 'softContext.drawImage(segmentationMask, 0, 0, width, height);', 'softContext.drawImage(segmentationMask, painted % 2 ? 2 : -2, 0, width, height);', ['moving-subject']],
  ['E19', 'the page draws the mask 6 px left and right by turns (3 px either way in a strip tile)', PAGE, 'softContext.drawImage(segmentationMask, 0, 0, width, height);', 'softContext.drawImage(segmentationMask, painted % 2 ? 6 : -6, 0, width, height);', ['moving-subject']],
  ['E20', 'the dead feed has even dimensions and one flat colour (a feed that plays and shows nothing)', KIT, 'scale=641:481', 'scale=640:480,lutyuv=y=128:u=128:v=128', ['broken/dead-feed']],
  ['E21', 'the shipped must-fail case, no edit', null, '', '', ['broken/dead-feed']],
];

let failed = 0;
let ran = 0;
for (const [id, what, file, find, put, cases] of rows) {
  if (only && !only.includes(id)) continue;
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
      const keep = lines.filter((line) => line !== '' && !/^ {6}(ffmpeg |screenshot:)|^scratch:|^link:|^import/.test(line));
      for (const line of keep) console.log(`   ${line.replaceAll(install, '<install>/node_modules')}`);
      if (keepDir && name === 'broken/dead-feed')
        for (const line of lines) {
          const shot = /^ {6}screenshot: (.+\.png)$/.exec(line);
          if (shot) copyFileSync(shot[1], `${keepDir}/${id}-dead-feed-${shot[1].split('/').pop()}`);
        }
      console.log(`   [exit ${run.status}]`);
      ran += 1;
      if (run.status !== 0) failed += 1;
    }
  } finally {
    if (file) writeFileSync(file, before);
  }
}
console.log(`\n${ran} case runs over ${only ? only.length : rows.length} rows: ${failed} exited non-zero, ${ran - failed} exited 0`);
const dirty = spawnSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).stdout.trim();
console.log(`checkout after the last row: ${dirty === '' ? 'clean' : dirty}`);
