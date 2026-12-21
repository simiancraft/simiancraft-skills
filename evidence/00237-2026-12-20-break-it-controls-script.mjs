// Controls: each entry breaks one thing in a throwaway checkout of the head, runs the two
// playwright-gif-capture smoke cases there, records the diff, the run's output, and its exit code,
// then restores the checkout. Usage: node controls.mjs <control checkout> <install node_modules>
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [checkout, install] = process.argv.slice(2);
const SMOKE = 'skills/playwright-gif-capture/smoke';
const HOOK = `${SMOKE}/fixtures/animation/index.html`;
const CSS = `${SMOKE}/fixtures/animation/css.html`;
const BASELINE = `${SMOKE}/baseline.mjs`;
const RECORD = `${SMOKE}/record-video.case.mjs`;

const controls = [
  ['the hook ignores the time it is given', HOOK, 'window.__renderLog.push(time);\n        draw(time);', 'window.__renderLog.push(time);\n        draw(0);'],
  ['the hook eases its clock, so equal steps in time are unequal steps in angle', HOOK, 'const angle = (2 * Math.PI * time) / PERIOD;', 'const angle = 2 * Math.PI * (time / PERIOD) ** 2;'],
  ['the page has no render hook', HOOK, 'window.__renderAtTime = (time) => {', 'window.__renderAt = (time) => {'],
  ['the hook draws something different each time it is called', HOOK, "context.arc(WIDTH / 2, HEIGHT / 2, 12, 0, 2 * Math.PI);\n        context.fill();", "context.arc(WIDTH / 2, HEIGHT / 2, 12, 0, 2 * Math.PI);\n        context.fill();\n        context.fillStyle = `rgb(${Math.floor(Math.random() * 256)}, 0, 0)`;\n        context.fillRect(1, 1, 2, 2);"],
  ['the fixture logs a console error', HOOK, '      draw(0);\n    </script>', "      console.error('injected by the control');\n      draw(0);\n    </script>"],
  ['the fixture paints the pivot the wrong colour', HOOK, "context.fillStyle = 'rgb(240, 240, 240)';", "context.fillStyle = 'rgb(200, 40, 40)';"],
  ['the capture covers half a period', BASELINE, 'export const FRAMES = 32;', 'export const FRAMES = 16;'],
  ['the encode is given half the capture frame rate', BASELINE, "const input = ['-framerate', String(FPS), '-i', frames.pattern];", "const input = ['-framerate', String(FPS / 2), '-i', frames.pattern];"],
  ['the encode is told not to loop (-loop -1)', BASELINE, "'-loop', '0', out]", "'-loop', '-1', out]"],
  ['the encode drops the palettegen and paletteuse chain', BASELINE, 'const filter = `${lead}scale=${GIF_WIDTH}:-1:flags=lanczos,${PALETTE}`;', 'const filter = `${lead}scale=${GIF_WIDTH}:-1:flags=lanczos`;'],
  ['the CSS animation is paused', CSS, 'animation: slide 1s linear infinite alternate;', 'animation: slide 1s linear infinite alternate;\n        animation-play-state: paused;'],
  ['the recording context is never closed before the WebM is read', RECORD, 'await recording.close(); // the video finalizes on context close', '// (control) the context is left open'],
  ['only the page is closed before the WebM is read, not the context', RECORD, 'await recording.close(); // the video finalizes on context close', 'await page.close(); // (control) the context is left open'],
];

const git = (...args) => execFileSync('git', ['-C', checkout, ...args], { encoding: 'utf8' });
let number = 0;
for (const [name, file, find, replace] of controls) {
  number += 1;
  const path = join(checkout, file);
  const source = readFileSync(path, 'utf8');
  if (source.split(find).length !== 2) throw new Error(`control ${number}: "${find}" is not in ${file} exactly once`);
  writeFileSync(path, source.replace(find, () => replace));
  const diff = git('diff', '--unified=0', '--', file);
  const run = spawnSync(process.execPath, [join(checkout, 'skills/playwright-harness/smoke/run.mjs'), install, join(checkout, SMOKE)], { encoding: 'utf8' });
  git('checkout', '--', file);
  if (git('status', '--porcelain') !== '') throw new Error(`control ${number}: the checkout was not restored`);
  console.log(`=== control ${number}: ${name}`);
  console.log(diff.split('\n').filter((line) => /^(---|\+\+\+|@@|[-+])/.test(line)).join('\n'));
  console.log(`$ node skills/playwright-harness/smoke/run.mjs <install>/node_modules ${SMOKE}`);
  console.log(run.stdout.trimEnd());
  if (run.stderr.trim()) console.log(`stderr: ${run.stderr.trimEnd()}`);
  console.log(`exit ${run.status}\n`);
}
