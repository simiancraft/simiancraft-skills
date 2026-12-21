// A second consumer of makeBaseline, outside the smoke run: its own browser, its own fixture
// server, its own directory. It does what a later case that needs media to work on would do, and
// prints digests of what it got.
// Usage (from an install that has playwright and ffmpeg-static):
//   node consumer.mjs <checkout>/skills/playwright-gif-capture/smoke [port]
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const smoke = resolve(process.argv[2]);
const port = Number(process.argv[3] ?? 46237);
const { ANIMATION, makeBaseline } = await import(pathToFileURL(join(smoke, 'baseline.mjs')).href);
const { resolveFfmpeg } = await import(pathToFileURL(join(smoke, 'frames.mjs')).href);
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

const ffmpeg = resolveFfmpeg(import.meta.dirname);
const server = spawn(
  'python3',
  ['-m', 'http.server', String(port), '--bind', '127.0.0.1', '--directory', ANIMATION],
  { stdio: 'ignore' },
);
const url = `http://127.0.0.1:${port}`;
const browser = await chromium.launch({ headless: true });
try {
  for (let tries = 0; ; tries++) {
    const up = await fetch(url).then((answer) => answer.ok, () => false);
    if (up) break;
    if (tries > 50) throw new Error(`nothing answers at ${url}`);
    await new Promise((done) => setTimeout(done, 100));
  }
  const page = await browser.newPage(); // default viewport; makeBaseline sets its own
  const dir = mkdtempSync(join(tmpdir(), 'pw-prove-237-consumer-'));
  const made = await makeBaseline({ page, url, ffmpeg: ffmpeg.path, dir });
  const frames = readdirSync(made.frames.dir).sort();
  const listing = frames
    .map((name) => `${sha256(readFileSync(join(made.frames.dir, name)))}  ${name}\n`)
    .join('');
  const gif = readFileSync(made.gif);
  console.log(`ffmpeg: ${ffmpeg.version}`);
  console.log(`chromium: ${browser.version()}`);
  console.log(`directory: ${dir}`);
  console.log(`frames: ${frames.length} files, ${frames[0]} to ${frames.at(-1)}`);
  console.log(`frames digest (sha256 of the sha256sum listing): ${sha256(listing)}`);
  console.log(`baseline.gif: ${gif.length} bytes, sha256 ${sha256(gif)}`);
  console.log(`command: ${made.command}`);
} finally {
  await browser.close();
  server.kill();
}
