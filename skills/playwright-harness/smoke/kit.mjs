// What the smoke run (run.mjs) decides with: which cases are installed, why a scratch link does
// not resolve, what a screenshot's pixels are, and whether a finished case passed. Nothing here
// touches Playwright, so the gate tests it without a browser.

import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readlinkSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { inflateSync } from 'node:zlib';

export const CASE_SUFFIX = '.case.mjs';

/**
 * The case files directly inside `dir`, in name order; none when `dir` is not a directory.
 * @param {string} dir
 * @returns {string[]}
 */
function casesIn(dir) {
  // existsSync first: a path through a plain file (a README beside the skills) is an error to stat.
  if (!existsSync(dir) || !statSync(dir).isDirectory()) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith(CASE_SUFFIX))
    .sort()
    .map((name) => join(dir, name));
}

/**
 * Every installed case: `<skill>/smoke/*.case.mjs` for each skill directory under `skillsRoot`,
 * in skill order and then name order. Skills install one directory at a time, so a skill that is
 * not installed contributes no cases, and one that is contributes all of its own.
 * @param {string} skillsRoot
 * @returns {string[]}
 */
export function discoverCases(skillsRoot) {
  return readdirSync(skillsRoot)
    .sort()
    .flatMap((skill) => casesIn(join(skillsRoot, skill, 'smoke')));
}

/**
 * The cases a path given on the command line names: the file itself, or the case files directly
 * inside a directory. A path that names neither is an error, not an empty selection.
 * @param {string} path
 * @returns {string[]}
 */
export function casesAt(path) {
  const isFile = existsSync(path) && statSync(path).isFile();
  if (isFile && path.endsWith(CASE_SUFFIX)) return [resolve(path)];
  const found = casesIn(resolve(path));
  if (found.length === 0) throw new Error(`no ${CASE_SUFFIX} case at ${path}`);
  return found;
}

/**
 * The name a case is reported under: its path below `skillsRoot` without the suffix, with forward
 * slashes; a case outside `skillsRoot` keeps its whole path.
 * @param {string} skillsRoot
 * @param {string} file
 * @returns {string}
 */
export function caseId(skillsRoot, file) {
  const below = relative(skillsRoot, file);
  const outside = below.startsWith('..') || isAbsolute(below);
  return (outside ? file : below).slice(0, -CASE_SUFFIX.length).split(sep).join('/');
}

/**
 * Why `import('playwright')` does or does not resolve through the scratch `node_modules` link.
 * `absent`: nothing is at the link path. `dangling`: the link's target does not exist.
 * `misdirected`: the target exists and holds no playwright package. `linked`: the target holds one.
 * @param {string} link
 * @returns {{ state: 'absent' | 'dangling' | 'misdirected' | 'linked', detail: string }}
 */
export function diagnoseLink(link) {
  /** @type {string} */
  let target;
  try {
    target = resolve(dirname(link), readlinkSync(link));
  } catch {
    if (!existsSync(link)) return { state: 'absent', detail: `${link} does not exist` };
    target = link; // a real directory, as after `npm i playwright` in the scratch directory
  }
  const path = target === link ? link : `${link} -> ${target}`;
  if (!existsSync(target)) return { state: 'dangling', detail: `${path} does not exist` };
  if (!existsSync(join(target, 'playwright', 'package.json')))
    return { state: 'misdirected', detail: `${path} holds no playwright package` };
  return { state: 'linked', detail: `${path} holds a playwright package` };
}

/**
 * The PNG predictor for one byte: what filter `type` adds back to the stored value.
 * @param {number} type
 * @param {number} left
 * @param {number} up
 * @param {number} upLeft
 * @returns {number}
 */
function predict(type, left, up, upLeft) {
  if (type === 0) return 0;
  if (type === 1) return left;
  if (type === 2) return up;
  if (type === 3) return (left + up) >> 1;
  if (type !== 4) throw new Error(`unknown PNG filter type ${type}`);
  const estimate = left + up - upLeft;
  const [dLeft, dUp, dUpLeft] = [left, up, upLeft].map((value) => Math.abs(estimate - value));
  if (dLeft <= dUp && dLeft <= dUpLeft) return left;
  return dUp <= dUpLeft ? up : upLeft;
}

/**
 * Decodes the PNG a Playwright screenshot writes (8-bit RGB or RGBA, not interlaced) so a case
 * can assert on the pixels the browser actually painted. `pixel(x, y)` is `[r, g, b, a]`.
 * @param {Buffer} bytes
 * @returns {{ width: number, height: number, pixel: (x: number, y: number) => number[] }}
 */
