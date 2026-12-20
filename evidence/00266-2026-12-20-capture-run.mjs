// /tmp/pw-issue-19/run.mjs
// The README receipt run for issue 19. Camera side per playwright-camera-mask-testing, person
// mode: Chromium plays the fixture y4m as its camera. Capture side per playwright-gif-capture,
// method A: step the page's clock one frame at a time and screenshot the canvas each step.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';

const TARGET_URL = process.env.TARGET_URL || 'http://127.0.0.1:46019/index.html';
const Y4M = process.env.Y4M || '/tmp/pw-issue-19/person-web.y4m';
const OUT = process.env.OUT || '/tmp/pw-issue-19/frames';
const FRAMES = 60;
const FPS = 20;

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({
  headless: true,
  args: [
    '--use-fake-device-for-media-stream',
    `--use-file-for-fake-video-capture=${Y4M}`,
    '--use-fake-ui-for-media-stream',
    '--autoplay-policy=no-user-gesture-required',
  ],
});
const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
const errors = [];
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
page.on('console', (m) => {
  // TFLite announces its CPU delegate on stderr; that INFO line is not a page error.
  const noise = /favicon|^INFO: Created TensorFlow Lite XNNPACK delegate for CPU/i;
  if (m.type() === 'error' && !noise.test(m.text())) errors.push(`console: ${m.text()}`);
});

await page.goto(TARGET_URL, { waitUntil: 'load' });
await page.waitForFunction(() => window.__ready === true, null, { timeout: 60_000 });
const target = page.locator('#canvas');
console.log(`browser ${browser.version()} | feed ${Y4M} | ${FRAMES} frames at ${FPS} fps`);

// Let the camera and the model settle before the first captured frame.
for (let i = 0; i < 5; i++) {
  await page.evaluate(() => window.__renderAtTime(0));
  await page.waitForTimeout(100);
}

const rows = [];
for (let i = 0; i < FRAMES; i++) {
  const t = i / FPS; // animation time for this frame (seconds)
  const stats = await page.evaluate((time) => window.__renderAtTime(time), t);
  await page.waitForTimeout(30); // let the draw land
  await target.screenshot({ path: `${OUT}/f${String(i).padStart(4, '0')}.png` });
  rows.push(stats);
  console.log(
    `f${String(i).padStart(4, '0')} t=${t.toFixed(4)}s cameraFrames=${stats.cameraFrames} ` +
      `mask=${stats.maskWidth}x${stats.maskHeight} masks=${stats.maskCount} ` +
      `labels=${JSON.stringify(stats.labels)} personCoverage=${(stats.personCoverage * 100).toFixed(2)}%`,
  );
}
await browser.close();
writeFileSync(`${OUT}/../run-stats.json`, `${JSON.stringify(rows, null, 2)}\n`);
console.log(`wrote ${FRAMES} frames to ${OUT}`);
console.log(errors.length ? `ERRORS:\n${errors.join('\n')}` : 'no page errors');
process.exit(errors.length ? 1 : 0);