export function decodePng(bytes) {
  if (bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw new Error('not a PNG');
  let [width, height, bitDepth, colorType, interlace] = [0, 0, 0, 0, 0];
  const data = [];
  for (let offset = 8; offset + 12 <= bytes.length; ) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.toString('latin1', offset + 4, offset + 8);
    const body = bytes.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      [width, height] = [body.readUInt32BE(0), body.readUInt32BE(4)];
      [bitDepth, colorType, interlace] = [body[8], body[9], body[12]];
    }
    if (type === 'IDAT') data.push(body);
    if (type === 'IEND') break;
    offset += 12 + length;
  }
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
  if (bitDepth !== 8 || channels === 0 || interlace !== 0)
    throw new Error(
      `unsupported PNG: bit depth ${bitDepth}, colour type ${colorType}, interlace ${interlace}`,
    );

  const stored = inflateSync(Buffer.concat(data));
  const stride = width * channels;
  const pixels = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const row = y * (stride + 1);
    for (let x = 0; x < stride; x++) {
      const left = x >= channels ? pixels[y * stride + x - channels] : 0;
      const up = y > 0 ? pixels[(y - 1) * stride + x] : 0;
      const upLeft = x >= channels && y > 0 ? pixels[(y - 1) * stride + x - channels] : 0;
      pixels[y * stride + x] = (stored[row + 1 + x] + predict(stored[row], left, up, upLeft)) & 255;
    }
  }

  return {
    width,
    height,
    pixel(x, y) {
      if (
        !Number.isInteger(x) ||
        !Number.isInteger(y) ||
        x < 0 ||
        y < 0 ||
        x >= width ||
        y >= height
      )
        throw new Error(`pixel (${x}, ${y}) is outside the ${width}x${height} screenshot`);
      const at = y * stride + x * channels;
      return [pixels[at], pixels[at + 1], pixels[at + 2], channels === 4 ? pixels[at + 3] : 255];
    },
  };
}

/**
 * The reasons a finished case failed; an empty list is a pass. An observed error passes only when
 * the case declared it, and a declared error passes only when it was observed, so expecting one
 * failure never hides another. A case that threw is not also blamed for what it never reached.
 * A pattern is compared from the start of each error every time, whatever its `lastIndex`, so a
 * global or sticky one gives the same answer on every comparison; sticky still anchors at the start.
 * @param {object} result
 * @param {unknown} [result.thrown] what the case's run threw, if anything
 * @param {string[]} result.observed the page and console errors collected, in order
 * @param {(string | RegExp)[]} result.expected the errors the case declared it would cause
 * @param {number} result.screenshots how many screenshots the case read back
 * @returns {string[]}
 */
export function judgeCase({ thrown, observed, expected, screenshots }) {
  // `test` on a global or sticky pattern starts at its `lastIndex` and moves it, so each
  // comparison runs on a copy, which starts at 0 and leaves the case's own pattern alone.
  /** @param {string | RegExp} wanted @param {string} error */
  const matches = (wanted, error) =>
    typeof wanted === 'string' ? error.includes(wanted) : new RegExp(wanted).test(error);

  const failures = [];
  if (thrown !== undefined)
    failures.push(`threw: ${thrown instanceof Error ? thrown.message : String(thrown)}`);
  for (const error of observed)
    if (!expected.some((wanted) => matches(wanted, error)))
      failures.push(`unexpected error: ${error}`);
  if (thrown !== undefined) return failures;

  for (const wanted of expected)
    if (!observed.some((error) => matches(wanted, error)))
      failures.push(`expected error not observed: ${wanted}`);
  if (screenshots === 0) failures.push('no screenshot was read');
  return failures;
}

/**
 * Serves `dir` with `python3 -m http.server`, the server the skill documents, on a port the
 * operating system picks (port 0), bound to loopback. `-u` makes Python report the port at once.
 * Resolves once the port is known; `stop` ends the server and waits for it to exit.
 * @param {string} dir
 * @returns {Promise<{ url: string, stop: () => Promise<void> }>}
 */
export function serveDirectory(dir) {
  const server = spawn(
    'python3',
    ['-u', '-m', 'http.server', '0', '--bind', '127.0.0.1', '-d', dir],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
  const exited = new Promise((done) => server.once('close', done));
  // A run that is interrupted must not leave a server behind.
  const kill = () => server.kill();
  process.once('exit', kill);
  const stop = async () => {
    process.off('exit', kill);
    server.kill();
    await exited;
  };

  return new Promise((ready, fail) => {
    let [announced, complaints] = ['', ''];
    const timer = setTimeout(() => {
      server.kill();
      fail(new Error(`python3 -m http.server reported no port within 10 s: ${complaints}`));
    }, 10_000);
    server.stderr.on('data', (chunk) => {
      complaints += chunk;
    });
    server.stdout.on('data', (chunk) => {
      announced += chunk;
      const port = /port (\d+)/.exec(announced)?.[1];
      if (!port) return;
      clearTimeout(timer);
      ready({ url: `http://127.0.0.1:${port}`, stop });
    });
    server.once('error', (error) => {
      clearTimeout(timer);
      fail(new Error(`python3 -m http.server could not start: ${error.message}`));
    });
    server.once('close', (code) => {
      clearTimeout(timer);
      fail(new Error(`python3 -m http.server exited with ${code}: ${complaints}`));
    });
  });
}
